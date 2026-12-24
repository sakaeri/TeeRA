// 業務報告を承認する人に見せる「シフトの予定時刻」と「長すぎる勤務」の注意。
// 退勤の押し忘れなどを、承認する前に気づけるようにする（承認は止めない）。
const OVER_PLAN_MINUTES = 60;
const LONG_WORK_MINUTES = 12 * 60;

export type ReportTimeCheck = { plannedLabel: string | null; warning: string | null };

function toMinutes(hhmm: string) {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

function durationLabel(minutes: number) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h ? `${h}時間` : ""}${m ? `${m}分` : ""}`;
}

export function reportTimeCheck(
  report: { outcome: string; clockIn: Date | null; clockOut: Date | null; computedMinutes: number },
  shift: { startTime: string | null; endTime: string | null; createdVia: string | null },
): ReportTimeCheck {
  if (report.outcome !== "WORKED") return { plannedLabel: null, warning: null };
  // シフト外の報告は、シフトの時刻を実際の出退勤に合わせてあるので予定とは呼べない
  const hasPlan = shift.createdVia !== "STAFF_REPORT" && Boolean(shift.startTime);
  const plannedLabel = hasPlan ? `${shift.startTime}〜${shift.endTime ?? ""}` : null;

  if (hasPlan && shift.startTime && shift.endTime && report.clockIn && report.clockOut) {
    let planned = toMinutes(shift.endTime) - toMinutes(shift.startTime);
    if (planned <= 0) planned += 24 * 60; // 日をまたぐシフト
    const over = Math.round((report.clockOut.getTime() - report.clockIn.getTime()) / 60000) - planned;
    if (over >= OVER_PLAN_MINUTES) {
      return { plannedLabel, warning: `予定より${durationLabel(over)}長い勤務です。退勤の押し忘れなどがないか確かめてください。` };
    }
  }
  if (report.computedMinutes >= LONG_WORK_MINUTES) {
    return { plannedLabel, warning: `実働が${durationLabel(report.computedMinutes)}あります。時刻が合っているか確かめてください。` };
  }
  return { plannedLabel, warning: null };
}
