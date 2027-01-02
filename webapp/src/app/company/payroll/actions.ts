"use server";

import { Prisma } from "@/generated/prisma/client";
import { notifyStaffPayslipIssued, notifyStaffInvoiceReviewed, notifyStaffInvoiceMonthChanged, notifyStaffInvoiceRequested } from "@/lib/domain/emailNotifications";
import {
  openStaffInvoice,
  reviewStaffInvoice,
  unapproveStaffInvoice,
  changeStaffInvoiceMonth,
  updateContractorSettings,
  updateContractorShowWorkplace,
  StaffInvoiceError,
  requestSalarySlipToStaff,
  cancelSalarySlipRequest,
  reopenIssuedStaffInvoice,
  cancelIssuedStaffInvoiceRevision,
  setContractorTaxExclusive,
  deleteReceivedStaffInvoice,
} from "@/lib/domain/staffInvoices";
import { revalidatePath } from "next/cache";
import { isTeeShortage, type TeeSpendResult } from "@/lib/teeShortage";
import { includeMissedEarlierShifts, dismissMissedEarlierShift, setSalarySlipPeriodEnd, createNextSalarySlip } from "@/lib/domain/payroll";
import { requireCompanyAdminOrEditor } from "@/lib/auth/session";
import { canManageAny } from "@/lib/auth/permissions";
import { prisma } from "@/lib/prisma";
import { getStaffTeamIds } from "@/lib/domain/teams";
import { paidData } from "@/lib/domain/paidCheck";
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
  applySlipRecalc,
  setSalarySlipLineOrder,
  skipPayrollCancellation,
  deleteDraftSalarySlip,
  dropLinesPaidElsewhere,
  cancelSalarySlipRevision,
} from "@/lib/domain/payroll";

async function assertAccess(salarySlipId: string, opts: { allowLocked?: boolean } = {}) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  const slip = await prisma.salarySlip.findUniqueOrThrow({ where: { id: salarySlipId } });
  const staffTeamIds = await getStaffTeamIds(slip.staffUserId);
  if (slip.companyId !== membership.companyId || !canManageAny(membership, staffTeamIds)) {
    throw new Error("forbidden");
  }
  // スタッフに確認を依頼している間・スタッフが請求書として発行した後は、支払明細を直せない
  if (!opts.allowLocked && (slip.status === "REQUESTED" || slip.status === "INVOICED")) throw new Error("slip_locked");
  return { userId, membership, slip };
}

// 発行済みの明細は、開いたままの古い画面からは直せない（「内容を修正する」で下書きに戻してから直す）
async function assertDraft(id: string) {
  const access = await assertAccess(id);
  if (access.slip.status !== "DRAFT") throw new Error("not_draft");
  return access;
}

export async function addCustomLineAction(salarySlipId: string, description: string, hours: number, rate: number) {
  await assertDraft(salarySlipId);
  await addCustomLine({ salarySlipId, description, hours, rate });
  revalidatePath("/company/payroll");
}

export async function updateLineAction(lineId: string, hours: number, rate: number) {
  const line = await prisma.salarySlipLine.findUniqueOrThrow({ where: { id: lineId } });
  await assertDraft(line.salarySlipId);
  await updateLine(lineId, { hours, rate });
  revalidatePath("/company/payroll");
}

export async function deleteLineAction(lineId: string) {
  const line = await prisma.salarySlipLine.findUniqueOrThrow({ where: { id: lineId } });
  await assertDraft(line.salarySlipId);
  await deleteLine(lineId);
  revalidatePath("/company/payroll");
}

// ×で外した勤務を明細に戻す
// 前の月までの入れ忘れの勤務を、この明細に入れる／❌（払わない）
export async function includeMissedEarlierShiftsAction(salarySlipId: string, shiftIds: string[]) {
  await assertAccess(salarySlipId);
  if (!Array.isArray(shiftIds)) throw new Error("invalid");
  await includeMissedEarlierShifts(salarySlipId, shiftIds.map(String).slice(0, 500));
  revalidatePath("/company/payroll");
}

// 週払い：この明細の「◯日まで」（null＝締め日まで）
export async function setSalarySlipPeriodEndAction(salarySlipId: string, periodEnd: string | null) {
  await assertAccess(salarySlipId);
  await setSalarySlipPeriodEnd(salarySlipId, periodEnd ? String(periodEnd) : null);
  revalidatePath("/company/payroll");
}

// 週払い：次の分の支払明細を作る。作った明細の番号を返す（その画面を開く）
export async function createNextSalarySlipAction(salarySlipId: string) {
  const { slip } = await assertAccess(salarySlipId, { allowLocked: true });
  const sequence = await createNextSalarySlip({ companyId: slip.companyId, staffUserId: slip.staffUserId, targetMonth: slip.targetMonth });
  revalidatePath("/company/payroll");
  return { sequence, staffUserId: slip.staffUserId, targetMonth: slip.targetMonth };
}

