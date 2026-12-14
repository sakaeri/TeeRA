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

// 業務委託の人の支払明細の対象期間。ふだん（1か月分）は「途中までにする」の小さなボタンだけ出し、
// 週払いなどで途中までにした時・2枚目以降は「対象期間：12/1〜12/7」と文字で出す（日付は「変更」から選ぶ）。
// スタッフに確認を依頼した（発行した）後は「＋次の分を作る」で、残りの勤務の明細を作る
export function SlipPeriodBar({
  slipId,
  sequence,
  firstDay,
  lastDay,
  monthLastDay,
  label,
  partial,
  editable,
  canCreateNext,
}: {
  slipId: string;
  sequence: number;
  firstDay: string;
  lastDay: string;
  monthLastDay: string;
  // 対象期間の表示（1か月分で締め日が末日なら null）
  label: string | null;
  // 途中までにした・2枚目以降
  partial: boolean;
  editable: boolean;
  canCreateNext: boolean;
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
      ＋次の分を作る（{md(nextDay(lastDay))}〜）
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
          {md(firstDay)}〜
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

  // 1か月分のまま：締め日が末日でない会社は期間の文字、あとは「途中までにする」だけ
  if (!partial) {
    if (!label && !editable && !canCreateNext) return null;
    return (
      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs" data-testid="slip-period">
        {label ? <span className="rounded-lg bg-sky-50 px-3 py-1.5 text-sky-900">対象期間：{label}</span> : null}
        {editable ? (
          <button
            type="button"
            onClick={() => {
              setValue(lastDay);
              setOpen(true);
            }}
            className="ml-auto text-muted underline hover:text-primary"
            data-testid="slip-period-open"
          >
            途中までにする
          </button>
        ) : null}
        {nextButton}
        {modal}
      </div>
    );
  }

  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-lg bg-sky-50 px-3 py-2 text-xs text-sky-900" data-testid="slip-period">
      {sequence > 1 ? <span className="font-semibold">{sequence}枚目</span> : null}
      <span>対象期間：{label}</span>
      {editable ? (
        <button
          type="button"
          onClick={() => {
            setValue(lastDay);
            setOpen(true);
          }}
          className="underline hover:text-primary"
          data-testid="slip-period-open"
        >
          変更
        </button>
      ) : null}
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
