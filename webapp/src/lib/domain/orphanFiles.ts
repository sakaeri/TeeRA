import { del, list } from "@vercel/blob";
import { prisma } from "@/lib/prisma";
import { NOTE_ATTACHMENT_PATH_PREFIX } from "@/lib/noteAttachments";

// どこにも保存されずに残っている、公開のファイルの片付け（手で動かす時だけ）。
// 選んだだけで保存しなかった画像や、差し替えた前の画像は、DBのどこにも出てこないまま保管庫に残る。

// アップロードして保存する途中のものを消さないように、新しいものは対象にしない
const MIN_AGE_MS = 7 * 24 * 60 * 60 * 1000;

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

// remove=false なら数えるだけ。DBに出てくるファイルと、このアプリが置いたと分からないファイルには触らない
export async function cleanUpOrphanFiles(remove: boolean, budgetMs = 40_000) {
  const deadline = Date.now() + budgetMs;
  const oldest = Date.now() - MIN_AGE_MS;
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

  const result = { total: blobs.length, inUse: 0, recent: 0, encrypted: 0, unknown: 0, orphanImages: 0, orphanNoteFiles: 0, deleted: 0 };
  const orphans: string[] = [];
  for (const blob of blobs) {
    const folder = blob.pathname.split("/")[0];
    if (referenced.has(blob.url)) result.inUse++;
    else if (new Date(blob.uploadedAt).getTime() > oldest) result.recent++;
    else if (folder === "private") result.encrypted++;
    else if (blob.pathname.startsWith(NOTE_ATTACHMENT_PATH_PREFIX)) {
      result.orphanNoteFiles++;
      orphans.push(blob.url);
    } else if (companyIds.has(folder)) {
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
  return result;
}