export async function dismissMissedEarlierShiftAction(salarySlipId: string, shiftId: string) {
  await assertAccess(salarySlipId);
  await dismissMissedEarlierShift(salarySlipId, String(shiftId));
  revalidatePath("/company/payroll");
}

export async function restoreExcludedSalaryShiftAction(salarySlipId: string, shiftId: string) {
  await assertAccess(salarySlipId);
  await restoreExcludedSalaryShift(salarySlipId, String(shiftId));
  revalidatePath("/company/payroll");
}

// 発行した後に直している明細を、選んだものだけ今の単価・業務報告で計算し直す
export async function applySlipRecalcAction(salarySlipId: string, keys: string[]) {
  await assertDraft(salarySlipId);
  if (!Array.isArray(keys)) throw new Error("invalid");
  await applySlipRecalc(salarySlipId, keys.map(String).slice(0, 500));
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
  await assertDraft(salarySlipId);
  await updateDeductions(salarySlipId, deductions);
  revalidatePath("/company/payroll");
}

// 手で入れた控除を✕で消す（「消した控除」に残る）
export async function removeDeductionAction(salarySlipId: string, deductionId: string) {
  await assertDraft(salarySlipId);
  await removeDeduction(salarySlipId, String(deductionId));
  revalidatePath("/company/payroll");
}

export async function restoreRemovedDeductionAction(salarySlipId: string, deductionId: string) {
  await assertDraft(salarySlipId);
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
  await assertDraft(salarySlipId);
  await updatePaidLeave(salarySlipId, changes, userId);
  revalidatePath("/company/payroll");
}

export async function issueSalarySlipAction(salarySlipId: string): Promise<TeeSpendResult | { ok: false; reason: "paid_elsewhere" }> {
  const { userId } = await requireCompanyAdminOrEditor();
  await assertAccess(salarySlipId);
  try {
    await issueSalarySlip({ salarySlipId, issuedByUserId: userId });
  } catch (e) {
    if (isTeeShortage(e)) return { ok: false, reason: "insufficient_tee" };
    // 載せていた勤務が、ほかの明細・スタッフの請求書に入っていた：外して、確かめてからもう一度発行してもらう
    if (e instanceof Error && e.message === "paid_elsewhere") {
      await dropLinesPaidElsewhere(salarySlipId);
      revalidatePath("/company/payroll");
      return { ok: false, reason: "paid_elsewhere" };
    }
    // もう発行されている（2回押した時など）
    if (e instanceof Error && e.message === "already_issued") {
      revalidatePath("/company/payroll");
      return { ok: true };
    }
    throw e;
  }
  // スタッフのアプリの「給料明細」に届いたことを知らせる（送れなくても発行は成立させる）
  await notifyStaffPayslipIssued(salarySlipId).catch((err) => console.error("[notify] payslip issued failed", err));
  revalidatePath("/company/payroll");
  return { ok: true };
}

// 内容を修正する: 確定済み・発行済みの明細を下書きに戻す。再発行は
// 同月内なら引き続き無料（issueSalarySlipのalreadyIssuedThisMonth判定は
// 過去の発行履歴で見ているため、reopenでは変わらない）。
// 一度も発行していない下書きを消す
export async function deleteDraftSalarySlipAction(salarySlipId: string) {
  const { userId } = await assertAccess(salarySlipId);
  await deleteDraftSalarySlip(salarySlipId, userId);
  revalidatePath("/company/payroll");
}

