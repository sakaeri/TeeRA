"use server";

import { notifyStaffPayslipIssued, notifyStaffInvoiceReviewed, notifyStaffInvoiceMonthChanged, notifyStaffInvoiceRequested } from "@/lib/domain/emailNotifications";
import {
  openStaffInvoice,
  reviewStaffInvoice,
  unapproveStaffInvoice,
  changeStaffInvoiceMonth,
  updateContractorSettings,
  updateContractorShowWorkplace,
  StaffInvoiceError,
  saveCompanyStaffInvoice,
  cancelStaffInvoiceRequest,
  deleteCompanyStaffInvoiceDraft,
  requestAllCompanyStaffInvoices,
  type StaffInvoiceExpense,
} from "@/lib/domain/staffInvoices";
import { listStaff } from "@/lib/domain/roster";
import { revalidatePath } from "next/cache";
import { requireCompanyAdminOrEditor } from "@/lib/auth/session";
import { canManageAny } from "@/lib/auth/permissions";
import { prisma } from "@/lib/prisma";
import { getStaffTeamIds } from "@/lib/domain/teams";
import {
  addCustomLine,
  updateLine,
  deleteLine,
  updateDeductions,
  removeDeduction,
  restoreRemovedDeduction,
  excludeAutoDeduction,
  restoreExcludedLineKey,
  updatePaidLeave,
  setSalarySlipPaymentDay,
  setSalarySlipIssueDate,
  setSalarySlipNote,
  issueSalarySlip,
  reopenSalarySlip,
  renameUnresolvedTaskNames,
  type DeductionItem,
  setSalarySlipGroupShiftLines,
  setSalarySlipShowWorkplace,
  setFollowsBaseWage,
  restoreExcludedSalaryShift,
  setSalarySlipLineOrder,
  skipPayrollCancellation,
  deleteDraftSalarySlip,
  cancelSalarySlipRevision,
} from "@/lib/domain/payroll";

async function assertAccess(salarySlipId: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  const slip = await prisma.salarySlip.findUniqueOrThrow({ where: { id: salarySlipId } });
  const staffTeamIds = await getStaffTeamIds(slip.staffUserId);
  if (slip.companyId !== membership.companyId || !canManageAny(membership, staffTeamIds)) {
    throw new Error("forbidden");
  }
  return { membership, slip };
}

export async function addCustomLineAction(salarySlipId: string, description: string, hours: number, rate: number) {
  await assertAccess(salarySlipId);
  await addCustomLine({ salarySlipId, description, hours, rate });
  revalidatePath("/company/payroll");
}

export async function updateLineAction(lineId: string, hours: number, rate: number) {
  const line = await prisma.salarySlipLine.findUniqueOrThrow({ where: { id: lineId } });
  await assertAccess(line.salarySlipId);
  await updateLine(lineId, { hours, rate });
  revalidatePath("/company/payroll");
}

export async function deleteLineAction(lineId: string) {
  const line = await prisma.salarySlipLine.findUniqueOrThrow({ where: { id: lineId } });
  await assertAccess(line.salarySlipId);
  await deleteLine(lineId);
  revalidatePath("/company/payroll");
}

// ×で外した勤務を明細に戻す
export async function restoreExcludedSalaryShiftAction(salarySlipId: string, shiftId: string) {
  await assertAccess(salarySlipId);
  await restoreExcludedSalaryShift(salarySlipId, String(shiftId));
  revalidatePath("/company/payroll");
}

// 「この月のキャンセル」を✕で外す（キャンセル補償を払わない）
export async function skipPayrollCancellationAction(salarySlipId: string, shiftId: string) {
  await assertAccess(salarySlipId);
  await skipPayrollCancellation(salarySlipId, String(shiftId));
  revalidatePath("/company/payroll");
}

// PDFの行の並び順（▲▼）
export async function setSalarySlipLineOrderAction(salarySlipId: string, lineOrder: string[]) {
  await assertAccess(salarySlipId);
  if (!Array.isArray(lineOrder)) throw new Error("invalid");
  await setSalarySlipLineOrder(salarySlipId, lineOrder);
}

export async function updateDeductionsAction(salarySlipId: string, deductions: DeductionItem[]) {
  await assertAccess(salarySlipId);
  await updateDeductions(salarySlipId, deductions);
  revalidatePath("/company/payroll");
}

// 手で入れた控除を✕で消す（「消した控除」に残る）
export async function removeDeductionAction(salarySlipId: string, deductionId: string) {
  await assertAccess(salarySlipId);
  await removeDeduction(salarySlipId, String(deductionId));
  revalidatePath("/company/payroll");
}

export async function restoreRemovedDeductionAction(salarySlipId: string, deductionId: string) {
  await assertAccess(salarySlipId);
  await restoreRemovedDeduction(salarySlipId, String(deductionId));
  revalidatePath("/company/payroll");
}

