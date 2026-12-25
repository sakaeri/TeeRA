"use client";

import { useTransition } from "react";
import { cancelInvoiceRevisionAction, deleteDraftInvoiceAction } from "@/app/company/invoices/actions";

// 請求書の「作成中」の行の右端（給料明細の DraftSlipActions と同じ形）：下書きは×で消せる。
// 発行してから直している途中（修正中）のものは「修正をやめる」で前に発行した内容に戻すか、×で請求書ごと消せる
export function DraftInvoiceActions({ invoiceId, clientName, revising }: { invoiceId: string; clientName: string; revising: boolean }) {
  const [pending, startTransition] = useTransition();
  const deleteButton = (label: string, message: string) => (
    <button
      type="button"
      disabled={pending}
      aria-label={label}
      onClick={() => {
        if (!confirm(message)) return;
        startTransition(() => deleteDraftInvoiceAction(invoiceId));
      }}
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-red-50 hover:text-red-600 disabled:opacity-60"
      data-testid="delete-draft-invoice"
    >
      ✕
    </button>
  );
  if (!revising) {
    return deleteButton(`${clientName}の請求書の下書きを削除`, `${clientName}の請求書の下書きを削除します。よろしいですか？`);
  }
  return (
    <span className="flex shrink-0 items-center gap-1">
      <button
        type="button"
        disabled={pending}
        onClick={() => {
          if (!confirm(`${clientName}の請求書の修正をやめて、前に発行した内容に戻します。よろしいですか？`)) return;
          startTransition(async () => {
            const result = await cancelInvoiceRevisionAction(invoiceId);
            if (!result.ok) window.alert("ほかの月の請求書で請求した勤務があるため、元に戻せません。今の内容で発行してください。");
          });
        }}
        className="shrink-0 whitespace-nowrap rounded-lg border border-border bg-white px-2 py-1.5 text-xs text-muted hover:text-primary disabled:opacity-60"
        data-testid="cancel-invoice-revision"
      >
        修正をやめる
      </button>
      {deleteButton(
        `${clientName}の請求書を削除`,
        `${clientName}の請求書を、発行したPDFも含めて削除します。載っていた勤務は未請求に戻ります。よろしいですか？`,
      )}
    </span>
  );
}
