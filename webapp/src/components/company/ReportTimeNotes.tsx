import type { ReportTimeCheck } from "@/lib/reportTimeCheck";

// 承認する画面で、報告の時刻のそばに出す「シフトの予定」と、長すぎる勤務の注意
export function ReportTimeNotes({ check, className = "" }: { check: ReportTimeCheck; className?: string }) {
  if (!check.plannedLabel && !check.warning) return null;
  return (
    <div className={`flex flex-col gap-1.5 text-xs ${className}`}>
      {check.plannedLabel ? (
        <p className="text-muted" data-testid="report-planned">
          シフトの予定：{check.plannedLabel}
        </p>
      ) : null}
      {check.warning ? (
        <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-amber-900" data-testid="report-time-warning">
          ⚠️ {check.warning}
        </p>
      ) : null}
    </div>
  );
}
