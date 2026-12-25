"use server";

import { revalidatePath } from "next/cache";
import { requireCompanyAdminOrEditor } from "@/lib/auth/session";
import { canManageAny, canManageShifts } from "@/lib/auth/permissions";
import { getClientTeamIds, getStaffTeamIds } from "@/lib/domain/teams";
import { prisma } from "@/lib/prisma";

// money：請求額・支給額を決める時。請求書・給料明細を作れる人だけ（リーダーは不可）
async function assertCancellation(shiftId: string, money?: "invoice" | "payroll") {
  const { membership } = await requireCompanyAdminOrEditor();
  const shift = await prisma.shift.findUniqueOrThrow({ where: { id: shiftId }, include: { cancellation: true } });
  if (shift.companyId !== membership.companyId || !shift.cancellation) throw new Error("forbidden");
  const teamIds = [
    ...(shift.teamId ? [shift.teamId] : []),
    ...(money !== "payroll" && shift.companyRelationshipId ? await getClientTeamIds(shift.companyRelationshipId) : []),
    ...(money !== "invoice" ? await getStaffTeamIds(shift.staffUserId) : []),
  ];
  if (!canManageAny(membership, teamIds) && (money || !canManageShifts(membership, shift.teamId))) throw new Error("forbidden");
  return shift;
}

// キャンセルのメモ（電話で受けた内容など）
export async function setCancellationNoteAction(shiftId: string, note: string) {
  await assertCancellation(shiftId);
  const value = String(note ?? "").trim().slice(0, 500);
  await prisma.shiftCancellation.update({ where: { shiftId }, data: { note: value || null } });
  revalidatePath("/company/invoices");
  revalidatePath("/company/payroll");
}

function yen(amount: number) {
  return Math.max(0, Math.min(10_000_000, Math.round(Number(amount) || 0)));
}

// 請求書の「この月のキャンセル」：キャンセル料を決めて請求書に入れる
export async function billCancellationFeeAction(shiftId: string, feeAmount: number) {
  const shift = await assertCancellation(shiftId, "invoice");
  const fee = yen(feeAmount);
  if (fee <= 0) throw new Error("invalid_fee");
  await prisma.shiftCancellation.update({ where: { shiftId }, data: { feeAmount: fee, feeReviewPending: false } });
  // 前に×で外していたら、外した記録も消す（また明細に入るように）
  const invoices = await prisma.invoice.findMany({
    where: { issuingCompanyId: shift.companyId, companyRelationshipId: shift.companyRelationshipId ?? undefined, status: "DRAFT" },
    select: { id: true, excludedShiftIds: true },
  });
  for (const inv of invoices) {
    const excluded = (inv.excludedShiftIds as string[]) ?? [];
    if (excluded.includes(shiftId)) {
      await prisma.invoice.update({ where: { id: inv.id }, data: { excludedShiftIds: excluded.filter((id) => id !== shiftId) } });
    }
  }
  revalidatePath("/company/invoices");
}

// 給料明細の「この月のキャンセル」：スタッフへのキャンセル補償の額を決めて給料明細に入れる
export async function payCancellationToStaffAction(shiftId: string, amount: number) {
  await assertCancellation(shiftId, "payroll");
  const pay = yen(amount);
  if (pay <= 0) throw new Error("invalid_amount");
  await prisma.shiftCancellation.update({ where: { shiftId }, data: { staffPayAmount: pay } });
  revalidatePath("/company/payroll");
}
