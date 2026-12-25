import { del, list } from "@vercel/blob";
import { prisma } from "@/lib/prisma";
import { privateFileIdFromUrl } from "@/lib/domain/privateFiles";
import { NOTE_ATTACHMENT_PATH_PREFIX } from "@/lib/noteAttachments";

// どこにも使われずに保管庫に残っているファイルの片付け（1日1回）。
// ・選んだだけで保存しなかったファイル
// ・差し替えたり消したりした販促品の画像
// 一度保存した身分証は、差し替えた後も履歴（IdDocumentUploadHistory）に残るので消えない。

// アップロードして保存する途中のものを消さないように、新しいものは対象にしない
const MIN_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// 身分証の履歴を残すようになる前に差し替えられた「前の身分証」は、履歴に載っていない。
// 使っていない画像と見分けがつかないので、その頃までに置かれた画像は消さずに残す。
// マイグレーションの後、新しいコードに切り替わるまでの分として1日足す。
const HISTORY_MIGRATION = "20261007020000_add_id_document_upload_history";

async function idHistoryStartedAt() {
  const rows = await prisma.$queryRaw<{ finished_at: Date | null }[]>`
    SELECT finished_at FROM "_prisma_migrations" WHERE migration_name = ${HISTORY_MIGRATION} AND finished_at IS NOT NULL LIMIT 1`;
  const finishedAt = rows[0]?.finished_at;
  return finishedAt ? new Date(finishedAt).getTime() + 24 * 60 * 60 * 1000 : Infinity;
}

// 暗号化して置いたまま、どの書類・メモにも保存されなかったものの記録を消す（ファイル本体はこの後の一覧で消える）
async function forgetUnsavedPrivateFiles(oldest: number, referenced: Set<string>) {
  const unsaved = await prisma.privateFile.findMany({
    where: { attachedAt: null, legacyUrl: null, createdAt: { lt: new Date(oldest) } },
    select: { id: true, blobUrl: true },
  });
  // 念のため、保存した印が無くても画面のどこかで使われているものは残す
  const usedIds = new Set([...referenced].map(privateFileIdFromUrl));
  const targets = unsaved.filter((f) => !usedIds.has(f.id));
  if (targets.length === 0) return;
  await prisma.privateFile.deleteMany({ where: { id: { in: targets.map((f) => f.id) }, attachedAt: null } });
}

async function listReferencedUrls() {
  const [memberships, history, contracts, todos, notes, promos, files] = await Promise.all([
    prisma.companyMembership.findMany({
      where: { OR: [{ idDocumentFrontUrl: { not: null } }, { idDocumentBackUrl: { not: null } }] },
      select: { idDocumentFrontUrl: true, idDocumentBackUrl: true },
    }),
    prisma.idDocumentUploadHistory.findMany({ select: { url: true } }),
    prisma.staffContract.findMany({ where: { uploadedDocumentUrl: { not: null } }, select: { uploadedDocumentUrl: true } }),
    prisma.todoItem.findMany({ where: { imageUrl: { not: null } }, select: { imageUrl: true } }),
    prisma.noteAttachment.findMany({ select: { url: true } }),
    prisma.promoItem.findMany({ select: { imageUrl: true, imageUrl2: true, imageUrl3: true, imageUrl4: true, imageUrl5: true } }),
    prisma.privateFile.findMany({ select: { blobUrl: true, legacyUrl: true } }),
  ]);
  const rows: Record<string, string | null>[] = [...memberships, ...history, ...contracts, ...todos, ...notes, ...promos, ...files];
  return new Set(rows.flatMap((row) => Object.values(row)).filter((url): url is string => !!url));
}

// remove=false なら数えるだけ。DBに出てくるファイルと、今ある会社のものと分からないファイルには触らない
export async function cleanUpOrphanFiles(remove: boolean, budgetMs = 40_000) {
  const deadline = Date.now() + budgetMs;
  const oldest = Date.now() - MIN_AGE_MS;
  const historyStartedAt = await idHistoryStartedAt();
  if (remove) await forgetUnsavedPrivateFiles(oldest, await listReferencedUrls());
  const companyIds = new Set((await prisma.company.findMany({ select: { id: true } })).map((c) => c.id));

  const blobs: { url: string; pathname: string; uploadedAt: Date }[] = [];
  let cursor: string | undefined;
  do {
    const page = await list({ cursor, limit: 1000 });
    blobs.push(...page.blobs);
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  // 一覧の後で数えるので、その間に保存されたものも「使っている」に入る
  const referenced = await listReferencedUrls();

  const result = { total: blobs.length, inUse: 0, recent: 0, unknown: 0, beforeIdHistory: 0, orphanEncrypted: 0, orphanImages: 0, orphanNoteFiles: 0, deleted: 0 };
  const extensions: Record<string, number> = {}; // 消す対象の画像の種類（販促品か書類かの見当をつけるため）
  const orphans: string[] = [];
  for (const blob of blobs) {
    const [folder, subfolder] = blob.pathname.split("/");
    const uploadedAt = new Date(blob.uploadedAt).getTime();
    if (referenced.has(blob.url)) result.inUse++;
    else if (uploadedAt > oldest) result.recent++;
    else if (folder === "private" && companyIds.has(subfolder)) {
      // 記録（鍵）が無いので、もう誰にも開けない
      result.orphanEncrypted++;
      orphans.push(blob.url);
    } else if (blob.pathname.startsWith(NOTE_ATTACHMENT_PATH_PREFIX)) {
      result.orphanNoteFiles++;
      orphans.push(blob.url);
    } else if (companyIds.has(folder)) {
      if (uploadedAt < historyStartedAt) {
        result.beforeIdHistory++;
        continue;
      }
      const ext = blob.pathname.match(/\.([A-Za-z0-9]{1,5})$/)?.[1].toLowerCase() ?? "none";
      extensions[ext] = (extensions[ext] ?? 0) + 1;
      result.orphanImages++;
      orphans.push(blob.url);
    } else result.unknown++;
  }

  if (remove) {
    for (let i = 0; i < orphans.length && Date.now() < deadline; i += 50) {
      const batch = orphans.slice(i, i + 50);
      await del(batch);
      result.deleted += batch.length;
    }
  }
  return { ...result, extensions };
}
