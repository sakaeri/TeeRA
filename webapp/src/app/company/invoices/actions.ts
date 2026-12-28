"use server";

import { isQuantityUnit } from "@/lib/quantityUnit";
import { revalidatePath } from "next/cache";
import { isTeeShortage, type TeeSpendResult } from "@/lib/teeShortage";
import { requireCompanyAdminOrEditor } from "@/lib/auth/session";
import { canManageAny } from "@/lib/auth/permissions";
import { prisma } from "@/lib/prisma";
import { getClientTeamIds } from "@/lib/domain/teams";
import { paidData } from "@/lib/domain/paidCheck";
import {
  addCustomLine,
  updateLine,
  deleteLine,
  setDueDate,
  setInvoiceIssueDate,
  setNote,
  setPdfLayout,
  setBankInfo,
  addBankAccount,
  deleteBankAccount,
  selectInvoiceBankAccount,
  type BankAccountInput,
  setInvoiceRegistrationNumber,
  issueInvoice,
  reopenInvoiceForEdit,
  deleteDraftInvoice,
  cancelInvoiceRevision,
  dropLinesBilledElsewhere,
  includeEarlierShifts,
  markEarlierShiftsBilled,
  unmarkShiftBilled,
  restoreExcludedShift,
  skipInvoiceCancellation,
  setInvoiceLineOrder,
} from "@/lib/domain/invoicing";

async function assertAccess(invoiceId: string) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  const invoice = await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
  const clientTeamIds = await getClientTeamIds(invoice.companyRelationshipId);
  if (invoice.issuingCompanyId !== membership.companyId || !canManageAny(membership, clientTeamIds)) {
    throw new Error("forbidden");
  }
  return { userId, membership, invoice };
}

// 発行済みの明細は、開いたままの古い画面からは直せない（「内容を修正する」で下書きに戻してから直す）
async function assertDraft(id: string) {
  const access = await assertAccess(id);
  if (access.invoice.status !== "DRAFT") throw new Error("not_draft");
  return access;
}

export async function addCustomLineAction(
  invoiceId: string,
  input: { staffName: string; description: string; hours: number; unit?: string | null; rate: number; taxRatePercent: number },
) {
  await assertDraft(invoiceId);
  await addCustomLine({ invoiceId, ...input, unit: isQuantityUnit(input.unit) ? input.unit : null });
  revalidatePath("/company/invoices");
}

export async function updateLineAction(
  lineId: string,
  changes: { hours?: number; rate?: number; taxRatePercent?: number },
) {
  const line = await prisma.invoiceLine.findUniqueOrThrow({ where: { id: lineId } });
  await assertDraft(line.invoiceId);
  await updateLine(lineId, changes);
  revalidatePath("/company/invoices");
}

export async function deleteLineAction(lineId: string) {
  const line = await prisma.invoiceLine.findUniqueOrThrow({ where: { id: lineId } });
  await assertDraft(line.invoiceId);
  await deleteLine(lineId);
  revalidatePath("/company/invoices");
}

export async function setInvoiceIssueDateAction(invoiceId: string, issueDate: string) {
  await assertAccess(invoiceId);
  await setInvoiceIssueDate(invoiceId, issueDate);
  revalidatePath("/company/invoices");
}

export async function setDueDateAction(invoiceId: string, dueDate: string) {
  await assertAccess(invoiceId);
  await setDueDate(invoiceId, new Date(`${dueDate}T00:00:00.000Z`));
  revalidatePath("/company/invoices");
}

export async function setNoteAction(invoiceId: string, note: string) {
  await assertAccess(invoiceId);
  await setNote(invoiceId, note);
  revalidatePath("/company/invoices");
}

export async function setPdfLayoutAction(invoiceId: string, layout: { groupLinesByTask?: boolean; attachWorkRecord?: boolean }) {
  await assertAccess(invoiceId);
  await setPdfLayout(invoiceId, {
    groupLinesByTask: typeof layout.groupLinesByTask === "boolean" ? layout.groupLinesByTask : undefined,
    attachWorkRecord: typeof layout.attachWorkRecord === "boolean" ? layout.attachWorkRecord : undefined,
  });
  revalidatePath("/company/invoices");
}

