"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { createNextSalarySlipAction, setSalarySlipPeriodEndAction } from "@/app/company/payroll/actions";

const md = (ymd: string) => `${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8, 10))}`;

function nextDay(ymd: string) {
  const d = new Date(`${ymd}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

// 業務委託の人の支払明細の「〜12/31までの勤務 ▾」（勤務内訳の見出しの下）。押すと、週払いなどで途中の日までの分にできる。
// スタッフに確認を依頼した（発行した）後は「＋次の分を作る」で、残りの勤務の明細を作る
export function SlipPeriodLine({
  slipId,
  firstDay,
  lastDay,
  monthLastDay,
  label,
  partial,
  editable,
  canCreateNext,
  nextFromDay,
}: {
  slipId: string;
  firstDay: string;
  lastDay: string;
  monthLastDay: string;
  // 「〜12/31までの勤務」「2枚目・〜12/15までの勤務」
  label: string;
  // 途中までにした・2枚目以降
  partial: boolean;
  editable: boolean;
  canCreateNext: boolean;
  // 次の分の始まりの日（月末までにしたまま発行した時は、入っている最後の勤務日の次の日）
  nextFromDay?: string | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(lastDay);

  const save = (v: string | null) =>
    startTransition(async () => {
      await setSalarySlipPeriodEndAction(slipId, v);
      setOpen(false);
      router.refresh();
    });

  const nextButton = canCreateNext ? (
    <button
      type="button"
      disabled={pending}
      data-testid="slip-create-next"
      onClick={() =>
        startTransition(async () => {
          const r = await createNextSalarySlipAction(slipId);
          router.push(`/company/payroll?month=${r.targetMonth}&staff=${r.staffUserId}&seq=${r.sequence}`);
        })
      }
      className="ml-auto rounded-md border border-primary/40 bg-white px-2.5 py-1 text-xs font-semibold text-primary hover:bg-primary/5 disabled:opacity-60"
    >
      ＋次の分を作る（{md(nextFromDay ?? nextDay(lastDay))}〜）
    </button>
  ) : null;

  const modal = open ? (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/30 p-4" onClick={() => setOpen(false)}>
      <div
        role="dialog"
        aria-label="対象期間"
        className="relative w-full max-w-sm rounded-2xl bg-white p-5 text-sm shadow-xl"
        onClick={(e) => e.stopPropagation()}
        data-testid="slip-period-dialog"
      >
        <button type="button" aria-label="閉じる" onClick={() => setOpen(false)} className="absolute right-3 top-3 text-lg leading-none text-muted">
          ✕
        </button>
        <p className="font-semibold">どの日までの分にしますか？</p>
        <p className="mt-1 text-xs text-muted">
          週払いなどで途中までの分を先に払う時に選びます。それより後の勤務は、スタッフに確認を依頼した後の「＋次の分を作る」で次の明細に入ります。
        </p>
        <label className="mt-3 flex items-center gap-2">
          〜
          <input
            type="date"
            value={value}
            min={firstDay}
            max={monthLastDay}
            onChange={(e) => setValue(e.target.value)}
            aria-label="対象期間の最後の日"
            data-testid="slip-period-end"
            className="rounded border border-border px-2 py-1"
          />
          まで
        </label>
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          {partial && lastDay !== monthLastDay ? (
            <button
              type="button"
              disabled={pending}
              onClick={() => save(null)}
              className="rounded-lg border border-border px-3 py-1.5 text-xs text-muted disabled:opacity-60"
            >
              締め日までに戻す
            </button>
          ) : null}
          <button
            type="button"
            disabled={pending || !value}
            onClick={() => save(value === monthLastDay ? null : value)}
            className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-60"
            data-testid="slip-period-save"
          >
            この日までにする
          </button>
        </div>
      </div>
    </div>
  ) : null;

  // 「勤務内訳」の見出しの下に「〜12/31までの勤務 ▾」。押すと日付を選ぶ（依頼した後・発行した後は文字だけ）
  return (
    <div className="-mt-2 mb-3 flex flex-wrap items-center gap-2 text-xs text-muted" data-testid="slip-period">
      {editable ? (
        <button
          type="button"
          onClick={() => {
            setValue(lastDay);
            setOpen(true);
          }}
          className={`rounded-md px-1 py-0.5 hover:bg-background hover:text-primary ${partial ? "font-semibold text-sky-800" : ""}`}
          data-testid="slip-period-open"
        >
          {label} ▾
        </button>
      ) : (
        <span className={partial ? "font-semibold text-sky-800" : ""}>{label}</span>
      )}
      {nextButton}
      {modal}
    </div>
  );
}

// 一覧の行の「＋次の分を作る」
export function CreateNextSlipButton({ slipId, fromLabel }: { slipId: string; fromLabel: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      data-testid="list-create-next"
      onClick={() =>
        startTransition(async () => {
          const r = await createNextSalarySlipAction(slipId);
          router.push(`/company/payroll?month=${r.targetMonth}&staff=${r.staffUserId}&seq=${r.sequence}`);
        })
      }
      className="shrink-0 whitespace-nowrap rounded-lg border border-primary/40 bg-white px-2 py-1.5 text-xs font-semibold text-primary hover:bg-primary/5 disabled:opacity-60"
    >
      ＋次の分を作る（{fromLabel}〜）
    </button>
  );
}
