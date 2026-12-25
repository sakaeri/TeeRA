"use server";

import { firstDateWithoutPaidLeave } from "@/lib/paidLeaveLots";
import { paidLeaveAvailableForRequest } from "@/lib/domain/paidLeaveRequests";
import { allowedDesires } from "@/lib/requestDesire";
import { notifyCompanyOfConfirmedOffCancelled } from "@/lib/domain/emailNotifications";

import { revalidatePath } from "next/cache";
import { setShiftAllowances, type ShiftAllowanceInput } from "@/lib/domain/allowances";
import type { NoteAttachmentInput } from "@/lib/noteAttachments";
import { requireCompanyStaffRole } from "@/lib/auth/session";
import { submitShiftRequest } from "@/lib/domain/shifts";
import { applyToRecruitment } from "@/lib/domain/recruitment";
import {
  clockIn,
  normalizeClockVia,
  clockOut,
  submitWorkReport,
  saveWorkReportDraft,
  clockOutAndSubmit,
  submitUnscheduledWorkReport,
  confirmCorrectedWorkReport,
  disputeCorrectedWorkReport,
  moveShiftForStaffReport,
  punchByQr,
  startUnscheduledWork,
  undoQrPunch,
  type QrPunchResult,
} from "@/lib/domain/workReports";
import {
  notifyClientOfStaffTransfer,
  notifyCompanyOfWorkReportSubmission,
  notifyCompanyOfRecruitmentEntry,
  notifyCompanyOfStaffInvoiceSubmitted,
  notifyCompanyOfStaffInvoiceAnswered,
} from "@/lib/domain/emailNotifications";
import { markStaffNoticeRead, markAllStaffNoticesRead } from "@/lib/domain/notices";
import { updateMembershipIdDocument, updateMembershipBankInfo, updateStaffAddressPhone } from "@/lib/domain/roster";
import { addStaffRelationshipNote } from "@/lib/domain/relationships";
import { prisma } from "@/lib/prisma";
import { attachPrivateFile } from "@/lib/domain/privateFiles";
import { consentToElectronicPayslip } from "@/lib/domain/staffPayslips";
import { saveStaffInvoice, withdrawStaffInvoice, issueStaffInvoiceByStaff, askStaffInvoiceFix, StaffInvoiceError, type StaffInvoiceInput } from "@/lib/domain/staffInvoices";

async function assertOwnShift(shiftId: string, staffUserId: string) {
  const shift = await prisma.shift.findUniqueOrThrow({ where: { id: shiftId } });
  if (shift.staffUserId !== staffUserId) throw new Error("forbidden");
}

// 自分自身のCompanyMembership.id — クライアントから渡させず、必ずサーバー側で
// セッションのuserIdと、渡されたcompanyIdの組み合わせから引き直す（他人の
// membershipIdや他社への書き込みを防ぐ）。所属先設定が複数社対応になった
// ため、対象は「今アクティブな会社」ではなく明示的なcompanyIdで受け取る。
async function myMembershipId(userId: string, companyId: string) {
  const membership = await prisma.companyMembership.findUniqueOrThrow({
    where: { userId_companyId: { userId, companyId } },
  });
  return membership.id;
}

export async function updateMyIdDocumentAction(companyId: string, side: "front" | "back", url: string) {
  const { userId } = await requireCompanyStaffRole();
  const membershipId = await myMembershipId(userId, companyId);
  await attachPrivateFile({ url, userId, companyId, subjectUserId: userId });
  await updateMembershipIdDocument({ membershipId, side, url });
  revalidatePath(`/staff/contracts/${companyId}`);
}

export async function updateMyBankInfoAction(
  companyId: string,
  input: {
    bankName: string;
    branchName: string;
    accountType: string;
    accountNumber: string;
    accountHolderName: string;
  },
) {
  const { userId } = await requireCompanyStaffRole();
  const membershipId = await myMembershipId(userId, companyId);
  await updateMembershipBankInfo({ membershipId, ...input });
  revalidatePath(`/staff/contracts/${companyId}`);
}

