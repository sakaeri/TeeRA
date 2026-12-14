"use client";

import { ROUNDING_MODE_LABEL, ROUNDING_UNIT_OPTIONS, type TimeRoundingMode } from "@/lib/timeRounding";

// 業務内容の単価（時給）の丸めを選ぶ小さな欄。値は "inherit"（依頼主の設定と同じ／会社の基本設定と同じ）、
// "client"（依頼主の同じ業務内容と同じ。スタッフの単価だけ）、"1"（丸めない）、"15:DOWN" など
export type RateRoundingValue = string;

const CUSTOM_OPTIONS: { value: string; label: string }[] = [
  { value: "1", label: "1分単位（丸めない）" },
  ...ROUNDING_UNIT_OPTIONS.filter((u) => u > 1).flatMap((u) =>
    (Object.keys(ROUNDING_MODE_LABEL) as TimeRoundingMode[]).map((m) => ({ value: `${u}:${m}`, label: `${u}分単位・${ROUNDING_MODE_LABEL[m]}` })),
  ),
];

export function roundingValue(source: "inherit" | "client" | "custom", minutes?: number | null, mode?: string | null): RateRoundingValue {
  if (source !== "custom" || minutes == null) return source;
  return minutes <= 1 ? "1" : `${minutes}:${mode ?? "DOWN"}`;
}

export function parseRoundingValue(v: RateRoundingValue): { source: "inherit" | "client" | "custom"; minutes: number | null; mode: string | null } {
  if (v === "inherit" || v === "client") return { source: v, minutes: null, mode: null };
  const [m, mode] = v.split(":");
  return { source: "custom", minutes: Number(m), mode: mode ?? "DOWN" };
}

// 今の丸めを1行で（単価のカードに出す）
export function rateRoundingLabel(v: RateRoundingValue, inheritLabel: string, clientLabel?: string) {
  if (v === "inherit") return inheritLabel;
  if (v === "client") return clientLabel ?? inheritLabel;
  return CUSTOM_OPTIONS.find((o) => o.value === v)?.label ?? inheritLabel;
}

// 単価の「変更」の画面の中で選ぶ（保存はほかの項目と一緒に）
export function RoundingSelect({
  value,
  inheritLabel,
  clientLabel,
  onChange,
}: {
  value: RateRoundingValue;
  inheritLabel: string;
  // スタッフの単価で、依頼主の同じ業務内容に合わせられる時だけ
  clientLabel?: string;
  onChange: (value: RateRoundingValue) => void;
}) {
  return (
    <select
      value={value}
      aria-label="時間の丸め"
      data-testid="rate-rounding"
      onChange={(e) => onChange(e.target.value)}
      className="w-full rounded-lg border border-border bg-white px-2 py-2 text-sm text-foreground"
    >
      <option value="inherit">{inheritLabel}</option>
      {clientLabel ? <option value="client">{clientLabel}</option> : null}
      {CUSTOM_OPTIONS.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}
