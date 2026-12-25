import { del } from "@vercel/blob";
import { prisma } from "@/lib/prisma";
import { attachPrivateFile, privateFileIdFromUrl } from "@/lib/domain/privateFiles";
import {
  MAX_NOTE_ATTACHMENTS,
  MAX_NOTE_ATTACHMENT_BYTES,
  NOTE_ATTACHMENT_CONTENT_TYPES,
  type NoteAttachmentInput,
} from "@/lib/noteAttachments";

// メモと一緒に送られてきた添付ファイルを確かめて、このメモのものにする。自分がアップロードした
// 添付用のファイルだけを受け付ける（任意のURLや、他の人のファイルを保存させない）。
// keep は、直す前から付いていた添付（そのまま残せる）。
export async function claimNoteAttachments(
  inputs: NoteAttachmentInput[] | undefined,
  owner: { userId: string; companyId: string; keep?: { url: string }[] },
): Promise<NoteAttachmentInput[]> {
  const list = inputs ?? [];
  if (list.length > MAX_NOTE_ATTACHMENTS) throw new Error("too_many_attachments");
  const keepUrls = new Set((owner.keep ?? []).map((a) => a.url));
  if (new Set(list.map((a) => a.url)).size !== list.length) throw new Error("invalid_attachment");

  const checked = list.map((a) => {
    if (typeof a.url !== "string") throw new Error("invalid_attachment");
    if (!(NOTE_ATTACHMENT_CONTENT_TYPES as readonly string[]).includes(a.contentType)) throw new Error("invalid_attachment");
    if (!Number.isFinite(a.size) || a.size <= 0 || a.size > MAX_NOTE_ATTACHMENT_BYTES) throw new Error("invalid_attachment");
    const fileName = (a.fileName || "ファイル").slice(0, 200);
    return { url: a.url, fileName, contentType: a.contentType, size: Math.round(a.size) };
  });
  const added = checked.filter((a) => !keepUrls.has(a.url)).map((a) => a.url);
  // もう別のメモに付いているファイルは使い回させない（片方を消すと両方消えるため）
  if (added.length > 0 && (await prisma.noteAttachment.count({ where: { url: { in: added } } })) > 0) {
    throw new Error("invalid_attachment");
  }
  for (const url of added) {
    await attachPrivateFile({ url, userId: owner.userId, companyId: owner.companyId, subjectUserId: null, purpose: "NOTE" });
  }
  return checked;
}

// メモを消したら、添付ファイルの実体も消す（失敗してもメモの削除は取り消さない）
export async function deleteNoteAttachmentFiles(urls: string[]) {
  if (urls.length === 0 || !process.env.BLOB_READ_WRITE_TOKEN) return;
  try {
    const ids = urls.map(privateFileIdFromUrl).filter((id): id is string => id !== null);
    const files = ids.length
      ? await prisma.privateFile.findMany({ where: { id: { in: ids }, purpose: "NOTE" }, select: { id: true, blobUrl: true, legacyUrl: true } })
      : [];
    const targets = [
      ...urls.filter((url) => privateFileIdFromUrl(url) === null),
      ...files.flatMap((f) => (f.legacyUrl ? [f.blobUrl, f.legacyUrl] : [f.blobUrl])),
    ];
    if (targets.length > 0) await del(targets);
    if (files.length > 0) await prisma.privateFile.deleteMany({ where: { id: { in: files.map((f) => f.id) } } });
  } catch (err) {
    console.error("note attachment delete failed", err instanceof Error ? err.message : "unknown");
  }
}
