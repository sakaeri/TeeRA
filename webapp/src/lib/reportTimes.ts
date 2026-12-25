// 業務報告の出勤・退勤を「HH:MM」で入れた時に、何日の時刻かを決める（サーバーと画面の計算で共用）。
// 出勤と退勤を別々の暦日のまま時刻だけ置き換えると、日をまたぐ勤務で1日多い（または0時間の）勤務に
// なってしまうため、退勤はいつも「出勤のあと、最初にその時刻になる時」とする。
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function jstDay(d: Date): string {
  return new Date(d.getTime() + JST_OFFSET_MS).toISOString().slice(0, 10);
}

function jstTime(d: Date): string {
  return new Date(d.getTime() + JST_OFFSET_MS).toISOString().slice(11, 16);
}

function at(day: string, hhmm: string): Date {
  return new Date(`${day}T${hhmm}:00.000+09:00`);
}

// 出勤：シフトの日の時刻。打刻が別の日（22時のシフトに0時過ぎに出勤など）なら、打刻に近い方の日
export function resolveClockIn(shiftDate: string, hhmm: string, punched?: Date | null): Date {
  const onShiftDay = at(shiftDate, hhmm);
  if (!punched || jstDay(punched) === shiftDate) return onShiftDay;
  const onPunchedDay = at(jstDay(punched), hhmm);
  const distance = (d: Date) => Math.abs(d.getTime() - punched.getTime());
  return distance(onPunchedDay) < distance(onShiftDay) ? onPunchedDay : onShiftDay;
}

// 退勤：出勤のあと、最初にその時刻になる時（出勤と同じ時刻なら、同じ時＝0分を返す）。
// 打刻のままで時刻を変えていなければ、打刻した日を使う
export function resolveClockOut(clockIn: Date, hhmm: string, punched?: Date | null): Date {
  if (punched && jstTime(punched) === hhmm && punched.getTime() > clockIn.getTime()) return at(jstDay(punched), hhmm);
  const sameDay = at(jstDay(clockIn), hhmm);
  return hhmm < jstTime(clockIn) ? new Date(sameDay.getTime() + DAY_MS) : sameDay;
}

const LONG_WORK_MINUTES = 14 * 60;
const OVER_PLAN_MINUTES = 60;

// 長すぎる勤務（退勤の午前・午後の入れ間違いなど）を出す前に、本人に見せる確認の文。
// 予定からして長い勤務（当直など）で、ほぼ予定どおりなら聞かない
export function longWorkQuestion(clockIn: Date, clockOut: Date, planned?: { start: string | null; end: string | null }): string | null {
  const minutes = Math.round((clockOut.getTime() - clockIn.getTime()) / 60000);
  if (minutes < LONG_WORK_MINUTES) return null;
  if (planned?.start && planned.end) {
    const start = at(jstDay(clockIn), planned.start);
    const plannedMinutes = (resolveClockOut(start, planned.end).getTime() - start.getTime()) / 60000;
    if (minutes < plannedMinutes + OVER_PLAN_MINUTES) return null;
  }
  const days = Math.round((at(jstDay(clockOut), "00:00").getTime() - at(jstDay(clockIn), "00:00").getTime()) / DAY_MS);
  const day = days === 0 ? "" : days === 1 ? "翌日の" : `${days}日後の`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `退勤が${day}${Number(jstTime(clockOut).slice(0, 2))}:${jstTime(clockOut).slice(3)}で、${hours}時間${rest ? `${rest}分` : ""}の勤務になります。`;
}