export async function setSalarySlipIssueDateAction(salarySlipId: string, issueDate: string) {
  await assertAccess(salarySlipId);
  await setSalarySlipIssueDate(salarySlipId, issueDate);
  revalidatePath("/company/payroll");
}

export async function setSalarySlipPaymentDayAction(salarySlipId: string, paymentDay: string) {
  await assertAccess(salarySlipId);
  await setSalarySlipPaymentDay(salarySlipId, paymentDay);
  revalidatePath("/company/payroll");
}

export async function setSalarySlipShowWorkplaceAction(salarySlipId: string, showWorkplace: boolean) {
  await assertAccess(salarySlipId);
  await setSalarySlipShowWorkplace(salarySlipId, showWorkplace === true);
  revalidatePath("/company/payroll");
}

export async function setSalarySlipGroupShiftLinesAction(salarySlipId: string, groupShiftLines: boolean) {
  await assertAccess(salarySlipId);
  await setSalarySlipGroupShiftLines(salarySlipId, groupShiftLines === true);
  revalidatePath("/company/payroll");
}

export async function setSalarySlipNoteAction(salarySlipId: string, note: string) {
  await assertAccess(salarySlipId);
  await setSalarySlipNote(salarySlipId, note);
  revalidatePath("/company/payroll");
}

export async function updatePaidLeaveAction(
  salarySlipId: string,
  changes: { paidLeaveDaysUsed?: number; paidLeaveDailyRate?: number },
) {
  const { userId } = await requireCompanyAdminOrEditor();
  await assertAccess(salarySlipId);
  await updatePaidLeave(salarySlipId, changes, userId);
  revalidatePath("/company/payroll");
}

export async function issueSalarySlipAction(salarySlipId: string) {
  const { userId } = await requireCompanyAdminOrEditor();
  await assertAccess(salarySlipId);
  await issueSalarySlip({ salarySlipId, issuedByUserId: userId });
  // スタッフのアプリの「給料明細」に届いたことを知らせる（送れなくても発行は成立させる）
  await notifyStaffPayslipIssued(salarySlipId).catch((err) => console.error("[notify] payslip issued failed", err));
  revalidatePath("/company/payroll");
}

// 内容を修正する: 確定済み・発行済みの明細を下書きに戻す。再発行は
// 同月内なら引き続き無料（issueSalarySlipのalreadyIssuedThisMonth判定は
// 過去の発行履歴で見ているため、reopenでは変わらない）。
// 一度も発行していない下書きを消す
export async function deleteDraftSalarySlipAction(salarySlipId: string) {
  await requireCompanyAdminOrEditor();
  await assertAccess(salarySlipId);
  await deleteDraftSalarySlip(salarySlipId);
  revalidatePath("/company/payroll");
}

// 修正をやめる（最後に発行した内容に戻して発行済みにする）
export async function cancelSalarySlipRevisionAction(salarySlipId: string) {
  await assertAccess(salarySlipId);
  await cancelSalarySlipRevision(salarySlipId);
  revalidatePath("/company/payroll");
}

export async function reopenSalarySlipAction(salarySlipId: string) {
  await assertAccess(salarySlipId);
  await reopenSalarySlip(salarySlipId);
  revalidatePath("/company/payroll");
}

// 給与計算画面の「単価未設定」警告に出ている表記ゆれを、まとめて選んで
// 正しい業務内容名に直す（直した結果、次回の再計算で単価が解決すれば
// 警告は消える）。
export async function renameUnresolvedTaskNamesAction(
  salarySlipId: string,
  items: { shiftId: string; workReportId: string; source: "workReport" | "shift" }[],
  newTaskName: string,
) {
  const { slip } = await assertAccess(salarySlipId);
  if (!newTaskName.trim()) throw new Error("invalid_task_name");
  await renameUnresolvedTaskNames({
    companyId: slip.companyId,
    staffUserId: slip.staffUserId,
    items,
    newTaskName: newTaskName.trim(),
  });
  revalidatePath("/company/payroll");
}

// ---- 業務委託のスタッフから届いた請求書 ----

async function assertStaffInvoiceAccess(invoiceId: string) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  const invoice = await prisma.staffInvoice.findUniqueOrThrow({ where: { id: invoiceId } });
  const staffTeamIds = await getStaffTeamIds(invoice.staffUserId);
  if (invoice.companyId !== membership.companyId || !canManageAny(membership, staffTeamIds)) throw new Error("forbidden");
  return { userId, membership, invoice };
}

