"use client";

import type { ReportTimeCheck } from "@/lib/reportTimeCheck";
import { ReportTimeNotes } from "@/components/company/ReportTimeNotes";
import { useState, useTransition } from "react";
import { approveWorkReportAction, rejectWorkReportAction } from "@/app/company/workreports/actions";
import { WorkReportCorrectionForm } from "@/components/company/WorkReportCorrectionForm";
import { ClockSourceBadge } from "@/components/company/ClockSourceBadge";
import type { ClockSource } from "@/lib/clockSource";

type Row = {
  id: string;
  staffName: string;
  staffIsProxy: boolean;
  outcome: string;
  date: string;
  computedHours: string;
  timeCheck: ReportTimeCheck;
  comment: string | null;
  taskName: string | null;
  clockInTime: string | null;
  clockOutTime: string | null;
  // 打刻／QR／手入力の印
  clockSource?: ClockSource | null;
  breakMinutes: number;
  isUnscheduled: boolean;
  workplaceName?: string;
  companyRelationshipId?: string | null;
  workplaceLocked?: boolean;
};

// 「2026-12-02」→「12/2(水)」（スマホで1行に収まるように）
function dateLabel(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  const d = new Date(`${date}T00:00:00Z`);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}(${"日月火水木金土"[d.getUTCDay()]})`;
}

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

  function approve(reportId: string) {
    setErrors((prev) => ({ ...prev, [reportId]: "" }));
    startTransition(async () => {
      const result = await approveWorkReportAction(reportId);
      if (result.status === "error") setErrors((prev) => ({ ...prev, [reportId]: result.reason }));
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
    <div className="rounded-2xl border border-border bg-white/60 p-2.5 sm:p-6">
      {reports.length === 0 ? (
        <p className="text-center text-sm text-muted">承認待ちの業務報告はありません。</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {reports.map((r) => {
            const worked = r.outcome === "出勤した";
            return (
              <li key={r.id} className="rounded-xl border border-border/60 bg-white p-3.5 sm:p-4" data-testid="report-card">
                {/* 1行目：名前と結果、2行目：日付・勤務先・業務内容、3行目：時刻と実働。ボタンは下に小さくまとめる */}
                <div className="flex items-center justify-between gap-2">
                  <p className="min-w-0 truncate font-semibold">
                    {r.isUnscheduled ? <UnscheduledBadge /> : null}
                    {r.staffName}
                  </p>
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                      worked ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-700"
                    }`}
                  >
                    {r.outcome}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-muted">
                  <span className="whitespace-nowrap">{dateLabel(r.date)}</span>
                  {r.workplaceName ? <span className="ml-2 inline-block max-w-full break-words">{r.workplaceName}</span> : null}
                  {r.taskName ? <span className="ml-2 inline-block max-w-full break-words">{r.taskName}</span> : null}
                </p>
                {worked ? (
                  <div className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1 rounded-lg bg-background px-3 py-2">
                    <span className="whitespace-nowrap text-base font-semibold tabular-nums">
                      {r.clockInTime ?? "--:--"}〜{r.clockOutTime ?? "--:--"}
                    </span>
                    <ClockSourceBadge source={r.clockSource} />
                    <span className="whitespace-nowrap text-xs text-muted">
                      実働 {r.computedHours}時間・休憩 {r.breakMinutes}分
                    </span>
                  </div>
                ) : null}
                <ReportTimeNotes check={r.timeCheck} className="mt-2" />
                {r.comment ? <p className="mt-2 text-xs text-muted">コメント：{r.comment}</p> : null}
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
                  <div className={`grid gap-2 ${r.staffIsProxy ? "" : "grid-cols-2"}`}>
                    {r.staffIsProxy ? null : (
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => {
                          setRejectingId(r.id);
                          setRejectionReason("");
                        }}
                        className="rounded-lg border border-border px-2 py-1.5 text-xs text-foreground/70 disabled:opacity-60"
                      >
                        スタッフに直してもらう
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => setCorrectingId(r.id)}
                      className="rounded-lg border border-border px-2 py-1.5 text-xs text-foreground/70 disabled:opacity-60"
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
              staffIsProxy={correctingReport.staffIsProxy}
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