// 本人が自分の住所・電話番号を編集する（社内メモ欄の特別枠）。変更前の値は
// 普通のメモとして会社側から見える履歴に積まれる。
export async function updateMyAddressPhoneAction(
  companyId: string,
  input: { address: string; phoneNumber: string },
) {
  const { userId } = await requireCompanyStaffRole();
  const membershipId = await myMembershipId(userId, companyId);
  await updateStaffAddressPhone({
    userId,
    membershipId,
    authorUserId: userId,
    address: input.address,
    phoneNumber: input.phoneNumber,
  });
  revalidatePath(`/staff/contracts/${companyId}`);
}

// 勤務先の共有メモにスタッフ本人が投稿する。domain層のaddStaffRelationshipNote
// が、その勤務先に有効な配属を持つ本人かどうかを再確認する。
export async function addStaffRelationshipNoteAction(
  companyId: string,
  companyRelationshipId: string,
  content: string,
  attachments: NoteAttachmentInput[] = [],
) {
  const { userId } = await requireCompanyStaffRole();
  await addStaffRelationshipNote({ companyRelationshipId, staffUserId: userId, content, attachments });
  revalidatePath(`/staff/contracts/${companyId}`);
}

// 本人に理由を見せる打刻・業務報告のエラー（開きっぱなしの古い画面から押した時など）
const REPORT_ERROR_LABEL: Record<string, string> = {
  shift_not_active: "このシフトは取り消されています。画面を開き直してください。",
  future_date: "これからの勤務です。当日になったら押してください。",
  past_shift: "前の日のシフトです。画面を開き直して、時刻を入れて報告してください。",
  already_submitted: "この業務報告は提出済みです。画面を開き直してください。",
  already_approved: "この業務報告は承認済みです。直したい時は会社に連絡してください。",
  clock_in_out_required: "出勤・退勤の時刻を入れてください。",
  invalid_time_range: "出勤と退勤が同じ時刻です。時刻を見直してください。",
  invalid_break: "休憩が勤務時間より長くなっています。",
};
type ReportActionResult = { status: "ok" } | { status: "error"; reason: string };
function reportErrorResult(error: unknown): ReportActionResult {
  const reason = error instanceof Error ? REPORT_ERROR_LABEL[error.message] : undefined;
  if (!reason) throw error;
  return { status: "error", reason };
}

// via：打刻用QRから開いた画面で押した時は "QR"（会社側の業務報告に「QR」の印を出す）
export async function clockInAction(shiftId: string, via?: "APP" | "QR"): Promise<ReportActionResult> {
  const { userId } = await requireCompanyStaffRole();
  await assertOwnShift(shiftId, userId);
  try {
    await clockIn({ shiftId, staffUserId: userId, via: normalizeClockVia(via) });
  } catch (error) {
    return reportErrorResult(error);
  }
  revalidatePath("/staff/timecard");
  revalidatePath("/staff");
  return { status: "ok" };
}

// 打刻用QRで働ける会社か（スタッフ、または本部メンバーでシフトに入れる人）
async function qrPunchMembership(userId: string, companyId: string) {
  const membership = await prisma.companyMembership.findFirst({ where: { userId, companyId }, select: { role: true, canWorkShifts: true } });
  return Boolean(membership && (membership.role === "STAFF" || membership.canWorkShifts));
}

// QRを読み取ってから、この時間を過ぎて開いた画面（履歴から開き直した等）では打刻しない
const QR_SCAN_VALID_MS = 5 * 60 * 1000;