export async function setBankInfoAction(
  invoiceId: string,
  bankInfo: { bankName: string; branchName: string; accountType: string; accountNumber: string; accountHolderName: string },
) {
  await assertAccess(invoiceId);
  await setBankInfo(invoiceId, bankInfo);
  revalidatePath("/company/invoices");
}

function toInput(a: { bankName: string; branchName: string | null; accountType: string | null; accountNumber: string; accountHolderName: string }): BankAccountInput {
  return { ...a, branchName: a.branchName ?? "", accountType: a.accountType ?? "" };
}

// 請求書の振込先を選ぶ（accountId=nullなら「振込先を載せない」）
export async function selectInvoiceBankAccountAction(invoiceId: string, accountId: string | null) {
  const { membership, invoice } = await assertAccess(invoiceId);
  if (invoice.status !== "DRAFT") throw new Error("not_editable");
  const account = accountId
    ? await prisma.companyBankAccount.findFirstOrThrow({ where: { id: accountId, companyId: membership.companyId } })
    : null;
  await selectInvoiceBankAccount(invoiceId, account ? toInput(account) : null);
  revalidatePath("/company/invoices");
}

// 振込先を登録して、そのままこの請求書の振込先にする
export async function addBankAccountAction(invoiceId: string, input: BankAccountInput) {
  const { membership, invoice } = await assertAccess(invoiceId);
  if (invoice.status !== "DRAFT") throw new Error("not_editable");
  const account = await addBankAccount(membership.companyId, {
    bankName: String(input.bankName ?? ""),
    branchName: String(input.branchName ?? ""),
    accountType: String(input.accountType ?? ""),
    accountNumber: String(input.accountNumber ?? ""),
    accountHolderName: String(input.accountHolderName ?? ""),
  });
  await selectInvoiceBankAccount(invoiceId, toInput(account));
  revalidatePath("/company/invoices");
}

export async function deleteBankAccountAction(invoiceId: string, accountId: string) {
  const { membership } = await assertAccess(invoiceId);
  await deleteBankAccount(membership.companyId, accountId);
  revalidatePath("/company/invoices");
}

export async function setInvoiceRegistrationNumberAction(invoiceId: string, number: string) {
  const { membership } = await assertAccess(invoiceId);
  await setInvoiceRegistrationNumber(membership.companyId, invoiceId, number);
  revalidatePath("/company/invoices");
  revalidatePath("/company/settings");
}

export async function issueInvoiceAction(invoiceId: string): Promise<TeeSpendResult | { ok: false; reason: "billed_elsewhere" }> {
  const { userId } = await assertAccess(invoiceId);
  try {
    await issueInvoice({ invoiceId, issuedByUserId: userId });
  } catch (e) {
    if (isTeeShortage(e)) return { ok: false, reason: "insufficient_tee" };
    // 載せていた勤務が、ほかの請求書で発行済みになっていた：外して、確かめてからもう一度発行してもらう
    if (e instanceof Error && e.message === "billed_elsewhere") {
      await dropLinesBilledElsewhere(invoiceId);
      revalidatePath("/company/invoices");
      return { ok: false, reason: "billed_elsewhere" };
    }
    // もう発行されている（2回押した時など）
    if (e instanceof Error && e.message === "already_issued") {
      revalidatePath("/company/invoices");
      return { ok: true };
    }
    throw e;
  }
  revalidatePath("/company/invoices");
  return { ok: true };
}

export async function reopenInvoiceForEditAction(invoiceId: string) {
  await assertAccess(invoiceId);
  await reopenInvoiceForEdit(invoiceId);
  revalidatePath("/company/invoices");
}

// 請求書の下書き（発行後に修正中のものを含む）を消す
export async function deleteDraftInvoiceAction(invoiceId: string) {
  await assertAccess(invoiceId);
  await deleteDraftInvoice(invoiceId);
  revalidatePath("/company/invoices");
}

// 修正中の請求書を、最後に発行した内容に戻す
export async function cancelInvoiceRevisionAction(invoiceId: string) {
  await assertAccess(invoiceId);
  try {
    await cancelInvoiceRevision(invoiceId);
  } catch (e) {
    // 前に発行した時の勤務が、ほかの月の請求書で発行済み（戻すと二重請求になる）
    if (e instanceof Error && e.message === "billed_elsewhere") return { ok: false as const };
    throw e;
  }
  revalidatePath("/company/invoices");
  return { ok: true as const };
}

