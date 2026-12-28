"use client";

import { createContext, useContext, useOptimistic, useState, useTransition, type ReactNode } from "react";
import { markPayrollPaidAction, setSalarySlipPaidAction, setStaffInvoicePaidAction } from "@/app/company/payroll/actions";
import { setInvoicePaidAction } from "@/app/company/invoices/actions";
import type { PaidState } from "@/lib/domain/paidCheck";

export type PaidKind = "slip" | "staffInvoice" | "invoice";

const save = (kind: PaidKind, id: string, amount: number | null) =>
  kind === "slip" ? setSalarySlipPaidAction(id, amount) : kind === "staffInvoice" ? setStaffInvoicePaidAction(id, amount) : setInvoicePaidAction(id, amount);
const wordOf = (kind: PaidKind) => (kind === "invoice" ? "入金" : "振込");

// 使わない会社の行に空きやボタンが並ばないよう、「振込済みを記録する」を押すまで何も出さない。
// 一度使った会社は（used）、その月から先は最初から出す。開いている間は、全部取り消しても出したまま
const PaidModeContext = createContext(false);

export function PaidMode({ kind, used, summary, children }: { kind: PaidKind; used: boolean; summary: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(used);
  return (
    <PaidModeContext value={open}>
      {open ? (
        <div className="mb-2 flex min-h-7 flex-wrap items-center justify-between gap-2 text-sm font-semibold" data-testid="paid-summary">
          {summary}
        </div>
      ) : (
        <div className="-mt-1 mb-1 flex justify-end">
          <button type="button" onClick={() => setOpen(true)} className="px-1 py-1 text-xs text-foreground/70 underline" data-testid="paid-start">
            {wordOf(kind)}済みを記録する
          </button>
        </div>
      )}
      {children}
    </PaidModeContext>
  );
}

// 行の「未振込」「未入金」のボタン。押すと「振込済」「入金済」、もう一度押すと取り消し
// （押した日は実際に振り込んだ日とは限らないので、出さない）
export function PaidCheck({ kind, id, name, state }: { kind: PaidKind; id: string; name: string; state: PaidState }) {
  const open = useContext(PaidModeContext);
  const [pending, startTransition] = useTransition();
  const [paid, setPaid] = useOptimistic(state.paid);
  if (!open) return null;
  return (
    <button
      type="button"
      aria-pressed={paid}
      aria-label={`${name}：${paid ? `${wordOf(kind)}済み（押すと取り消し）` : `未${wordOf(kind)}（押すと${wordOf(kind)}済み）`}`}
      disabled={pending}
      data-testid="paid-check"
      onClick={() =>
        startTransition(async () => {
          setPaid(!paid);
          await save(kind, id, paid ? null : state.amount);
        })
      }
      className={`w-14 shrink-0 whitespace-nowrap rounded-full border py-2 text-center text-[11px] leading-none ${
        paid ? "border-primary/10 bg-primary/10 font-semibold text-primary" : "border-foreground/25 bg-white text-foreground/70"
      }`}
    >
      {paid ? `${wordOf(kind)}済` : `未${wordOf(kind)}`}
    </button>
  );
}

// 名前の下の小さい文字：支払期限を過ぎた請求書と、済みにした後に変わった差額（押すと今の金額で済みにする）
export function PaidNote({ kind, id, state, overdue }: { kind: PaidKind; id: string; state: PaidState; overdue?: string | null }) {
  const [pending, startTransition] = useTransition();
  if (!state.paid) {
    return overdue ? (
      <span className="block text-xs font-semibold text-red-700" data-testid="invoice-overdue">
        期限切れ {overdue}
      </span>
    ) : null;
  }
  if (state.diff === 0) return null;
  const word = wordOf(kind);
  const diff = `${state.diff > 0 ? "+" : "−"}${Math.abs(state.diff).toLocaleString()}円`;
  return (
    <button
      type="button"
      disabled={pending}
      data-testid="paid-diff"
      onClick={() => {
        if (!confirm(`${word}済みにした後で、金額が${diff}変わりました。今の ${state.amount.toLocaleString()}円 で${word}済みにしますか？`)) return;
        startTransition(() => save(kind, id, state.amount));
      }}
      className="mt-0.5 rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-800 disabled:opacity-60"
    >
      差額 {diff}
    </button>
  );
}

// 給料明細：まだの人をまとめて振込済みにする
export function MarkAllPaidButton({
  slips,
  invoices,
  label,
  message,
}: {
  slips: { salarySlipId: string; paidAmount: number }[];
  invoices: { invoiceId: string; paidAmount: number }[];
  label: string;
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
      {label}
    </button>
  );
}