// 打刻用QRを読み取った時の打刻（画面が開いてから呼ぶ。URLを開いただけでは打刻しない）
export async function qrPunchAction(companyId: string, scannedAt: number): Promise<QrPunchResult | { kind: "expired" } | { kind: "error" }> {
  const { userId } = await requireCompanyStaffRole();
  if (!Number.isFinite(scannedAt) || Math.abs(Date.now() - scannedAt) > QR_SCAN_VALID_MS) return { kind: "expired" };
  if (!(await qrPunchMembership(userId, companyId))) return { kind: "error" };
  const result = await punchByQr({ staffUserId: userId, companyId });
  // 勤務終了は退勤だけ記録し、提出はしない（業務内容・休憩をこの後の画面で確かめて提出する）
  revalidatePath("/staff/timecard");
  revalidatePath("/staff");
  return result;
}

// シフトが無いまま来た時の「シフトなしで勤務開始」（打刻用QRの画面から）
export async function startUnscheduledWorkAction(companyId: string): Promise<{ status: "ok"; shiftId: string; time: string } | { status: "error"; reason: string }> {
  const { userId } = await requireCompanyStaffRole();
  if (!(await qrPunchMembership(userId, companyId))) return { status: "error", reason: "この会社では勤務を始められません" };
  const teamMembership = await prisma.teamMembership.findFirst({ where: { userId, team: { companyId } }, select: { teamId: true } });
  try {
    const r = await startUnscheduledWork({ staffUserId: userId, companyId, teamId: teamMembership?.teamId, via: "QR" });
    revalidatePath("/staff/timecard");
    revalidatePath("/staff");
    return { status: "ok", ...r };
  } catch (error) {
    if (error instanceof Error && error.message === "already_working") {
      return { status: "error", reason: "勤務中のシフトがあります。先にそちらの勤務終了を押してください" };
    }
    throw error;
  }
}

// QRで打刻した直後の「取り消す」
export async function undoQrPunchAction(shiftId: string, kind: "clocked_in" | "clocked_out") {
  const { userId } = await requireCompanyStaffRole();
  try {
    await undoQrPunch({ staffUserId: userId, shiftId, kind });
  } catch (error) {
    if (error instanceof Error && error.message === "cannot_undo") {
      return { status: "error" as const, reason: "取り消せませんでした。時刻は業務報告の画面で直せます" };
    }
    throw error;
  }
  revalidatePath("/staff/timecard");
  revalidatePath("/staff");
  return { status: "ok" as const };
}

export async function clockOutAction(shiftId: string) {
  const { userId } = await requireCompanyStaffRole();
  await assertOwnShift(shiftId, userId);
  await clockOut({ shiftId, staffUserId: userId });
  revalidatePath("/staff/timecard");
  revalidatePath("/staff");
}

// 勤務中に入れた休憩・業務内容・コメント・出勤時刻の修正を保存する（提出はしない）
export async function saveWorkReportDraftAction(input: {
  shiftId: string;
  breakMinutes?: number;
  taskName?: string | null;
  comment?: string | null;
  clockInTime?: string;
}) {
  const { userId } = await requireCompanyStaffRole();
  await assertOwnShift(input.shiftId, userId);
  await saveWorkReportDraft({ ...input, staffUserId: userId });
}

export async function submitWorkReportAction(input: {
  shiftId: string;
  outcome: "WORKED" | "ABSENT" | "CANCELLED_BY_EMPLOYER";
  comment?: string;
  taskName?: string;
  breakMinutes?: number;
  clockInTime?: string;
  clockOutTime?: string;
  // 勤務先を変えた時（null＝社内）。undefinedなら変えない
  companyRelationshipId?: string | null;
  // 手当（帯同手当・チップなど）。undefinedなら変えない
  allowances?: ShiftAllowanceInput[];
}): Promise<ReportActionResult> {
  try {
    await submitOwnWorkReport(input);
    return { status: "ok" };
  } catch (error) {
    return reportErrorResult(error);
  }
}