// 修正をやめる（最後に発行した内容に戻して発行済みにする）
export async function cancelSalarySlipRevisionAction(salarySlipId: string) {
  const { userId, membership } = await assertAccess(salarySlipId);
  const revisingInvoice = await prisma.staffInvoice.count({ where: { sourceSalarySlipId: salarySlipId, lastIssued: { not: Prisma.DbNull } } });
  try {
    if (revisingInvoice > 0) await cancelIssuedStaffInvoiceRevision({ companyId: membership.companyId, salarySlipId, userId });
    else await cancelSalarySlipRevision(salarySlipId, userId);
  } catch (e) {
    // 前に発行した時の勤務が、ほかの明細・スタッフの請求書に入っている（戻すと二重払いになる）
    if (e instanceof Error && e.message === "paid_elsewhere") return { ok: false as const };
    throw e;
  }
  revalidatePath("/company/payroll");
  return { ok: true as const };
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

// スタッフから届いた請求書を削除する（スタッフには知らせない）
export async function deleteReceivedStaffInvoiceAction(invoiceId: string): Promise<{ ok: true; targetMonth: string } | { ok: false; message: string }> {
  const { membership } = await assertStaffInvoiceAccess(invoiceId);
  try {
    const invoice = await deleteReceivedStaffInvoice({ invoiceId, companyId: membership.companyId });
    revalidatePath("/company/payroll");
    return { ok: true, targetMonth: invoice.targetMonth };
  } catch (e) {
    if (e instanceof StaffInvoiceError) return { ok: false, message: e.message };
    throw e;
  }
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

// ---- 業務委託の人の支払明細を、スタッフに確認してもらって請求書にする ----

// 支払明細の内容で、スタッフに確認を依頼する（この時に1件分を使う）
export async function requestSalarySlipToStaffAction(salarySlipId: string): Promise<{ ok: true; charged: "tee" | "quota" | "none" } | { ok: false; message: string }> {
  const { userId, membership } = await assertAccess(salarySlipId);
  let result;
  try {
    result = await requestSalarySlipToStaff({ companyId: membership.companyId, salarySlipId, userId });
  } catch (e) {
    if (e instanceof StaffInvoiceError) return { ok: false, message: e.message };
    if (e instanceof Error && e.message === "insufficient_tee_balance") {
      return { ok: false, message: "Teeが足りません。チャージしてから確認を依頼してください。" };
    }
    if (e instanceof Error && e.message === "paid_elsewhere") {
      await dropLinesPaidElsewhere(salarySlipId);
      revalidatePath("/company/payroll");
      return { ok: false, message: "ほかの明細や請求書に入っている勤務があったので、外しました。確かめて、もう一度依頼してください。" };
    }
    throw e;
  }
  await notifyStaffInvoiceRequested(result.invoice.id).catch((err) => console.error("[notify] staff invoice requested failed", err));
  revalidatePath("/company/payroll");
  return { ok: true, charged: result.charged };
}

// 確認の依頼を取り消して、支払明細を下書きに戻す
export async function cancelSalarySlipRequestAction(salarySlipId: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const { membership } = await assertAccess(salarySlipId, { allowLocked: true });
  try {
    await cancelSalarySlipRequest({ companyId: membership.companyId, salarySlipId });
  } catch (e) {
    if (e instanceof StaffInvoiceError) return { ok: false, message: e.message };
    throw e;
  }
  revalidatePath("/company/payroll");
  return { ok: true };
}

// 内容を修正する：スタッフが発行した請求書を、支払明細の下書きに戻して直せるようにする
export async function reopenIssuedStaffInvoiceAction(salarySlipId: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const { membership } = await assertAccess(salarySlipId, { allowLocked: true });
  try {
    await reopenIssuedStaffInvoice({ companyId: membership.companyId, salarySlipId });
  } catch (e) {
    if (e instanceof StaffInvoiceError) return { ok: false, message: e.message };
    throw e;
  }
  revalidatePath("/company/payroll");
  return { ok: true };
}

// 請求書に消費税（10%）を上乗せするか（スタッフごとの設定。次からの請求書にも使う）
export async function setContractorTaxExclusiveAction(salarySlipId: string, taxExclusive: boolean) {
  const { membership, slip } = await assertAccess(salarySlipId);
  await setContractorTaxExclusive({ companyId: membership.companyId, staffUserId: slip.staffUserId, taxExclusive });
  revalidatePath("/company/payroll");
}

// 発行履歴の「振込済み」の記録（paidAmount は画面に出ていた金額。null で取り消し）
export async function setSalarySlipPaidAction(salarySlipId: string, paidAmount: number | null) {
  const { userId } = await assertAccess(salarySlipId);
  await prisma.salarySlip.updateMany({ where: { id: salarySlipId, status: "ISSUED" }, data: paidData(paidAmount, userId) });
  revalidatePath("/company/payroll");
}

export async function setStaffInvoicePaidAction(invoiceId: string, paidAmount: number | null) {
  const { userId } = await assertStaffInvoiceAccess(invoiceId);
  await prisma.staffInvoice.updateMany({ where: { id: invoiceId, status: "APPROVED" }, data: paidData(paidAmount, userId) });
  revalidatePath("/company/payroll");
}

// 残りをまとめて振込済みにする（もう済みのものは変えない）
export async function markPayrollPaidAction(
  slips: { salarySlipId: string; paidAmount: number }[],
  invoices: { invoiceId: string; paidAmount: number }[],
) {
  if (!Array.isArray(slips) || !Array.isArray(invoices) || slips.length + invoices.length > 2000) throw new Error("invalid");
  const { userId } = await requireCompanyAdminOrEditor();
  for (const s of slips) await assertAccess(String(s.salarySlipId), { allowLocked: true });
  for (const i of invoices) await assertStaffInvoiceAccess(String(i.invoiceId));
  await prisma.$transaction([
    ...slips.map((s) =>
      prisma.salarySlip.updateMany({ where: { id: String(s.salarySlipId), status: "ISSUED", paidAt: null }, data: paidData(s.paidAmount, userId) }),
    ),
    ...invoices.map((i) =>
      prisma.staffInvoice.updateMany({ where: { id: String(i.invoiceId), status: "APPROVED", paidAt: null }, data: paidData(i.paidAmount, userId) }),
    ),
  ]);
  revalidatePath("/company/payroll");
}