// 開く（最初の1回だけ、プランの無料枠か1Teeを使う）
export async function openStaffInvoiceAction(invoiceId: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const { userId, membership } = await assertStaffInvoiceAccess(invoiceId);
  try {
    await openStaffInvoice({ invoiceId, companyId: membership.companyId, userId });
  } catch (e) {
    if (e instanceof Error && e.message === "insufficient_tee_balance") {
      return { ok: false, message: "Teeが足りません。チャージしてから開いてください。" };
    }
    throw e;
  }
  revalidatePath("/company/payroll");
  return { ok: true };
}

export async function reviewStaffInvoiceAction(
  invoiceId: string,
  decision: "approve" | "return",
  reason?: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const { userId, membership } = await assertStaffInvoiceAccess(invoiceId);
  try {
    await reviewStaffInvoice({ invoiceId, companyId: membership.companyId, userId, decision, reason });
  } catch (e) {
    if (e instanceof StaffInvoiceError) return { ok: false, message: e.message };
    throw e;
  }
  await notifyStaffInvoiceReviewed(invoiceId).catch((err) => console.error("[notify] staff invoice reviewed failed", err));
  revalidatePath("/company/payroll");
  return { ok: true };
}

// 承認を取り消して「確認待ち」に戻す（会社側だけ。スタッフには知らせない）
export async function unapproveStaffInvoiceAction(invoiceId: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const { membership } = await assertStaffInvoiceAccess(invoiceId);
  try {
    await unapproveStaffInvoice({ invoiceId, companyId: membership.companyId });
  } catch (e) {
    if (e instanceof StaffInvoiceError) return { ok: false, message: e.message };
    throw e;
  }
  revalidatePath("/company/payroll");
  return { ok: true };
}

// スタッフごとの扱い（源泉徴収・消費税）を変える（承認済みの請求書からは変えられない。承認を取り消してから）
export async function updateContractorSettingsAction(invoiceId: string, withholding: boolean, taxExclusive: boolean) {
  const { membership, invoice } = await assertStaffInvoiceAccess(invoiceId);
  if (invoice.status === "APPROVED") throw new Error("approved");
  await updateContractorSettings({
    companyId: membership.companyId,
    staffUserId: invoice.staffUserId,
    withholding: withholding === true,
    taxExclusive: taxExclusive === true,
  });
  revalidatePath("/company/payroll");
}

// 請求書の明細に勤務先を載せるか（会社が決める）
export async function updateContractorShowWorkplaceAction(invoiceId: string, showWorkplace: boolean) {
  const { membership, invoice } = await assertStaffInvoiceAccess(invoiceId);
  if (invoice.status === "APPROVED") throw new Error("approved");
  await updateContractorShowWorkplace({
    companyId: membership.companyId,
    staffUserId: invoice.staffUserId,
    invoiceId,
    showWorkplace: showWorkplace === true,
  });
  revalidatePath("/company/payroll");
}

// 明細の発行履歴から、過去の発行分を消す（画面に出さないだけ。最新の発行分は消せない）
export async function hideSalarySlipIssueAction(salarySlipId: string, issueId: string) {
  await assertAccess(salarySlipId);
  const latest = await prisma.salarySlipIssue.findFirst({
    where: { salarySlipId },
    orderBy: { issuedAt: "desc" },
    select: { id: true },
  });
  if (!latest || latest.id === issueId) throw new Error("cannot_hide_latest");
  await prisma.salarySlipIssue.updateMany({ where: { id: issueId, salarySlipId }, data: { hiddenAt: new Date() } });
  revalidatePath("/company/payroll");
}

// 「●●のA業務は基本給と同じでいいですか？」→［基本給と同じにする］：その勤務先×業務内容のスタッフの単価を「基本給と同じ」にする
export async function setFollowsBaseWageAction(staffUserId: string, items: { taskName: string; companyRelationshipId: string | null }[]) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageAny(membership, await getStaffTeamIds(staffUserId))) throw new Error("forbidden");
  const staff = await prisma.companyMembership.findFirst({ where: { companyId: membership.companyId, userId: staffUserId } });
  if (!staff) throw new Error("forbidden");
  const list = (Array.isArray(items) ? items : []).map((i) => ({ taskName: String(i.taskName), companyRelationshipId: i.companyRelationshipId ? String(i.companyRelationshipId) : null }));
  for (const it of list) {
    if (it.companyRelationshipId) {
      const rel = await prisma.companyRelationship.findFirst({ where: { id: it.companyRelationshipId, agencyCompanyId: membership.companyId } });
      if (!rel) throw new Error("forbidden");
    }
  }
  await setFollowsBaseWage({ companyId: membership.companyId, staffUserId, items: list });
  revalidatePath("/company/payroll");
  revalidatePath("/company/roster");
}

