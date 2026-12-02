"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CancellationNote } from "@/components/company/CancellationNote";
import { billCancellationFeeAction, payCancellationToStaffAction } from "@/app/company/cancellations/actions";
import { skipInvoiceCancellationAction } from "@/app/company/invoices/actions";
import { skipPayrollCancellationAction } from "@/app/company/payroll/actions";

export type MonthCancellation = {
  shiftId: string;
  date: string;
  // 請求書ではスタッフ名、給料明細では勤務先
  who: string;
  taskName: string | null;
  reasonLabel: string;
  // 規定のキャンセル料の目安（請求書）・依頼主に請求したキャンセル料（給料明細）
  hintLabel: string | null;
  suggestedAmount: number | null;
  note: string;
};

// 請求書・給料明細を作る画面の「この月のキャンセル」。メモを見て、金額を入れて「入れる」を押した分だけ入る
// invoiceId（請求書）・salarySlipId（給料明細）があれば、✕で外せる
export function MonthCancellations({ kind, invoiceId, salarySlipId, items }: { kind: "invoice" | "payroll"; invoiceId?: string; salarySlipId?: string; items: MonthCancellation[] }) {
  const [open, setOpen] = useState(true);
  return (
    <section className="rounded-2xl border border-orange-200 bg-orange-50/60 p-4 text-sm" data-testid="month-cancellations">
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full items-center justify-between text-left font-semibold text-orange-900">
        <span>この月のキャンセル（{items.length}件）</span>
        <span className="text-xs font-normal text-orange-800">{open ? "▲ 閉じる" : "▼ 開く"}</span>
      </button>
      {open ? (
        <>
          <p className="mt-1 text-xs text-orange-900/80">
            {kind === "invoice"
              ? "キャンセル料を請求する分だけ、金額を入れて「請求書に入れる」を押してください。請求しないものは✕で外せます（「請求から外れた勤務・キャンセル」から戻せます）。"
              : "キャンセル補償を払う分だけ、金額を入れて「明細に入れる」を押してください。払わないものは✕で外せます（「×で外した勤務・キャンセル」から戻せます）。"}
          </p>
          <ul className="mt-2 flex flex-col gap-2">
            {items.map((m) => (
              <CancellationRow key={m.shiftId} kind={kind} invoiceId={invoiceId} salarySlipId={salarySlipId} item={m} />
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

function CancellationRow({ kind, invoiceId, salarySlipId, item: m }: { kind: "invoice" | "payroll"; invoiceId?: string; salarySlipId?: string; item: MonthCancellation }) {
  const router = useRouter();
  const [amount, setAmount] = useState(m.suggestedAmount ? String(m.suggestedAmount) : "");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  function add() {
    setError(null);
    startTransition(async () => {
      try {
        if (kind === "invoice") await billCancellationFeeAction(m.shiftId, Number(amount));
        else await payCancellationToStaffAction(m.shiftId, Number(amount));
        router.refresh();
      } catch {
        setError("入れられませんでした。金額を確かめてください。");
      }
    });
  }
  const canSkip = kind === "invoice" ? Boolean(invoiceId) : Boolean(salarySlipId);
  const skipLabel = kind === "invoice" ? "請求しない（外す）" : "払わない（外す）";
  function skip() {
    setError(null);
    startTransition(async () => {
      try {
        if (kind === "invoice" && invoiceId) await skipInvoiceCancellationAction(invoiceId, m.shiftId);
        else if (kind === "payroll" && salarySlipId) await skipPayrollCancellationAction(salarySlipId, m.shiftId);
        else return;
        router.refresh();
      } catch {
        setError("外せませんでした。");
      }
    });
  }
  return (
    <li className="relative flex flex-col gap-1.5 rounded-xl border border-orange-200 bg-white px-3 py-2" data-testid="month-cancellation-row">
      {/* ✕はスマホでも右上に固定する（日付・理由が折り返しても動かない） */}
      <div className={`flex flex-wrap items-baseline justify-between gap-x-2 ${canSkip ? "pr-7" : ""}`}>
        <span className="font-semibold">
          {Number(m.date.slice(5, 7))}/{Number(m.date.slice(8, 10))}　{m.who}
        </span>
        <span className="text-xs text-muted">{m.reasonLabel}</span>
      </div>
          {canSkip ? (
            <button
              type="button"
              disabled={pending}
              onClick={skip}
              aria-label={skipLabel}
              title={skipLabel}
              className="absolute right-2 top-2 rounded-full px-1.5 py-0.5 text-base leading-none text-muted hover:bg-orange-100 hover:text-foreground disabled:opacity-50"
              data-testid="month-cancellation-skip"
            >
              ✕
            </button>
          ) : null}
      {m.hintLabel ? <p className="text-xs text-muted">{m.hintLabel}</p> : null}
      <CancellationNote shiftId={m.shiftId} initial={m.note} compact />
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1 text-xs">
          <span className="text-muted">{kind === "invoice" ? "キャンセル料" : "キャンセル補償"}</span>
          <input
            inputMode="numeric"
            value={amount}
            onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ""))}
            placeholder="0"
            className="w-24 rounded-lg border border-border px-2 py-1 text-right text-sm"
            data-testid="month-cancellation-amount"
          />
          <span>円</span>
        </label>
        <button
          type="button"
          disabled={pending || !(Number(amount) > 0)}
          onClick={add}
          className="rounded-lg bg-primary px-3 py-1 text-xs font-semibold text-primary-foreground disabled:opacity-50"
        >
          {kind === "invoice" ? "請求書に入れる" : "明細に入れる"}
        </button>
        {error ? <span className="text-xs text-red-600">{error}</span> : null}
      </div>
    </li>
  );
}
