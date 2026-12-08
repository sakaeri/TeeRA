// 業務報告の時刻が「ボタンで打刻した時刻」か「あとから手で入れた／直した時刻」かの印。
// 打刻・業務報告・自動計算は止めず、会社が依頼主と確認する時の材料として見せるだけ。
export type ClockSourceInput = {
  clockIn: Date | null;
  clockOut: Date | null;
  clockInPunchedAt: Date | null;
  clockOutPunchedAt: Date | null;
  clockInVia: string | null;
  clockOutVia: string | null;
  clockTracked: boolean;
  enteredByCompanyUserId: string | null;
};

export type ClockSource = { kind: "QR" | "APP" | "MANUAL" | "COMPANY"; label: string };

function hhmm(date: Date) {
  return new Date(date.getTime() + 9 * 3600e3).toISOString().slice(11, 16);
}

export function clockSource(r: ClockSourceInput): ClockSource | null {
  // 印を付け始める前の報告は、元の打刻時刻が残っていないので何も出さない
  if (!r.clockTracked) return null;
  if (r.enteredByCompanyUserId) return { kind: "COMPANY", label: "会社が入力" };
  const sides = [
    { name: "出勤", at: r.clockIn, punched: r.clockInPunchedAt, via: r.clockInVia },
    { name: "退勤", at: r.clockOut, punched: r.clockOutPunchedAt, via: r.clockOutVia },
  ].filter((s) => s.at);
  if (sides.length === 0) return null;
  // 分まで同じなら打刻のまま（画面の時刻は分単位なので、同じ時刻を入れ直しても手入力にしない）
  const manual = sides.filter((s) => !s.punched || hhmm(s.punched) !== hhmm(s.at!));
  if (manual.length > 0) {
    const punchedNotes = manual.filter((s) => s.punched).map((s) => `${s.name}${hhmm(s.punched!)}`);
    return { kind: "MANUAL", label: punchedNotes.length ? `手入力（打刻 ${punchedNotes.join("・")}）` : "手入力" };
  }
  return sides.some((s) => s.via === "QR") ? { kind: "QR", label: "QR" } : { kind: "APP", label: "打刻" };
}
