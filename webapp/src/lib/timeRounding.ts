// 時給の時間の丸め：1日の実働（分）を◯分単位で、切り捨て／四捨五入／切り上げ。単位1は丸めない
export type TimeRoundingMode = "DOWN" | "NEAREST" | "UP";
export type TimeRounding = { minutes: number; mode: TimeRoundingMode };

export const ROUNDING_UNIT_OPTIONS = [1, 5, 10, 15, 30] as const;
export const ROUNDING_MODE_LABEL: Record<TimeRoundingMode, string> = { DOWN: "切り捨て", NEAREST: "四捨五入", UP: "切り上げ" };

export function normalizeRounding(minutes: unknown, mode: unknown): TimeRounding {
  const m = Number(minutes);
  const unit = (ROUNDING_UNIT_OPTIONS as readonly number[]).includes(m) ? m : 1;
  const md = mode === "UP" || mode === "NEAREST" ? mode : "DOWN";
  return { minutes: unit, mode: md };
}

export function roundWorkedMinutes(minutes: number, rounding: TimeRounding | null | undefined): number {
  if (!rounding || rounding.minutes <= 1 || minutes <= 0) return minutes;
  const unit = rounding.minutes;
  const q = minutes / unit;
  const n = rounding.mode === "UP" ? Math.ceil(q) : rounding.mode === "NEAREST" ? Math.round(q) : Math.floor(q);
  return n * unit;
}

export function roundingLabel(rounding: TimeRounding | null | undefined): string {
  if (!rounding || rounding.minutes <= 1) return "1分単位（丸めない）";
  return `${rounding.minutes}分単位・${ROUNDING_MODE_LABEL[rounding.mode]}`;
}
