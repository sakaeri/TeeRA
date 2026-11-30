"use client";

import { CancellationFeeModal } from "@/components/company/CancellationFeeModal";
import { useState, useTransition } from "react";
import { approveWorkReportAction, rejectWorkReportAction } from "@/app/company/workreports/actions";
import { WorkReportCorrectionForm } from "@/components/company/WorkReportCorrectionForm";

type Row = {
  id: string;
  staffName: string;
  outcome: string;
  date: string;
  computedHours: string;
  comment: string | null;
  taskName: string | null;
  clockInTime: string | null;
  clockOutTime: string | null;
  breakMinutes: number;
  isUnscheduled: boolean;
  workplaceName?: string;
  companyRelationshipId?: string | null;
  workplaceLocked?: boolean;
};

export function WorkReportsQueue({
  reports,
  workplaceOptions,
}: {
  reports: Row[];
  // 「時間を直して確認してもらう」で勤務先も選び直せるようにする選択肢（社内と自社の依頼主）
  workplaceOptions?: { id: string; name: string }[];
}) {
  const [pending, startTransition] = useTransition();
  const [correctingId, setCorrectingId] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectionReason, setRejectionReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [feeReviewShiftId, setFeeReviewShiftId] = useState<string | null>(null);

  function approve(reportId: string) {
    setErrors((prev) => ({ ...prev, [reportId]: "" }));
    startTransition(async () => {
      const result = await approveWorkReportAction(reportId);
      if (result.status === "error") setErrors((prev) => ({ ...prev, [reportId]: result.reason }));
      // 勤務先キャンセル：規定のキャンセル料が合っているか続けて確かめる
      else if (result.feeReviewShiftId) setFeeReviewShiftId(result.feeReviewShiftId);
    });
  }

  function submitReject() {
    if (!rejectingId || !rejectionReason.trim()) return;
    const reportId = rejectingId;
    setErrors((prev) => ({ ...prev, [reportId]: "" }));
    startTransition(async () => {
      const result = await rejectWorkReportAction(reportId, rejectionReason.trim());
      if (result.status === "error") {
        setErrors((prev) => ({ ...prev, [reportId]: result.reason }));
        return;
      }
      setRejectingId(null);
      setRejectionReason("");
    });
  }

  const correctingReport = reports.find((r) => r.id === correctingId) ?? null;
  const rejectingReport = reports.find((r) => r.id === rejectingId) ?? null;

  return (
    <div className="rounded-2xl border border-border bg-white/60 p-3 sm:p-6">
      {reports.length === 0 ? (
        <p className="text-center text-sm text-muted">承認待ちの業務報告はありません。</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {reports.map((r) => {
            const worked = r.outcome === "出勤した";
            return (
              <li key={r.id} className="rounded-xl border border-border/60 bg-white p-4">
                {/* 1行目：名前と印、2行目：日付と業務内容、3行目：実働（スマホで変な所で折り返さないよう、まとまりごとに分ける） */}
                <div className="flex items-start justify-between gap-2">
                  <p className="min-w-0 font-semibold">
                    {r.isUnscheduled ? <UnscheduledBadge /> : null}
                    {r.staffName}
                  </p>
                  <span className="shrink-0 rounded-full bg-background px-2 py-0.5 text-[11px] text-muted">{r.outcome}</span>
                </div>
                <p className="mt-0.5 text-sm text-muted">
                  {r.date}
                  {r.workplaceName ? <span className="ml-2">{r.workplaceName}</span> : null}
                  {r.taskName ? <span className="ml-2">{r.taskName}</span> : null}
                </p>
                {worked ? (
                  <p className="mt-1 flex flex-wrap gap-x-3 text-sm">
                    <span className="whitespace-nowrap font-medium">実働 {r.computedHours}時間</span>
                    <span className="whitespace-nowrap text-muted">
                      {r.clockInTime ?? "--:--"}〜{r.clockOutTime ?? "--:--"}
                    </span>
                    <span className="whitespace-nowrap text-muted">休憩 {r.breakMinutes}分</span>
                  </p>
                ) : null}
                {r.comment ? <p className="mt-1 text-sm text-muted">コメント: {r.comment}</p> : null}
                {errors[r.id] ? <p className="mt-1 text-xs text-red-600">{errors[r.id]}</p> : null}
                <div className="mt-3 flex flex-col gap-2">
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => approve(r.id)}
                    className="w-full rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
                  >
                    承認する
                  </button>
                  <div className={`grid gap-2 ${worked ? "sm:grid-cols-2" : ""}`}>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => {
                        setRejectingId(r.id);
                        setRejectionReason("");
                      }}
                      className="rounded-lg border border-border px-3 py-2 text-sm text-foreground/70 disabled:opacity-60"
                    >
                      スタッフに直してもらう
                    </button>
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => setCorrectingId(r.id)}
                        className="rounded-lg border border-border px-3 py-2 text-sm text-foreground/70 disabled:opacity-60"
                      >
                        内容を直す
                      </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {correctingReport ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4" onClick={() => setCorrectingId(null)}>
          <div className="max-h-popup w-full overflow-y-auto max-w-sm rounded-2xl bg-white p-5 shadow-lg" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <h4 className="font-serif-jp text-base font-bold text-primary">
                内容を直す（{correctingReport.staffName} — {correctingReport.date}）
              </h4>
              <button type="button" onClick={() => setCorrectingId(null)} aria-label="閉じる" className="text-muted hover:text-primary">
                ✕
              </button>
            </div>
            <WorkReportCorrectionForm
              workReportId={correctingReport.id}
              initialClockIn={correctingReport.clockInTime}
              initialClockOut={correctingReport.clockOutTime}
              initialBreakMinutes={correctingReport.breakMinutes}
              initialTaskName={correctingReport.taskName}
              onDone={() => setCorrectingId(null)}
              workplaceOptions={workplaceOptions}
              currentRelationshipId={correctingReport.companyRelationshipId ?? null}
              workplaceLocked={correctingReport.workplaceLocked}
              initialOutcome={correctingReport.outcome === "出勤した" ? "WORKED" : correctingReport.outcome === "欠勤" ? "ABSENT" : "CANCELLED_BY_EMPLOYER"}
            />
          </div>
        </div>
      ) : null}

      {rejectingReport ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4" onClick={() => setRejectingId(null)}>
          <div className="max-h-popup w-full overflow-y-auto max-w-sm rounded-2xl bg-white p-5 shadow-lg" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <h4 className="font-serif-jp text-base font-bold text-primary">
                スタッフに直してもらう（{rejectingReport.staffName} — {rejectingReport.date}）
              </h4>
              <button type="button" onClick={() => setRejectingId(null)} aria-label="閉じる" className="text-muted hover:text-primary">
                ✕
              </button>
            </div>
            <label className="flex flex-col gap-0.5 text-xs">
              <span className="text-muted">直してほしい内容（スタッフに表示されます。スタッフが自分で直して再提出します）</span>
              <textarea
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
                placeholder="例：業務内容を具体的に記入してください"
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                rows={3}
              />
            </label>
            {rejectingReport && errors[rejectingReport.id] ? (
              <p className="mt-2 text-xs text-red-600">{errors[rejectingReport.id]}</p>
            ) : null}
            <button
              type="button"
              disabled={pending || !rejectionReason.trim()}
              onClick={submitReject}
              className="mt-3 self-start rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
            >
              スタッフに戻す
            </button>
          </div>
        </div>
      ) : null}
      {feeReviewShiftId ? <CancellationFeeModal shiftId={feeReviewShiftId} onClose={() => setFeeReviewShiftId(null)} /> : null}
    </div>
  );
}

// シフトが無いままスタッフが報告した勤務（緊急の出勤など）であることを示す印。
// 会社側が事前に把握していない勤務なので、承認前に気付けるようにする。
export function UnscheduledBadge() {
  return (
    <span className="mr-1.5 inline-block rounded-md bg-amber-100 px-1.5 py-0.5 align-middle text-[11px] font-semibold text-amber-900">
      シフト外
    </span>
  );
}
