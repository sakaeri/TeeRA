"use client";

import Link from "next/link";
import { useTransition } from "react";
import { moveContractStartEarlierAction, moveContractEndLaterAction } from "@/app/company/contracts/actions";
import type { SalaryContractNotice } from "@/lib/domain/payroll";

const md = (ymd: string) => {
  const [, m, d] = ymd.split("-").map(Number);
  return `${m}/${d}`;
};

// 給料明細の上の案内：雇用契約まわりで勤務が入らない時に、理由と次にすることを出す
export function ContractNotice({ notice, staffName, staffUserId }: { notice: SalaryContractNotice; staffName: string; staffUserId: string }) {
  const [pending, startTransition] = useTransition();
  const contractsHref = `/company/roster?staff=${staffUserId}&tab=contracts`;
  const linkClass = "rounded-md border border-primary/40 bg-white px-2.5 py-1 font-semibold text-primary";
  return (
    <div className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900" data-testid="salary-contract-notice">
      {notice.kind === "pending" ? (
        <>
          <p>{staffName}さんの雇用契約書は、まだ同意待ちです。同意されると、勤務が自動で入ります。</p>
          <div className="mt-1.5">
            <Link href={contractsHref} className={linkClass}>
              契約書管理を開く
            </Link>
          </div>
        </>
      ) : notice.kind === "none" ? (
        <>
          <p>{staffName}さんの雇用契約書がまだないため、勤務が入っていません。雇用契約書を作ると、自動で入ります。</p>
          <div className="mt-1.5">
            <Link href={contractsHref} className={linkClass}>
              契約書を作る
            </Link>
          </div>
        </>
      ) : notice.kind === "monthly_ended" ? (
        <p>契約は{md(notice.contractEnd)}で終わっています。月給は満額で入れているので、日割りにする時は金額を直してください。</p>
      ) : notice.kind === "after_end" ? (
        <>
          <p>
            契約は{md(notice.contractEnd)}で終わっています。その後の
            {notice.firstDate === notice.lastDate ? md(notice.firstDate) : `${md(notice.firstDate)}〜${md(notice.lastDate)}`}
            の勤務（{notice.count}件）が、まだ入っていません。
          </p>
          <div className="mt-1.5 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                if (!confirm(`雇用契約の終了日を${md(notice.lastDate)}に直します。${staffName}さんにもお知らせが届きます。よろしいですか？`)) return;
                startTransition(() => moveContractEndLaterAction(notice.contractId, notice.lastDate));
              }}
              className="rounded-md bg-primary px-2.5 py-1 font-semibold text-primary-foreground disabled:opacity-60"
              data-testid="move-contract-end"
            >
              終了日を{md(notice.lastDate)}に直す
            </button>
            <Link href={contractsHref} className={linkClass}>
              新しい契約書を作る
            </Link>
          </div>
        </>
      ) : (
        <>
          <p>
            雇用契約の開始日は{md(notice.contractStart)}からです。
            {notice.firstDate === notice.lastDate ? md(notice.firstDate) : `${md(notice.firstDate)}〜${md(notice.lastDate)}`}
            の勤務（{notice.count}件）は、開始日より前のため、まだ入っていません。
          </p>
          <div className="mt-1.5 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                if (!confirm(`雇用契約の開始日を${md(notice.firstDate)}に直します。${staffName}さんにもお知らせが届きます。よろしいですか？`)) return;
                startTransition(() => moveContractStartEarlierAction(notice.contractId, notice.firstDate));
              }}
              className="rounded-md bg-primary px-2.5 py-1 font-semibold text-primary-foreground disabled:opacity-60"
              data-testid="move-contract-start"
            >
              開始日を{md(notice.firstDate)}に直す
            </button>
            <Link href={contractsHref} className={linkClass}>
              契約書管理を開く
            </Link>
          </div>
        </>
      )}
    </div>
  );
}