async function submitOwnWorkReport(input: Parameters<typeof submitWorkReportAction>[0]) {
  const { userId } = await requireCompanyStaffRole();
  await assertOwnShift(input.shiftId, userId);
  // 提出済み（承認待ち）のものを本人が直して出し直したときは、会社への通知を重ねて送らない。
  // 差し戻されたものを直して出した時は、会社が待っているので知らせる
  const before = await prisma.workReport.findUnique({ where: { shiftId: input.shiftId }, select: { submittedAt: true, approvalStatus: true } });
  const resubmitted = Boolean(before?.submittedAt && before.approvalStatus === "REJECTED");
  const alreadySubmitted = Boolean(before?.submittedAt) && !resubmitted;
  // 勤務先を変えた（当日に別の現場へ回った等）：新しい勤務先にシフトを移してから報告する
  let shiftId = input.shiftId;
  let workplaceChangedFrom: string | undefined;
  if (input.outcome === "WORKED" && input.companyRelationshipId !== undefined) {
    const moved = await moveShiftForStaffReport({
      shiftId: input.shiftId,
      staffUserId: userId,
      companyRelationshipId: input.companyRelationshipId,
      taskName: input.taskName,
    });
    if (moved.moved) {
      shiftId = moved.shiftId;
      workplaceChangedFrom = moved.fromName;
      const date = (await prisma.shift.findUniqueOrThrow({ where: { id: shiftId }, select: { date: true } })).date;
      if (moved.previousClientCompanyId) {
        await notifyClientOfStaffTransfer({ clientCompanyId: moved.previousClientCompanyId, staffUserId: userId, date }).catch((err) =>
          console.error("[notify] staff transfer failed", err),
        );
      }
    }
  }
  const report = await submitWorkReport({
    shiftId,
    workplaceChangedFrom,
    staffUserId: userId,
    outcome: input.outcome,
    comment: input.comment,
    taskName: input.taskName,
    breakMinutes: input.breakMinutes,
    clockInTime: input.clockInTime,
    clockOutTime: input.clockOutTime,
  });
  if (input.outcome === "WORKED" && Array.isArray(input.allowances)) {
    await setShiftAllowances({ shiftId, items: input.allowances, actorUserId: userId, byStaff: true });
  }
  // 通知メールの失敗で、提出済みの業務報告自体が失敗したかのように
  // 利用者に見えてしまわないよう、ここだけ独立してcatchする。
  // 勤務先を変えた時は、新しい勤務先（承認する側）に知らせる
  if (!alreadySubmitted || workplaceChangedFrom) {
    await notifyCompanyOfWorkReportSubmission(report.id, resubmitted ? "RESUBMITTED" : "SUBMITTED").catch((err) =>
      console.error("[email] work report submitted notify failed", err),
    );
  }
  revalidatePath("/staff/timecard");
  revalidatePath("/staff");
}

// 「勤務終了」：退勤と同時に業務報告を提出する
export async function clockOutAndSubmitAction(input: {
  shiftId: string;
  breakMinutes?: number;
  taskName?: string | null;
  comment?: string | null;
  clockInTime?: string;
  allowances?: ShiftAllowanceInput[];
  via?: "APP" | "QR";
}): Promise<ReportActionResult> {
  const { userId } = await requireCompanyStaffRole();
  await assertOwnShift(input.shiftId, userId);
  const { allowances, via, ...rest } = input;
  let report: Awaited<ReturnType<typeof clockOutAndSubmit>>;
  try {
    report = await clockOutAndSubmit({ ...rest, staffUserId: userId, via: normalizeClockVia(via) });
  } catch (error) {
    return reportErrorResult(error);
  }
  if (Array.isArray(allowances)) {
    await setShiftAllowances({ shiftId: input.shiftId, items: allowances, actorUserId: userId, byStaff: true });
  }
  await notifyCompanyOfWorkReportSubmission(report.id).catch((err) =>
    console.error("[email] work report submitted notify failed", err),
  );
  revalidatePath("/staff/timecard");
  revalidatePath("/staff");
  return { status: "ok" };
}

