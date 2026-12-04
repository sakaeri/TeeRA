import "server-only";
import { prisma } from "@/lib/prisma";
import { isLeaderOnly } from "@/lib/auth/permissions";
import type { ActiveMembership } from "@/lib/auth/session";
import { validateNoteAttachments, deleteNoteAttachmentFiles } from "@/lib/domain/noteAttachments";
import { normalizeNoteTitle, noteAttachmentView, type NoteAttachmentInput } from "@/lib/noteAttachments";

// 管理メモ：本部の管理者・編集者とチームのマネージャーだけが見る・書く会社内の情報共有。
// スタッフ詳細の社内メモと同じく追記式（本文は直さず、誤記は削除して書き直す）で、タイトルだけ付け直せる。

// 見る・書くことができる人（本部の管理者・編集者と、どこかのチームのマネージャー。リーダーだけの人は含まない）
export function canUseManagerNotes(membership: ActiveMembership) {
  return !isLeaderOnly(membership);
}

export async function listManagerNotes(companyId: string) {
  const notes = await prisma.managerNote.findMany({
    where: { companyId },
    include: { attachments: { orderBy: { createdAt: "asc" } } },
    orderBy: { createdAt: "desc" },
  });
  const authorIds = [...new Set(notes.map((n) => n.authorUserId).filter((id): id is string => Boolean(id)))];
  const authors = authorIds.length
    ? new Map((await prisma.user.findMany({ where: { id: { in: authorIds } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]))
    : new Map<string, string>();
  return notes.map((n) => ({
    id: n.id,
    title: n.title,
    content: n.content,
    pinned: n.pinned,
    authorName: (n.authorUserId ? authors.get(n.authorUserId) : null) ?? "",
    createdAt: n.createdAt.toISOString().slice(0, 10),
    attachments: n.attachments.map(noteAttachmentView),
  }));
}

export async function addManagerNote(params: {
  companyId: string;
  authorUserId: string;
  title?: string | null;
  content: string;
  attachments?: NoteAttachmentInput[];
}) {
  const content = params.content.trim();
  const attachments = validateNoteAttachments(params.attachments);
  if (!content && attachments.length === 0) throw new Error("empty_content");
  const title = normalizeNoteTitle(params.title);
  // 固定している塊に続きを書いたら、そのメモも固定にそろえる
  const pinned = title
    ? Boolean(await prisma.managerNote.findFirst({ where: { companyId: params.companyId, title, pinned: true }, select: { id: true } }))
    : false;
  return prisma.managerNote.create({
    data: { companyId: params.companyId, authorUserId: params.authorUserId, title, content, pinned, attachments: { create: attachments } },
  });
}

export async function setManagerNoteTitle(params: { companyId: string; noteId: string; title: string | null }) {
  const note = await prisma.managerNote.findFirstOrThrow({ where: { id: params.noteId, companyId: params.companyId } });
  const title = normalizeNoteTitle(params.title);
  const pinned = title
    ? Boolean(await prisma.managerNote.findFirst({ where: { companyId: params.companyId, title, pinned: true, id: { not: note.id } }, select: { id: true } }))
    : note.pinned;
  return prisma.managerNote.update({ where: { id: note.id }, data: { title, pinned } });
}

// 固定・固定を外す。タイトルの塊なら塊ごと、タイトルなしのメモはその1件
export async function setManagerNotePinned(params: { companyId: string; noteId: string; pinned: boolean }) {
  const note = await prisma.managerNote.findFirstOrThrow({ where: { id: params.noteId, companyId: params.companyId } });
  if (note.title) {
    await prisma.managerNote.updateMany({ where: { companyId: params.companyId, title: note.title }, data: { pinned: params.pinned } });
  } else {
    await prisma.managerNote.update({ where: { id: note.id }, data: { pinned: params.pinned } });
  }
}

export async function deleteManagerNote(params: { companyId: string; noteId: string }) {
  const note = await prisma.managerNote.findFirstOrThrow({ where: { id: params.noteId, companyId: params.companyId }, include: { attachments: true } });
  await prisma.managerNote.delete({ where: { id: note.id } });
  await deleteNoteAttachmentFiles(note.attachments.map((a) => a.url));
}
