"use client";

import { useEffect, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { qrPunchAction, startUnscheduledWorkAction, undoQrPunchAction } from "@/app/staff/actions";

// 打刻用QRを読み取って開いた画面の一番上に出す欄。
// 画面が開いたら、読み取っただけで打刻する（勤務開始／勤務終了）。間違えた時は「取り消す」。
// 今日のシフトが無い時（急に来た・ダブルワークの人など）は「シフトなしで勤務開始」を出す。
type State =
  | { kind: "idle" }
  | { kind: "pending" }
  | { kind: "clocked_in"; shiftId: string; time: string; unscheduled?: boolean }
  | { kind: "clocked_out"; shiftId: string; time: string }
  | { kind: "already_working"; since: string }
  | { kind: "choose" }
  | { kind: "no_shift"; doneToday: boolean }
  | { kind: "undone" }
  | { kind: "error"; message: string };

function readFlag(key: string) {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeFlag(key: string) {
  try {
    window.sessionStorage.setItem(key, "1");
  } catch {
    // 保存できなくても、二重の打刻はサーバー側で「勤務中です」になるので困らない
  }
}

export function QrPunchPanel({
  companyId,
  scannedAt,
  noShiftsToday,
}: {
  companyId: string;
  // 読み取った時刻（これがある時だけ打刻する）
  scannedAt: number | null;
  // 今日のこの会社のシフトが画面に1つも無い
  noShiftsToday: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [state, setState] = useState<State>(scannedAt ? { kind: "pending" } : { kind: "idle" });
  const [busy, startTransition] = useTransition();

  useEffect(() => {
    if (!scannedAt) return;
    const key = `qr-punch-${companyId}-${scannedAt}`;
    // 再読み込み・戻るで開き直した時は、もう一度打刻しない
    const already = readFlag(key);
    if (!already) writeFlag(key);
    const run = already ? Promise.resolve({ kind: "expired" as const }) : qrPunchAction(companyId, scannedAt);
    run
      .then((r) => {
        if (r.kind === "expired") setState((prev) => (prev.kind === "pending" ? { kind: "idle" } : prev));
        else if (r.kind === "error") setState({ kind: "error", message: "打刻できませんでした。下のボタンから打刻してください。" });
        else setState(r);
      })
      .catch(() => setState({ kind: "error", message: "打刻できませんでした。電波の良いところで、下のボタンから打刻してください。" }))
      .finally(() => {
        // 読み取りの印をURLから外す（新しい内容で画面を出し直す）
        const params = new URLSearchParams(searchParams.toString());
        params.delete("scan");
        router.replace(`${pathname}?${params.toString()}`, { scroll: false });
      });
    // 読み取った1回につき1度だけ
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scannedAt, companyId]);

  function undo(shiftId: string, kind: "clocked_in" | "clocked_out") {
    startTransition(async () => {
      const r = await undoQrPunchAction(shiftId, kind);
      if (r.status === "ok") setState({ kind: "undone" });
      else setState({ kind: "error", message: r.reason });
      router.refresh();
    });
  }

  function startWithoutShift() {
    startTransition(async () => {
      const r = await startUnscheduledWorkAction(companyId);
      if (r.status === "ok") setState({ kind: "clocked_in", shiftId: r.shiftId, time: r.time, unscheduled: true });
      else setState({ kind: "error", message: r.reason });
      router.refresh();
    });
  }

  const startButton = (label: string) => (
    <button
      type="button"
      onClick={startWithoutShift}
      disabled={busy}
      className="w-full rounded-xl bg-primary px-4 py-3 text-base font-bold text-primary-foreground disabled:opacity-60"
      data-testid="qr-start-unscheduled"
    >
      {busy ? "記録しています…" : label}
    </button>
  );
  const undoButton = (shiftId: string, kind: "clocked_in" | "clocked_out") => (
    <button
      type="button"
      onClick={() => undo(shiftId, kind)}
      disabled={busy}
      className="shrink-0 rounded-lg border border-border bg-white px-3 py-1.5 text-xs font-semibold text-foreground disabled:opacity-60"
      data-testid="qr-punch-undo"
    >
      取り消す
    </button>
  );

  const box = "mb-3 rounded-2xl p-4 shadow-sm ring-1";

  switch (state.kind) {
    case "pending":
      return (
        <div className={`${box} bg-white ring-black/5 text-sm text-muted`} data-testid="qr-punch" data-kind="pending">
          打刻しています…
        </div>
      );
    case "clocked_in":
      return (
        <div className={`${box} bg-emerald-50 ring-emerald-200`} data-testid="qr-punch" data-kind="clocked_in">
          <div className="flex items-center justify-between gap-3">
            <p className="text-lg font-bold text-emerald-900">勤務開始しました　{state.time}</p>
            {undoButton(state.shiftId, "clocked_in")}
          </div>
          <p className="mt-1 text-xs text-emerald-900/80">
            {state.unscheduled ? "シフト外の勤務として記録しました。" : ""}終わる時も、このQRを読み取ってください。
          </p>
        </div>
      );
    case "clocked_out":
      return (
        <div className={`${box} bg-emerald-50 ring-emerald-200`} data-testid="qr-punch" data-kind="clocked_out">
          <div className="flex items-center justify-between gap-3">
            <p className="text-lg font-bold text-emerald-900">勤務終了しました　{state.time}</p>
            {undoButton(state.shiftId, "clocked_out")}
          </div>
          <p className="mt-1 text-xs text-emerald-900/80">お疲れさまでした。下の業務報告を確かめて［業務報告を提出する］を押してください。</p>
        </div>
      );
    case "already_working":
      return (
        <div className={`${box} bg-sky-50 ring-sky-200`} data-testid="qr-punch" data-kind="already_working">
          <p className="font-bold text-sky-900">勤務中です（{state.since}から）</p>
          <p className="mt-1 text-xs text-sky-900/80">勤務開始のすぐ後なので、勤務終了にはしていません。終わる時に、もう一度読み取ってください。</p>
        </div>
      );
    case "choose":
      return (
        <div className={`${box} bg-amber-50 ring-amber-200`} data-testid="qr-punch" data-kind="choose">
          <p className="text-sm font-bold text-amber-900">今日のシフトが複数あります。打刻するシフトのボタンを押してください。</p>
        </div>
      );
    case "no_shift":
      return (
        <div className={`${box} bg-white ring-black/5`} data-testid="qr-punch" data-kind="no_shift">
          <p className="mb-3 text-sm text-muted">
            {state.doneToday ? "今日の勤務は終わっています。もう一度働く時は、こちらから始められます。" : "今日のシフトはありません。急に入った時は、こちらから始められます。"}
          </p>
          {startButton("シフトなしで勤務開始")}
          <p className="mt-2 text-xs text-muted">会社にはシフト外の勤務として届きます。</p>
        </div>
      );
    case "undone":
      return (
        <div className={`${box} bg-white ring-black/5 text-sm`} data-testid="qr-punch" data-kind="undone">
          取り消しました。
        </div>
      );
    case "error":
      return (
        <div className={`${box} bg-rose-50 ring-rose-200 text-sm text-rose-800`} data-testid="qr-punch" data-kind="error">
          {state.message}
        </div>
      );
    default:
      // 読み取りから時間がたって開いた時など：今日のシフトが無ければ、シフトなしで始められるようにだけしておく
      return noShiftsToday ? (
        <div className={`${box} bg-white ring-black/5`} data-testid="qr-punch" data-kind="idle">
          <p className="mb-3 text-sm text-muted">今日のシフトはありません。急に入った時は、こちらから始められます。</p>
          {startButton("シフトなしで勤務開始")}
          <p className="mt-2 text-xs text-muted">会社にはシフト外の勤務として届きます。</p>
        </div>
      ) : null;
  }
}