// 請求書の対象月を変える（スタッフが月を間違えて出した時）。本人に知らせる
export async function changeStaffInvoiceMonthAction(
  invoiceId: string,
  targetMonth: string,
): Promise<{ ok: true; targetMonth: string } | { ok: false; message: string }> {
  const { membership } = await assertStaffInvoiceAccess(invoiceId);
  let result;
  try {
    result = await changeStaffInvoiceMonth({ invoiceId, companyId: membership.companyId, targetMonth });
  } catch (e) {
    if (e instanceof StaffInvoiceError) return { ok: false, message: e.message };
    throw e;
  }
  if (result.fromMonth !== result.invoice.targetMonth) {
    await notifyStaffInvoiceMonthChanged(invoiceId, result.fromMonth).catch((err) => console.error("[notify] staff invoice month changed failed", err));
  }
  revalidatePath("/company/payroll");
  return { ok: true, targetMonth: result.invoice.targetMonth };
}

// 勤務から入る控除（食堂の利用など）を✕で外す
export async function excludeAutoDeductionAction(salarySlipId: string, deductionId: string) {
  await assertAccess(salarySlipId);
  await excludeAutoDeduction(salarySlipId, String(deductionId));
  revalidatePath("/company/payroll");
}

// ✕で外した手当・残業・月給・控除を戻す
export async function restoreExcludedLineKeyAction(salarySlipId: string, key: string) {
  await assertAccess(salarySlipId);
  await restoreExcludedLineKey(salarySlipId, String(key));
  revalidatePath("/company/payroll");
}

// ---- 会社が作る業務委託の請求書（下書き → スタッフに確認を依頼） ----

async function assertStaffAccess(staffUserId: string) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  if (!canManageAny(membership, await getStaffTeamIds(staffUserId))) throw new Error("forbidden");
  return { userId, membership };
}

// 下書きの保存（request=true ならスタッフに確認を依頼する）
export async function saveCompanyStaffInvoiceAction(params: {
  staffUserId: string;
  targetMonth: string;
  sequence: number;
  input: { expenses: StaffInvoiceExpense[]; uncheckedShiftIds: string[]; note: string; withholding: boolean; taxExclusive: boolean };
  request: boolean;
}): Promise<{ ok: true; charged: "tee" | "quota" | "none" } | { ok: false; message: string }> {
  const { userId, membership } = await assertStaffAccess(params.staffUserId);
  let result;
  try {
    result = await saveCompanyStaffInvoice({ companyId: membership.companyId, userId, ...params });
  } catch (e) {
    if (e instanceof StaffInvoiceError) return { ok: false, message: e.message };
    if (e instanceof Error && e.message === "insufficient_tee_balance") {
      return { ok: false, message: "Teeが足りません。チャージしてから確認を依頼してください。" };
    }
    throw e;
  }
  if (params.request) await notifyStaffInvoiceRequested(result.invoice.id).catch((err) => console.error("[notify] staff invoice requested failed", err));
  revalidatePath("/company/payroll");
  return { ok: true, charged: result.charged };
}

// 確認の依頼を取り消して下書きに戻す
export async function cancelStaffInvoiceRequestAction(invoiceId: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const { membership } = await assertStaffInvoiceAccess(invoiceId);
  try {
    await cancelStaffInvoiceRequest({ companyId: membership.companyId, invoiceId });
  } catch (e) {
    if (e instanceof StaffInvoiceError) return { ok: false, message: e.message };
    throw e;
  }
  revalidatePath("/company/payroll");
  return { ok: true };
}

// まだ依頼していない下書きを消す
export async function deleteCompanyStaffInvoiceDraftAction(invoiceId: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const { membership } = await assertStaffInvoiceAccess(invoiceId);
  try {
    await deleteCompanyStaffInvoiceDraft({ companyId: membership.companyId, invoiceId });
  } catch (e) {
    if (e instanceof StaffInvoiceError) return { ok: false, message: e.message };
    throw e;
  }
  revalidatePath("/company/payroll");
  return { ok: true };
}

// その月の業務委託のスタッフに、まとめて確認を依頼する（自分が扱えるスタッフの分だけ）
export async function requestAllCompanyStaffInvoicesAction(
  targetMonth: string,
): Promise<{ ok: true; requested: number; skipped: number; stoppedForTee: boolean } | { ok: false; message: string }> {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  const staff = await listStaff(membership.companyId);
  const accessible = [];
  for (const s of staff) {
    if (canManageAny(membership, await getStaffTeamIds(s.userId))) accessible.push(s.userId);
  }
  const result = await requestAllCompanyStaffInvoices({ companyId: membership.companyId, targetMonth, staffUserIds: accessible, userId });
  for (const id of result.requested) {
    await notifyStaffInvoiceRequested(id).catch((err) => console.error("[notify] staff invoice requested failed", err));
  }
  revalidatePath("/company/payroll");
  return { ok: true, requested: result.requested.length, skipped: result.skipped, stoppedForTee: result.stoppedForTee };
}
