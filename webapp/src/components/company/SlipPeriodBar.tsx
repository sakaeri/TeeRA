"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { InfoPopupButton } from "@/components/InfoPopupButton";
import { createNextSalarySlipAction, setSalarySlipPeriodEndAction } from "@/app/company/payroll/actions";

const md = (ymd: string) => `${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8, 10))}`;

function nextDay(ymd: string) {
  const d = new Date(`${ymd}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

// 業務委託の人の支払明細の対象期間。週払いなどで「◯日まで」を選ぶと、それより後の勤務は次の明細に回す。
// スタッフに確認を依頼した（発行した）後は「＋次の分を作る」で、残りの勤務の明細を作る
export function SlipPeriodBar({
  slipId,
  sequence,
  firstDay,
  lastDay,
  monthLastDay,
  editable,
  canCreateNext,
}: {
  slipId: string;
  sequence: number;
  firstDay: string;
  lastDay: string;
  monthLastDay: string;
  editable: boolean;
  canCreateNext: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-lg bg-sky-50 px-3 py-2 text-xs text-sky-900" data-testid="slip-period">
      {sequence > 1 ? <span className="font-semibold">{sequence}枚目</span> : null}
      <span className="flex items-center gap-1">
        対象期間：{md(firstDay)}〜
        {editable ? (
          <>
            <input
              type="date"
              value={lastDay}
              min={firstDay}
              max={monthLastDay}
              disabled={pending}
              aria-label="対象期間の最後の日"
              data-testid="slip-period-end"
              onChange={(e) => {
                const v = e.target.value;
                if (!v) return;
                startTransition(async () => {
                  await setSalarySlipPeriodEndAction(slipId, v === monthLastDay ? null : v);
                  router.refresh();
                });
              }}
              className="rounded border border-sky-200 bg-white px-1.5 py-0.5 text-xs text-foreground disabled:opacity-60"
            />
            まで
          </>
        ) : (
          md(lastDay)
        )}
      </span>
      {editable ? (
        <InfoPopupButton title="対象期間">
          週払いなどで途中の日までの分を先に払う時は、最後の日を選んでください。それより後の勤務は、スタッフに確認を依頼した後の「＋次の分を作る」で次の明細に入ります。
        </InfoPopupButton>
      ) : null}
      {canCreateNext ? (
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
      ) : null}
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