export async function confirmCorrectedWorkReportAction(workReportId: string) {
  const { userId } = await requireCompanyStaffRole();
  await confirmCorrectedWorkReport({ workReportId, staffUserId: userId });
  revalidatePath("/staff/timecard");
  revalidatePath("/staff");
}

export async function disputeCorrectedWorkReportAction(workReportId: string) {
  const { userId } = await requireCompanyStaffRole();
  await disputeCorrectedWorkReport({ workReportId, staffUserId: userId });
  await notifyCompanyOfWorkReportSubmission(workReportId, "DISPUTED").catch((err) =>
    console.error("[notify] work report disputed failed", err),
  );
  revalidatePath("/staff/timecard");
  revalidatePath("/staff");
}

// カレンダーが所属する全社分をまとめて表示するようになったのに合わせ、
// シフト希望申請も「今アクティブな会社」に固定せず、どの勤務先宛かを
// 明示的に選べるようにした。他人の会社IDを渡されて成りすませないよう、
// 本当にそのuserIdがそのcompanyIdに所属しているかをサーバー側で必ず検証する。
export async function submitShiftRequestAction(input: {
  companyId: string;
  desire: "WORK" | "OFF";
  dates: string[];
  note?: string;
  // 休み希望を有給休暇で取る
  usePaidLeave?: boolean;
}): Promise<{ ok: true } | { ok: false; message: string }> {
  const { userId } = await requireCompanyStaffRole();
  const membership = await prisma.companyMembership.findUnique({
    where: { userId_companyId: { userId, companyId: input.companyId } },
  });
  if (!membership) throw new Error("forbidden");
  // 会社がこのスタッフに出せないようにしている種類の希望は受け付けない（古い画面のままでも出せないように）
  if (!allowedDesires(membership.allowedRequestDesire).includes(input.desire)) throw new Error("desire_not_allowed");
  // 有給は、雇用の人で付与されて残日数がある時だけ。申請中の分も含めて残日数を超えないように
  const usePaidLeave = input.desire === "OFF" && Boolean(input.usePaidLeave);
  if (usePaidLeave) {
    const { available, lots } = await paidLeaveAvailableForRequest(input.companyId, userId);
    if (available <= 0) return { ok: false, message: "有給休暇は使えません（付与されていないか、残りがありません）。" };
    if (new Set(input.dates).size > available) return { ok: false, message: `有給休暇の残りは${available}日です。日付を減らしてください。` };
    const expired = firstDateWithoutPaidLeave(lots, input.dates);
    if (expired) return { ok: false, message: `${Number(expired.slice(5, 7))}/${Number(expired.slice(8, 10))}は、有給休暇の期限が切れているため使えません。` };
  }

  // チーム宛の通知（シフト希望ダイジェスト）を正しく届けるため、その会社内で
  // 所属しているチームをteamIdとして記録する。複数チームに同時所属している
  // 場合は最初に見つかったチームを使う（稀なケースのため、選択UIまでは
  // 設けていない）。
  const teamMembership = await prisma.teamMembership.findFirst({
    where: { userId, team: { companyId: input.companyId } },
    select: { teamId: true },
  });

  await submitShiftRequest({
    staffUserId: userId,
    companyId: input.companyId,
    teamId: teamMembership?.teamId,
    desire: input.desire,
    dates: input.dates.map((d) => new Date(`${d}T00:00:00.000Z`)),
    note: input.note,
    usePaidLeave,
  });
  revalidatePath("/staff");
  return { ok: true };
}

