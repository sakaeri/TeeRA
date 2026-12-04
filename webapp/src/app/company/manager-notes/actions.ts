"use server";

import { revalidatePath } from "next/cache";
import { requireCompanyAdminOrEditor } from "@/lib/auth/session";
import type { NoteAttachmentInput } from "@/lib/noteAttachments";
import {
  addManagerNote,
  canUseManagerNotes,
  deleteManagerNote,
  setManagerNoteTitle,
} from "@/lib/domain/managerNotes";

// 管理メモ（本部の管理者・編集者とマネージャーだけ）
async function requireManagerNotes() {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  if (!canUseManagerNotes(membership)) throw new Error("forbidden");
  return { userId, companyId: membership.companyId };
}

export async function addManagerNoteAction(input: { title: string | null; content: string; attachments: NoteAttachmentInput[] }) {
  const { userId, companyId } = await requireManagerNotes();
  await addManagerNote({ companyId, authorUserId: userId, ...input });
  revalidatePath("/company");
}

export async function setManagerNoteTitleAction(noteIds: string[], title: string | null) {
  const { companyId } = await requireManagerNotes();
  await setManagerNoteTitle({ companyId, noteIds, title });
  revalidatePath("/company");
}

export async function deleteManagerNoteAction(noteId: string) {
  const { companyId } = await requireManagerNotes();
  await deleteManagerNote({ companyId, noteId });
  revalidatePath("/company");
}
