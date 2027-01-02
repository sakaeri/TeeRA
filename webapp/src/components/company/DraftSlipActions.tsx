"use client";

import { useTransition } from "react";
import { cancelSalarySlipRevisionAction, deleteDraftSalarySlipAction } from "@/app/company/payroll/actions";

// 給料明細の「下書き中」の行の右端：下書きは×で消せる。
// 発行してから直している途中（修正中）のものは「修正をやめる」で前に発行した内容に戻すか、×で明細ごと消せる
export function DraftSlipActions({
  slipId,
  staffName,
  revising,
  invoice = false,
}: {
  slipId: string;
  staffName: string;
  revising: boolean;
  // スタッフが発行した請求書を直している途中（消せない。「修正をやめる」だけ）
  invoice?: boolean;
}) {
  const [pending, startTransition] = useTransition();
  if (revising) {
    return (
      <span className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          disabled={pending}
          onClick={() => {
            if (!confirm(`${staffName}さんの${invoice ? "請求書" : "給料明細"}の修正をやめて、前に発行した内容に戻します。よろしいですか？`)) return;
            startTransition(async () => {
              const result = await cancelSalarySlipRevisionAction(slipId);
              if (!result.ok) window.alert("ほかの明細や請求書に入れた勤務があるため、元に戻せません。今の内容で発行してください。");
            });
          }}
          className="shrink-0 whitespace-nowrap rounded-lg border border-border bg-white px-2 py-1.5 text-xs text-muted hover:text-primary disabled:opacity-60"
          data-testid="cancel-revision"
        >
          修正をやめる
        </button>
        {invoice ? null : <button
          type="button"
          disabled={pending}
          aria-label={`${staffName}さんの給料明細を削除`}
          onClick={() => {
            if (!confirm(`${staffName}さんの給料明細を、発行したPDFも含めて削除します。スタッフのアプリからも見えなくなります。よろしいですか？`))
              return;
            startTransition(() => deleteDraftSalarySlipAction(slipId));
          }}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-red-50 hover:text-red-600 disabled:opacity-60"
          data-testid="delete-draft"
        >
          ✕
        </button>}
      </span>
    );
  }
  return (
    <button
      type="button"
      disabled={pending}
      aria-label={`${staffName}さんの下書きを削除`}
      onClick={() => {
        if (!confirm(`${staffName}さんの給料明細の下書きを削除します。よろしいですか？`)) return;
        startTransition(() => deleteDraftSalarySlipAction(slipId));
      }}
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-red-50 hover:text-red-600 disabled:opacity-60"
      data-testid="delete-draft"
    >
      ✕
    </button>
  );
}
