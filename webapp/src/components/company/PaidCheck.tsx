"use client";

import { useOptimistic, useTransition } from "react";
import { markPayrollPaidAction, setSalarySlipPaidAction, setStaffInvoicePaidAction } from "@/app/company/payroll/actions";
import { setInvoicePaidAction } from "@/app/company/invoices/actions";
import type { PaidState } from "@/lib/domain/paidCheck";

export type PaidKind = "slip" | "staffInvoice" | "invoice";

const save = (kind: PaidKind, id: string, amount: number | null) =>
  kind === "slip" ? setSalarySlipPaidAction(id, amount) : kind === "staffInvoice" ? setStaffInvoicePaidAction(id, amount) : setInvoicePaidAction(id, amount);
const wordOf = (kind: PaidKind) => (kind === "invoice" ? "入金" : "振込");

// 発行履歴の行の左端の丸い✓。押すと「振込済み」「入金済み」、もう一度押すと取り消し
export function PaidCheck({ kind, id, name, state }: { kind: PaidKind; id: string; name: string; state: PaidState }) {
  const [pending, startTransition] = useTransition();
  const [paid, setPaid] = useOptimistic(state.paidOn !== null);
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={paid}
      aria-label={`${name}を${wordOf(kind)}済みにする`}
      title={`${wordOf(kind)}済み`}
      disabled={pending}
      data-testid="paid-check"
      onClick={() =>
        startTransition(async () => {
          setPaid(!paid);
          await save(kind, id, paid ? null : state.amount);
        })
      }
      className="-my-2 -ml-2 -mr-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
    >
      <span
        className={`flex h-6 w-6 items-center justify-center rounded-full border text-xs font-bold ${
          paid ? "border-emerald-600 bg-emerald-600 text-white" : "border-border bg-white text-border hover:border-emerald-600 hover:text-emerald-600"
        }`}
      >
        ✓
      </span>
    </button>
  );
}

// 名前の下の小さい文字：「振込済み 12/25」「支払期限 11/30 を過ぎています」と、✓の後に変わった差額（押すと今の金額で済みにする）
export function PaidNote({ kind, id, state, overdue }: { kind: PaidKind; id: string; state: PaidState; overdue?: string | null }) {
  const [pending, startTransition] = useTransition();
  if (!state.paidOn) {
    return overdue ? (
      <span className="block text-xs font-semibold text-red-700" data-testid="invoice-overdue">
        期限 {overdue} を過ぎています
      </span>
    ) : null;
  }
  const word = wordOf(kind);
  const diff = `${state.diff > 0 ? "+" : "−"}${Math.abs(state.diff).toLocaleString()}円`;
  return (
    <span className="flex flex-wrap items-center gap-x-2 text-xs text-emerald-700" data-testid="paid-note">
      {word}済み {state.paidOn}
      {state.diff !== 0 ? (
        <button
          type="button"
          disabled={pending}
          data-testid="paid-diff"
          onClick={() => {
            if (!confirm(`${word}済みにした後で、金額が${diff}変わりました。今の ${state.amount.toLocaleString()}円 で${word}済みにしますか？`)) return;
            startTransition(() => save(kind, id, state.amount));
          }}
          className="rounded-full bg-red-100 px-2 py-0.5 font-semibold text-red-800 disabled:opacity-60"
        >
          差額 {diff}
        </button>
      ) : null}
    </span>
  );
}

// 給料明細：残りをまとめて振込済みにする
export function MarkAllPaidButton({
  slips,
  invoices,
  message,
}: {
  slips: { salarySlipId: string; paidAmount: number }[];
  invoices: { invoiceId: string; paidAmount: number }[];
  message: string;
}) {
  const [pending, startTransition] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      data-testid="mark-all-paid"
      onClick={() => {
        if (!confirm(message)) return;
        startTransition(() => markPayrollPaidAction(slips, invoices));
      }}
      className="rounded-md border border-primary/40 bg-white px-2.5 py-1 text-xs font-semibold text-primary hover:bg-primary/5 disabled:opacity-60"
    >
      残りも振込済みにする
    </button>
  );
}
