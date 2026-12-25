"use server";

import { revalidatePath } from "next/cache";
import { normalizeFiscalStartMonth } from "@/lib/fiscalYear";
import { prisma } from "@/lib/prisma";
import { requireCompanyAdminOrEditor } from "@/lib/auth/session";
import { isCompanyScopeAdmin, isLeaderOnly } from "@/lib/auth/permissions";
import { setStaffFinanceTeam } from "@/lib/domain/teamFinance";
import { addProfitDeduction, deleteProfitDeduction } from "@/lib/domain/profitDeductions";
import {
  addExpensePreset,
  createTeamExpense,
  deleteExpensePreset,
  deleteTeamExpense,
  updateTeamExpense,
  type TeamExpenseInput,
} from "@/lib/domain/teamExpenses";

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
  const { userId, membership } = await requireFinanceMember();
  await updateTeamExpense(membership, userId, id, input);
  revalidatePath("/company/finance");
}

export async function deleteTeamExpenseAction(id: string) {
  const { membership } = await requireFinanceMember();
  await deleteTeamExpense(membership, id);
  revalidatePath("/company/finance");
}

// 月給・手当など勤務に結びつかない人件費を入れるチームを、その月から変える（本部だけ）
export async function setStaffFinanceTeamAction(staffUserId: string, fromMonth: string, target: string) {
  const { membership } = await requireFinanceMember();
  if (!isCompanyScopeAdmin(membership)) throw new Error("forbidden");
  await setStaffFinanceTeam({ companyId: membership.companyId, staffUserId, fromMonth, target });
  revalidatePath("/company/finance");
}

// 経費の「よく使う項目」
export async function addExpensePresetAction(input: { teamId: string | null; name: string; amount: number }) {
  const { membership } = await requireFinanceMember();
  await addExpensePreset(membership, input);
  revalidatePath("/company/finance");
}

export async function deleteExpensePresetAction(id: string) {
  const { membership } = await requireFinanceMember();
  await deleteExpensePreset(membership, id);
  revalidatePath("/company/finance");
}

// 利益から◯％を引く項目（本部の管理者だけ）
export async function addProfitDeductionAction(input: { name: string; percent: number }) {
  const { membership } = await requireFinanceMember();
  if (!isCompanyScopeAdmin(membership)) throw new Error("forbidden");
  await addProfitDeduction(membership.companyId, input);
  revalidatePath("/company/finance");
}

export async function deleteProfitDeductionAction(id: string) {
  const { membership } = await requireFinanceMember();
  if (!isCompanyScopeAdmin(membership)) throw new Error("forbidden");
  await deleteProfitDeduction(membership.companyId, id);
  revalidatePath("/company/finance");
}

// 会社負担の社会保険料を人件費に入れるかどうか（本部の管理者だけ）
export async function setFinanceSocialInsuranceAction(enabled: boolean) {
  const { membership } = await requireFinanceMember();
  if (!isCompanyScopeAdmin(membership)) throw new Error("forbidden");
  await prisma.company.update({ where: { id: membership.companyId }, data: { financeEmployerSocialInsurance: enabled === true } });
  revalidatePath("/company/finance");
}

// 収支の「年間」の年度初めの月（本部の管理者だけ）
export async function setFinanceFiscalStartMonthAction(month: number) {
  const { membership } = await requireFinanceMember();
  if (!isCompanyScopeAdmin(membership)) throw new Error("forbidden");
  await prisma.company.update({ where: { id: membership.companyId }, data: { financeFiscalStartMonth: normalizeFiscalStartMonth(month) } });
  revalidatePath("/company/finance");
}
