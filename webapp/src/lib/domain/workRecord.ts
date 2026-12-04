import "server-only";
import { prisma } from "@/lib/prisma";
import { reportDisplay } from "@/lib/workReportDisplay";
import type { CalendarPdfShift } from "@/lib/pdf/calendar";
import { resolveRateVersion } from "@/lib/domain/contracts";

type WorkRecordShift = {
  companyId: string;
  companyRelationshipId: string | null;
  date: Date;
  startTime: string | null;
  endTime: string | null;
  isAllDay: boolean;
  isUndecided: boolean;
  status: string;
  taskName: string | null;
  staff: { name: string };
  cancellation: { feeAmount: number | null; feeReviewPending?: boolean } | null;
  workReport: (NonNullable<Parameters<typeof reportDisplay>[0]> & { outcome: string; approvalStatus: string; computedMinutes?: number | null }) | null;
  companyRelationship: { proxyName: string | null; clientCompany: { name: string } | null } | null;
};

export const workRecordShiftInclude = {
  staff: true,
  workReport: true,
  cancellation: true,
  companyRelationship: { include: { clientCompany: true } },
} as const;

function isCancelled(s: WorkRecordShift) {
  return Boolean(s.cancellation) || s.status === "CANCELLED" || s.status === "ON_HOLD";
}

// 実績表の1行（キャンセル料のかかった取消は「キャンセル」、出勤は報告の時間。日給で請求する勤務は時刻も実働も出さない）
export function workRecordRow(s: WorkRecordShift, opts: { daily?: boolean } = {}): CalendarPdfShift {
  const base: CalendarPdfShift = {
    date: s.date.toISOString().slice(0, 10),
    staffName: s.staff.name,
    startTime: s.startTime,
    endTime: s.endTime,
    isAllDay: s.isAllDay,
    isUndecided: s.isUndecided,
    clientName: s.companyRelationship?.clientCompany?.name ?? s.companyRelationship?.proxyName ?? null,
    taskName: s.taskName,
  };
  if (isCancelled(s)) return { ...base, taskName: null, cancelled: true, timeOverride: "キャンセル" };
  const shown = reportDisplay(s.workReport);
  const taskName = shown.reportedTaskName ?? s.taskName;
  if (opts.daily) return { ...base, taskName, outcome: shown.outcome, daily: true, timeOverride: "出勤", workedMinutes: 0 };
  return {
    ...base,
    taskName,
    outcome: shown.outcome,
    reportedTimeLabel: shown.reportedTimeLabel,
    workedMinutes: s.workReport?.outcome === "WORKED" ? (s.workReport.computedMinutes ?? 0) : 0,
  };
}

// 依頼主への請求が日給（時給以外）の勤務か。依頼主の単価（勤務先×業務内容）をその日の版で見る
async function dailyBilledShiftIndexes(shifts: WorkRecordShift[]) {
  const pairs = new Map<string, { companyId: string; companyRelationshipId: string }>();
  for (const s of shifts) {
    if (s.companyRelationshipId) pairs.set(`${s.companyId}:${s.companyRelationshipId}`, { companyId: s.companyId, companyRelationshipId: s.companyRelationshipId });
  }
  if (pairs.size === 0) return new Set<number>();
  const rates = await prisma.companyPlacementRate.findMany({
    where: { OR: Array.from(pairs.values()) },
    include: { versions: true },
  });
  const byKey = new Map(rates.map((r) => [`${r.companyId}:${r.companyRelationshipId}:${r.taskName}`, r.versions]));
  const daily = new Set<number>();
  shifts.forEach((s, i) => {
    if (!s.companyRelationshipId || isCancelled(s)) return;
    const taskName = reportDisplay(s.workReport).reportedTaskName ?? s.taskName;
    const versions = taskName ? byKey.get(`${s.companyId}:${s.companyRelationshipId}:${taskName}`) : undefined;
    const rate = versions ? resolveRateVersion(versions, s.date) : null;
    if (rate && rate.wageType !== "HOURLY") daily.add(i);
  });
  return daily;
}

// 実績表の行（日給で請求する勤務を見分けてから作る）
export async function workRecordRows(shifts: WorkRecordShift[]) {
  const daily = await dailyBilledShiftIndexes(shifts);
  return shifts.map((s, i) => workRecordRow(s, { daily: daily.has(i) }));
}

// 請求の対象になる実績（承認済みの出勤と、キャンセル料を請求書に入れた取消）だけを残す。
// キャンセルは請求書にキャンセル料の行が実際にあるものだけ（「請求書に入れる」前・請求書で✕で外したもの・
// 古いデータで額だけ入っているものは載せない）。invoicedShiftIds は請求書の行があるシフトのID
export function isBillableWorkRecord(s: WorkRecordShift & { id: string }, invoicedShiftIds: Set<string>) {
  if (isCancelled(s)) return invoicedShiftIds.has(s.id) && (s.cancellation?.feeAmount ?? 0) > 0 && !s.cancellation?.feeReviewPending;
  return s.workReport?.outcome === "WORKED" && s.workReport.approvalStatus === "APPROVED";
}

// 取消のシフトのうち、請求書にキャンセル料の行が入っているもの
export async function invoicedCancellationShiftIds(shifts: (WorkRecordShift & { id: string })[]) {
  const ids = shifts.filter(isCancelled).map((s) => s.id);
  if (ids.length === 0) return new Set<string>();
  const lines = await prisma.invoiceLine.findMany({ where: { shiftId: { in: ids } }, select: { shiftId: true } });
  return new Set(lines.map((l) => l.shiftId).filter((id): id is string => Boolean(id)));
}

// 請求書に載ったシフトの実績表（請求書の明細と中身が必ず合うよう、明細のシフトだけを出す）
export async function workRecordRowsForShiftIds(shiftIds: string[]) {
  if (shiftIds.length === 0) return [];
  const shifts = await prisma.shift.findMany({
    where: { id: { in: shiftIds } },
    include: workRecordShiftInclude,
    orderBy: [{ date: "asc" }, { startTime: "asc" }],
  });
  return workRecordRows(shifts);
}