// スタッフが自分のシフト希望（出勤・休み）を1日分取り消す。会社の回答前のもの（PENDING）だけ。
// 会社が「休みで確定」した休みを取り消したときは、会社へプッシュで知らせる
export async function cancelOwnShiftRequestDateAction(requestId: string, date: string) {
  const { userId } = await requireCompanyStaffRole();
  const request = await prisma.shiftRequest.findUnique({ where: { id: requestId } });
  if (!request || request.staffUserId !== userId || request.status !== "PENDING") throw new Error("forbidden");
  const day = new Date(`${date}T00:00:00.000Z`);
  const remaining = request.dates.filter((d) => d.getTime() !== day.getTime());
  if (remaining.length === request.dates.length) throw new Error("forbidden");
  if (remaining.length === 0) {
    await prisma.shiftRequest.delete({ where: { id: request.id } });
  } else {
    await prisma.shiftRequest.update({ where: { id: request.id }, data: { dates: remaining } });
  }
  if (request.desire === "OFF" && request.acknowledgedAt) {
    await notifyCompanyOfConfirmedOffCancelled({
      companyId: request.companyId,
      teamId: request.teamId,
      staffUserId: userId,
      date: day,
    }).catch(() => {});
  }
  revalidatePath("/staff");
}

// シフト外の勤務の業務報告（緊急で出勤した日など）。所属会社は本人のものか
// をサーバー側で必ず検証し、チームはシフト希望と同じく所属チームを記録する。
const UNSCHEDULED_REPORT_ERROR_LABEL: Record<string, string> = {
  forbidden: "この勤務先では報告できません",
  future_date: "未来の日付では報告できません",
  invalid_time_range: "出勤・退勤の時刻を確認してください",
  shift_exists: "この時間帯には既にシフトがあります。そのシフトのカードから業務報告を提出してください",
  clock_in_out_required: "出勤・退勤の時刻を入力してください",
};

export async function submitUnscheduledWorkReportAction(input: {
  companyId: string;
  companyRelationshipId?: string;
  date: string;
  clockInTime: string;
  clockOutTime: string;
  breakMinutes: number;
  taskName?: string;
  comment?: string;
  allowances?: ShiftAllowanceInput[];
}) {
  const { userId } = await requireCompanyStaffRole();
  const membership = await prisma.companyMembership.findUnique({
    where: { userId_companyId: { userId, companyId: input.companyId } },
  });
  if (!membership) return { status: "error" as const, reason: UNSCHEDULED_REPORT_ERROR_LABEL.forbidden };

  const teamMembership = await prisma.teamMembership.findFirst({
    where: { userId, team: { companyId: input.companyId } },
    select: { teamId: true },
  });

  try {
    const report = await submitUnscheduledWorkReport({
      staffUserId: userId,
      companyId: input.companyId,
      teamId: teamMembership?.teamId,
      companyRelationshipId: input.companyRelationshipId || undefined,
      date: input.date,
      clockInTime: input.clockInTime,
      clockOutTime: input.clockOutTime,
      breakMinutes: input.breakMinutes,
      taskName: input.taskName || undefined,
      comment: input.comment || undefined,
    });
    if (Array.isArray(input.allowances) && input.allowances.length > 0) {
      await setShiftAllowances({ shiftId: report.shiftId, items: input.allowances, actorUserId: userId, byStaff: true });
    }
    await notifyCompanyOfWorkReportSubmission(report.id).catch((err) =>
      console.error("[email] unscheduled work report notify failed", err),
    );
  } catch (error) {
    if (error instanceof Error) {
      return { status: "error" as const, reason: UNSCHEDULED_REPORT_ERROR_LABEL[error.message] ?? "提出できませんでした" };
    }
    throw error;
  }
  revalidatePath("/staff/timecard");
  revalidatePath("/staff");
  return { status: "ok" as const };
}

export async function applyToRecruitmentAction(recruitmentId: string) {
  const { userId } = await requireCompanyStaffRole();

  try {
    await applyToRecruitment({ recruitmentId, staffUserId: userId });
  } catch (error) {
    // 連続タップ等でほぼ同時に2回応募すると、DBのユニーク制約違反になる
    // （会社側assignStaffToRecruitmentActionと同じ考え方）。
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      return { error: "既に応募済みです" };
    }
    if (error instanceof Error) {
      return { error: error.message };
    }
    throw error;
  }
  // 募集を出した会社へプッシュ通知（送れなくても応募自体は成立させる）
  await notifyCompanyOfRecruitmentEntry({ recruitmentId, staffUserId: userId }).catch((err) =>
    console.error("[notify] recruitment entry push failed", err),
  );
  revalidatePath("/staff/recruitments");
  revalidatePath("/staff");
  return { error: null };
}

