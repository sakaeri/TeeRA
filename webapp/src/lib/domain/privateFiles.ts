import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { del, put } from "@vercel/blob";
import { prisma } from "@/lib/prisma";
import { NOTE_ATTACHMENT_PATH_PREFIX } from "@/lib/noteAttachments";

// 見てよい人が限られるファイル（身分証・契約書の書面・やることの画像）。
// Vercel Blobの保管庫は公開設定で、URLを知っていれば誰でも取れてしまうため、
// ファイルごとに別の鍵で暗号化してから置く。鍵はDBに持ち、/api/files/[id] で
// 権限を確かめてから復号して返す。

const URL_PREFIX = "/api/files/";
// このサイトの中で開いてよい形式。それ以外はダウンロードさせる
const INLINE_CONTENT_TYPES: readonly string[] = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/heic", "image/heif", "application/pdf"];

const IV_BYTES = 12;
const TAG_BYTES = 16;

// 保存する形：初期化ベクトル(12) + 認証タグ(16) + 暗号文
export function encryptFile(data: Buffer, key: Buffer) {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

export function decryptFile(stored: Buffer, key: Buffer) {
  const decipher = createDecipheriv("aes-256-gcm", key, stored.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
  decipher.setAuthTag(stored.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([decipher.update(stored.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]);
}

// URLの末尾の拡張子は、画面が画像かPDFかを見分けるためだけに付けている
function privateFileUrl(id: string, ext: string) {
  return `${URL_PREFIX}${id}.${ext}`;
}

// 画面やDBが持つ /api/files/... のURLから記録のidを取り出す。それ以外のURLならnull
export function privateFileIdFromUrl(url: string) {
  return url.startsWith(URL_PREFIX) ? privateFileId(url.slice(URL_PREFIX.length)) : null;
}

export function privateFileId(segment: string) {
  return segment.replace(/\.[A-Za-z0-9]+$/, "");
}

async function putEncrypted(companyId: string, data: Buffer) {
  const key = randomBytes(32);
  const blob = await put(`private/${companyId}/${Date.now()}.bin`, encryptFile(data, key), {
    access: "public",
    addRandomSuffix: true,
    contentType: "application/octet-stream",
  });
  return { blobUrl: blob.url, encryptionKey: key.toString("base64") };
}

function safeContentType(contentType: string) {
  const type = contentType.split(";")[0].trim().toLowerCase();
  return INLINE_CONTENT_TYPES.includes(type) ? type : "application/octet-stream";
}

export async function storePrivateFile(params: {
  companyId: string;
  uploadedByUserId: string;
  data: Buffer;
  contentType: string;
  ext: string;
}) {
  const stored = await putEncrypted(params.companyId, params.data);
  const file = await prisma.privateFile.create({
    data: {
      ...stored,
      companyId: params.companyId,
      uploadedByUserId: params.uploadedByUserId,
      contentType: safeContentType(params.contentType),
    },
  });
  return privateFileUrl(file.id, params.ext);
}

export async function readPrivateFile(file: { blobUrl: string; encryptionKey: string }) {
  const res = await fetch(file.blobUrl, { cache: "no-store" });
  if (!res.ok) return null;
  return decryptFile(Buffer.from(await res.arrayBuffer()), Buffer.from(file.encryptionKey, "base64"));
}

// メモの添付は大きい（10MBまで）のでサーバーを通せない。ブラウザが暗号化して直接
// 保管庫へ送ったものを、鍵と一緒に登録する（保管庫に元の中身が置かれることはない）。
export async function registerNoteFile(params: {
  companyId: string;
  userId: string;
  blobUrl: string;
  key: string;
  contentType: string;
}) {
  const url = isLegacyUrl(params.blobUrl) ? new URL(params.blobUrl) : null;
  if (!url || !url.pathname.startsWith(`/${NOTE_ATTACHMENT_PATH_PREFIX}`)) throw new Error("invalid_file");
  const key = Buffer.from(params.key, "base64");
  if (key.length !== 32) throw new Error("invalid_file");
  const blobUrl = `${url.origin}${url.pathname}`;
  // 登録済みのファイルを別の人が登録すると、そのメモを消した時に元のファイルまで消えてしまう
  const [registered, attached] = await Promise.all([
    prisma.privateFile.count({ where: { OR: [{ blobUrl }, { legacyUrl: blobUrl }] } }),
    prisma.noteAttachment.count({ where: { url: blobUrl } }),
  ]);
  if (registered + attached > 0) throw new Error("invalid_file");
  const file = await prisma.privateFile.create({
    data: {
      companyId: params.companyId,
      uploadedByUserId: params.userId,
      purpose: "NOTE",
      blobUrl,
      encryptionKey: key.toString("base64"),
      contentType: safeContentType(params.contentType),
    },
  });
  return privateFileUrl(file.id, params.contentType === "application/pdf" ? "pdf" : params.contentType.split("/")[1]);
}

// アップロードしたファイルを、誰の書類かを決めて保存する。自分がアップロードしたもの
// だけを受け付ける（他人のファイルのURLや、外部のURLを書類として登録させない）。
// スタッフは今開いている会社と別の会社の契約書にも身分証を出せるので、会社もここで決める。
export async function attachPrivateFile(params: {
  url: string;
  userId: string;
  companyId: string;
  subjectUserId: string | null;
  purpose?: "DOCUMENT" | "NOTE";
}) {
  const id = privateFileIdFromUrl(params.url);
  if (!id) throw new Error("invalid_file");
  const result = await prisma.privateFile.updateMany({
    where: {
      id,
      purpose: params.purpose ?? "DOCUMENT",
      uploadedByUserId: params.userId,
      OR: [
        { attachedAt: null },
        // 途中で失敗してやり直した時
        { companyId: params.companyId, subjectUserId: params.subjectUserId },
      ],
    },
    data: { companyId: params.companyId, subjectUserId: params.subjectUserId, attachedAt: new Date() },
  });
  if (result.count === 0) throw new Error("invalid_file");
}

// ---------------------------------------------------------------------------
// 公開で置いていた頃のファイルの置き換え
// ---------------------------------------------------------------------------

const LEGACY = { startsWith: "https://", contains: ".blob.vercel-storage.com/" };

type LegacyFile = { url: string; companyId: string; subjectUserId: string | null; purpose: "DOCUMENT" | "NOTE" };

async function listLegacyFiles(): Promise<LegacyFile[]> {
  const [memberships, history, contracts, todos, notes] = await Promise.all([
    prisma.companyMembership.findMany({
      where: { OR: [{ idDocumentFrontUrl: LEGACY }, { idDocumentBackUrl: LEGACY }] },
      select: { userId: true, companyId: true, idDocumentFrontUrl: true, idDocumentBackUrl: true },
    }),
    prisma.idDocumentUploadHistory.findMany({
      where: { url: LEGACY },
      select: { url: true, membership: { select: { userId: true, companyId: true } } },
    }),
    prisma.staffContract.findMany({
      where: { uploadedDocumentUrl: LEGACY },
      select: { uploadedDocumentUrl: true, staffUserId: true, template: { select: { companyId: true } } },
    }),
    prisma.todoItem.findMany({ where: { imageUrl: LEGACY }, select: { imageUrl: true, companyId: true } }),
    prisma.noteAttachment.findMany({
      where: { url: LEGACY },
      select: {
        url: true,
        staffNote: { select: { membership: { select: { companyId: true } } } },
        relationshipNote: { select: { companyId: true } },
        companyAnnouncement: { select: { companyId: true } },
        teamExpense: { select: { companyId: true } },
        managerNote: { select: { companyId: true } },
      },
    }),
  ]);
  const documents: { url: string | null; companyId: string; subjectUserId: string | null }[] = [
    ...memberships.flatMap((m) =>
      [m.idDocumentFrontUrl, m.idDocumentBackUrl].map((url) => ({ url, companyId: m.companyId, subjectUserId: m.userId })),
    ),
    ...history.map((h) => ({ url: h.url, companyId: h.membership.companyId, subjectUserId: h.membership.userId })),
    ...contracts.map((c) => ({ url: c.uploadedDocumentUrl, companyId: c.template.companyId, subjectUserId: c.staffUserId })),
    ...todos.map((t) => ({ url: t.imageUrl, companyId: t.companyId, subjectUserId: null })),
  ];
  const all = [
    ...documents.map((d) => ({ ...d, purpose: "DOCUMENT" as const })),
    ...notes.map((n) => ({
      url: n.url,
      companyId:
        (n.staffNote?.membership ?? n.relationshipNote ?? n.companyAnnouncement ?? n.teamExpense ?? n.managerNote)?.companyId ?? "",
      subjectUserId: null,
      purpose: "NOTE" as const,
    })),
  ];
  const unique = new Map<string, LegacyFile>();
  for (const f of all) {
    if (!f.url || !isLegacyUrl(f.url)) continue;
    unique.set((f.purpose === "NOTE" ? [f.purpose, f.url] : [f.url, f.companyId, f.subjectUserId]).join("|"), { ...f, url: f.url });
  }
  return [...unique.values()];
}

// 以前は画面から渡されたURLをそのまま保存していたので、取りに行く先を必ず確かめる
function isLegacyUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.endsWith(".blob.vercel-storage.com");
  } catch {
    return false;
  }
}

async function isStillReferenced(url: string) {
  const counts = await Promise.all([
    prisma.companyMembership.count({ where: { OR: [{ idDocumentFrontUrl: url }, { idDocumentBackUrl: url }] } }),
    prisma.idDocumentUploadHistory.count({ where: { url } }),
    prisma.staffContract.count({ where: { uploadedDocumentUrl: url } }),
    prisma.todoItem.count({ where: { imageUrl: url } }),
    prisma.noteAttachment.count({ where: { url } }),
    prisma.promoItem.count({
      where: { OR: [{ imageUrl: url }, { imageUrl2: url }, { imageUrl3: url }, { imageUrl4: url }, { imageUrl5: url }] },
    }),
  ]);
  return counts.some((c) => c > 0);
}

async function replaceLegacyFile(legacy: LegacyFile) {
  const { url, companyId, subjectUserId, purpose } = legacy;
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`download_failed_${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  const contentType = safeContentType(res.headers.get("content-type") ?? "");
  const ext = (new URL(url).pathname.match(/\.([A-Za-z0-9]{1,5})$/)?.[1] ?? "bin").toLowerCase();

  const stored = await putEncrypted(companyId, data);
  try {
    // 元に戻せることを確かめてから、保存先を書き換える
    const readBack = await readPrivateFile(stored);
    if (!readBack?.equals(data)) throw new Error("verify_failed");

    await prisma.$transaction(async (tx) => {
      const file = await tx.privateFile.create({
        data: {
          ...stored,
          companyId,
          uploadedByUserId: subjectUserId ?? "",
          subjectUserId,
          purpose,
          attachedAt: new Date(),
          contentType,
          legacyUrl: url,
        },
      });
      const next = privateFileUrl(file.id, ext);
      let count = 0;
      if (purpose === "NOTE") {
        count += (await tx.noteAttachment.updateMany({ where: { url }, data: { url: next } })).count;
      } else if (subjectUserId) {
        const owner = { companyId, userId: subjectUserId };
        count += (await tx.companyMembership.updateMany({ where: { ...owner, idDocumentFrontUrl: url }, data: { idDocumentFrontUrl: next } })).count;
        count += (await tx.companyMembership.updateMany({ where: { ...owner, idDocumentBackUrl: url }, data: { idDocumentBackUrl: next } })).count;
        count += (await tx.idDocumentUploadHistory.updateMany({ where: { url, membership: owner }, data: { url: next } })).count;
        count += (
          await tx.staffContract.updateMany({
            where: { uploadedDocumentUrl: url, staffUserId: subjectUserId, template: { companyId } },
            data: { uploadedDocumentUrl: next },
          })
        ).count;
      } else {
        count += (await tx.todoItem.updateMany({ where: { companyId, imageUrl: url }, data: { imageUrl: next } })).count;
      }
      // 同時に動いた別の処理が先に置き換えていた
      if (count === 0) throw new Error("already_replaced");
    });
  } catch (err) {
    // 保存先の書き換えが済んでいないと確かめられた時だけ、作りかけのファイルを片付ける
    const used = await prisma.privateFile.count({ where: { blobUrl: stored.blobUrl } }).catch(() => 1);
    if (used === 0) await del(stored.blobUrl).catch(() => {});
    throw err;
  }
}

// 公開で置いていたファイルを暗号化したものに置き換え、どこからも使われなくなった
// 元のファイルを消す。何度動かしてもよい（残った分は次に動いた時に続きから）。
export async function protectLegacyFiles(budgetMs = 40_000) {
  const deadline = Date.now() + budgetMs;
  const targets = await listLegacyFiles();
  let replaced = 0;
  let failed = 0;
  // 1件に数秒かかるので、少しずつ同時に進める
  for (let i = 0; i < targets.length && Date.now() < deadline; i += 4) {
    const results = await Promise.allSettled(targets.slice(i, i + 4).map(replaceLegacyFile));
    for (const r of results) {
      if (r.status === "fulfilled") {
        replaced++;
        continue;
      }
      failed++;
      // URLには中身を見られる力があるので、ログには残さない
      console.error("[private-files] replace failed", r.reason instanceof Error ? r.reason.message : "unknown");
    }
  }

  let deleted = 0;
  const leftovers = await prisma.privateFile.findMany({
    where: { legacyUrl: { not: null } },
    select: { legacyUrl: true, blobUrl: true, encryptionKey: true },
  });
  const byLegacyUrl = new Map<string, typeof leftovers>();
  for (const f of leftovers) byLegacyUrl.set(f.legacyUrl!, [...(byLegacyUrl.get(f.legacyUrl!) ?? []), f]);
  for (const [legacyUrl, files] of byLegacyUrl) {
    if (Date.now() > deadline) break;
    if (await isStillReferenced(legacyUrl)) continue;
    try {
      // 消すと戻せないので、置き換えたファイルが今も開けることをもう一度確かめる
      const readable = await Promise.all(files.map((f) => readPrivateFile(f)));
      if (readable.some((r) => r === null)) throw new Error("unreadable");
      await del(legacyUrl);
      await prisma.privateFile.updateMany({ where: { legacyUrl }, data: { legacyUrl: null } });
      deleted++;
    } catch {
      console.error("[private-files] delete failed");
    }
  }
  return { found: targets.length, replaced, failed, deleted };
}