// 前の月以前に請求していなかったシフトを、この請求書に入れる
export async function includeEarlierShiftsAction(invoiceId: string, shiftIds: string[]) {
  await assertAccess(invoiceId);
  const count = await includeEarlierShifts(invoiceId, shiftIds);
  revalidatePath("/company/invoices");
  return count;
}

// 前の月以前に請求していなかったシフトを「請求済み」にする（この請求書には入れない）
export async function markEarlierShiftsBilledAction(invoiceId: string, shiftIds: string[]) {
  const { invoice } = await assertAccess(invoiceId);
  if (invoice.status !== "DRAFT") throw new Error("not_draft");
  const count = await markEarlierShiftsBilled(invoiceId, shiftIds);
  revalidatePath("/company/invoices");
  return count;
}

// 「請求済み」にしたシフトを未請求に戻す
export async function unmarkShiftBilledAction(invoiceId: string, shiftId: string) {
  await assertAccess(invoiceId);
  await unmarkShiftBilled(invoiceId, shiftId);
  revalidatePath("/company/invoices");
}

// 請求書の宛名を直す（依頼主ごとに保存し、翌月以降の請求書にも使う）。空にすると依頼主名に戻る
export async function setInvoiceRecipientNameAction(invoiceId: string, name: string) {
  const { invoice } = await assertAccess(invoiceId);
  const trimmed = name.trim().slice(0, 100);
  await prisma.companyRelationship.update({
    where: { id: invoice.companyRelationshipId },
    data: { invoiceRecipientName: trimmed || null },
  });
  revalidatePath("/company/invoices");
}

// 請求書の発行履歴から、過去の発行分を消す（画面に出さないだけ。最新の発行分は消せない）
export async function hideInvoiceIssueAction(invoiceId: string, issueId: string) {
  await assertAccess(invoiceId);
  const latest = await prisma.invoiceIssue.findFirst({ where: { invoiceId }, orderBy: { issuedAt: "desc" }, select: { id: true } });
  if (!latest || latest.id === issueId) throw new Error("cannot_hide_latest");
  await prisma.invoiceIssue.updateMany({ where: { id: issueId, invoiceId }, data: { hiddenAt: new Date() } });
  revalidatePath("/company/invoices");
}

// 「明細から外した」勤務を明細に戻す
export async function restoreExcludedShiftAction(invoiceId: string, shiftId: string) {
  const { invoice } = await assertAccess(invoiceId);
  if (invoice.status !== "DRAFT") throw new Error("not_draft");
  await restoreExcludedShift(invoiceId, shiftId);
  revalidatePath("/company/invoices");
}

// 「この月のキャンセル」の✕：このキャンセルは請求しない（「請求から外れた勤務」に移る）
export async function skipInvoiceCancellationAction(invoiceId: string, shiftId: string) {
  const { invoice } = await assertAccess(invoiceId);
  if (invoice.status !== "DRAFT") throw new Error("not_draft");
  const shift = await prisma.shift.findFirst({
    where: { id: shiftId, companyId: invoice.issuingCompanyId, companyRelationshipId: invoice.companyRelationshipId },
    select: { id: true },
  });
  if (!shift) throw new Error("not_found");
  await skipInvoiceCancellation(invoiceId, shiftId);
  revalidatePath("/company/invoices");
}

// 明細の▲▼で変えた並び順を保存する（下書きの時だけ）
export async function setInvoiceLineOrderAction(invoiceId: string, lineOrder: string[]) {
  await assertAccess(invoiceId);
  if (!Array.isArray(lineOrder)) throw new Error("invalid");
  await setInvoiceLineOrder(invoiceId, lineOrder);
}

// 発行履歴の「入金済み」の記録（paidAmount は画面に出ていた金額。null で取り消し）
export async function setInvoicePaidAction(invoiceId: string, paidAmount: number | null) {
  const { userId } = await assertAccess(invoiceId);
  await prisma.invoice.updateMany({ where: { id: invoiceId, status: "ISSUED" }, data: paidData(paidAmount, userId) });
  revalidatePath("/company/invoices");
}
