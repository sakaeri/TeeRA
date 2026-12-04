"use server";

import { revalidatePath } from "next/cache";
import { requireCompanyAdminOrEditor } from "@/lib/auth/session";
import { isLeaderOnly } from "@/lib/auth/permissions";
import { createTeamExpense, deleteTeamExpense, updateTeamExpense, type TeamExpenseInput } from "@/lib/domain/teamExpenses";

async function requireFinanceMember() {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  if (isLeaderOnly(membership)) throw new Error("forbidden");
  return { userId, membership };
}

export async function createTeamExpenseAction(input: TeamExpenseInput) {
  const { userId, membership } = await requireFinanceMember();
  await createTeamExpense(membership, userId, input);
  revalidatePath("/company/finance");
}

export async function updateTeamExpenseAction(id: string, input: TeamExpenseInput & { keepAttachmentIds: string[] }) {
  const { membership } = await requireFinanceMember();
  await updateTeamExpense(membership, id, input);
  revalidatePath("/company/finance");
}

export async function deleteTeamExpenseAction(id: string) {
  const { membership } = await requireFinanceMember();
  await deleteTeamExpense(membership, id);
  revalidatePath("/company/finance");
}
