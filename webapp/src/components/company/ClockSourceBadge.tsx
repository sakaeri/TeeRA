import type { ClockSource } from "@/lib/clockSource";

// 業務報告の時刻の横に出す小さな印（打刻／QR／手入力／会社が入力）。説明は「i」の中（ClockSourceInfo）に置く
const TONE: Record<ClockSource["kind"], string> = {
  QR: "bg-sky-50 text-sky-800 ring-sky-200",
  APP: "bg-emerald-50 text-emerald-800 ring-emerald-200",
  MANUAL: "bg-amber-50 text-amber-800 ring-amber-200",
  COMPANY: "bg-background text-muted ring-border",
};

export function ClockSourceBadge({ source }: { source: ClockSource | null | undefined }) {
  if (!source) return null;
  return (
    <span
      className={`inline-block whitespace-nowrap rounded-full px-1.5 py-px text-[10px] font-semibold ring-1 ${TONE[source.kind]}`}
      data-testid="clock-source"
      data-kind={source.kind}
    >
      {source.label}
    </span>
  );
}

export const CLOCK_SOURCE_HELP =
  "時刻の横の印は、時刻の入り方です。「打刻」はアプリのボタン、「QR」は打刻用QRから開いた画面のボタンで押した時刻です。「手入力」は、あとから手で入れた・直した時刻で、打刻していた時は（ ）に元の打刻時刻が出ます。打刻や報告を止めるものではないので、気になる時は依頼主と確認してください。";
