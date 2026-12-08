// 「9:00〜18:00」の表示。シフトなしで勤務開始した勤務は、勤務終了するまで
// 終わりの時刻が無い（開始と同じ時刻で持っている）ので「15:29〜（勤務中）」と出す。
export function timeRangeLabel(start: string | null | undefined, end: string | null | undefined) {
  const s = start ?? "--:--";
  if (start && end && start === end) return `${s}〜（勤務中）`;
  return `${s}〜${end ?? "--:--"}`;
}