export async function markStaffNoticeReadAction(noticeId: string) {
  const { userId } = await requireCompanyStaffRole();
  await markStaffNoticeRead(noticeId, userId);
  revalidatePath("/staff", "layout");
}

export async function markAllStaffNoticesReadAction(companyId: string | null) {
  const { userId } = await requireCompanyStaffRole();
  await markAllStaffNoticesRead(userId, companyId || null);
  revalidatePath("/staff", "layout");
}

// 給料明細を電子で受け取ることに同意する（会社ごと）
export async function consentToElectronicPayslipAction(companyId: string) {
  const { userId } = await requireCompanyStaffRole();
  await consentToElectronicPayslip(userId, companyId);
  revalidatePath("/staff/payslips");
}

// 業務委託の請求書：取り下げ（承認前だけ）
export async function withdrawStaffInvoiceAction(invoiceId: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const { userId } = await requireCompanyStaffRole();
  try {
    await withdrawStaffInvoice({ staffUserId: userId, invoiceId });
  } catch (e) {
    if (e instanceof StaffInvoiceError) return { ok: false, message: e.message };
    throw e;
  }
  revalidatePath("/staff/invoices");
  revalidatePath("/company/payroll");
  return { ok: true };
}

// 業務委託の請求書：下書きの保存・提出
export async function saveStaffInvoiceAction(params: {
  companyId: string;
  targetMonth: string;
  sequence?: number;
  periodEnd?: string | null;
  input: StaffInvoiceInput;
  submit: boolean;
}): Promise<{ ok: true } | { ok: false; message: string }> {
  const { userId } = await requireCompanyStaffRole();
  try {
    const { invoice, wasResubmission } = await saveStaffInvoice({ staffUserId: userId, ...params });
    if (params.submit) await notifyCompanyOfStaffInvoiceSubmitted(invoice.id, wasResubmission).catch(() => {});
  } catch (e) {
    if (e instanceof StaffInvoiceError) return { ok: false, message: e.message };
    throw e;
  }
  revalidatePath("/staff/invoices");
  return { ok: true };
}

// 会社が作った請求書を確かめて発行する
export async function issueStaffInvoiceAction(params: {
  invoiceId: string;
  issuerName: string;
  issuerAddress: string;
  registrationNumber: string;
}): Promise<{ ok: true } | { ok: false; message: string }> {
  const { userId } = await requireCompanyStaffRole();
  try {
    await issueStaffInvoiceByStaff({ staffUserId: userId, ...params });
  } catch (e) {
    if (e instanceof StaffInvoiceError) return { ok: false, message: e.message };
    throw e;
  }
  await notifyCompanyOfStaffInvoiceAnswered(params.invoiceId, "issued").catch(() => {});
  revalidatePath("/staff/invoices");
  revalidatePath("/company/payroll");
  return { ok: true };
}

// 会社が作った請求書を「直してほしい」と返す
export async function askStaffInvoiceFixAction(invoiceId: string, reason: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const { userId } = await requireCompanyStaffRole();
  try {
    await askStaffInvoiceFix({ staffUserId: userId, invoiceId, reason });
  } catch (e) {
    if (e instanceof StaffInvoiceError) return { ok: false, message: e.message };
    throw e;
  }
  await notifyCompanyOfStaffInvoiceAnswered(invoiceId, "fix").catch(() => {});
  revalidatePath("/staff/invoices");
  revalidatePath("/company/payroll");
  return { ok: true };
}
