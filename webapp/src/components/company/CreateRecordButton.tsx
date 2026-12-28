"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createNextSalarySlipAction } from "@/app/company/payroll/actions";

export type CreateRecordOption = {
  id: string;
  name: string;
  // この月に既にある時：札（「下書き」など）と、開く先
  existing?: { chip: string; href: string };
  // 週払いで次の分を作れる時：いちばん後の明細と、始まりの日（「12/8」）
  next?: { slipId: string; fromLabel: string };
};

// 月送りナビと作成対象（スタッフ/依頼主）選択を分離したことに伴い、
// 「＋新しく作成」→ポップアップで対象を選択→明細編集画面へ、という
// 導線を給与計算・請求書の両ページで共通化した部品。件数が多い会社でも
// 選びやすいよう、名前で絞り込む検索欄付きのリストにしている。
// この月に既にある対象も、名前が見つからず迷わないよう下に並べ、
// 選ぶと次の分を作る（週払い）か、今ある明細を開く。
export function CreateRecordButton({
  basePath,
  targetMonth,
  paramName,
  label,
  options,
}: {
  basePath: string;
  targetMonth: string;
  paramName: string;
  label: string;
  options: CreateRecordOption[];
}) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("");
  const [query, setQuery] = useState("");
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  // まだ無い人 → 次の分を作れる人 → もうある人
  const order = (o: CreateRecordOption) => (o.next ? 1 : o.existing ? 2 : 0);
  const filteredOptions = options
    .filter((o) => o.name.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => order(a) - order(b));
  const chosen = options.find((o) => o.id === selected);

  function close() {
    setOpen(false);
    setSelected("");
    setQuery("");
  }

  function handleCreate() {
    if (!chosen) return;
    const { next, existing } = chosen;
    if (next) {
      startTransition(async () => {
        const r = await createNextSalarySlipAction(next.slipId);
        router.push(`${basePath}?month=${r.targetMonth}&staff=${r.staffUserId}&seq=${r.sequence}`);
      });
      return;
    }
    if (existing) {
      router.push(existing.href);
      return;
    }
    const params = new URLSearchParams({ month: targetMonth, [paramName]: selected });
    router.push(`${basePath}?${params.toString()}`);
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
      >
        ＋新しく作成
      </button>
      {open ? (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/30 p-4" onClick={close}>
          <div className="max-h-popup w-full overflow-y-auto max-w-sm rounded-2xl bg-white p-6 shadow-lg" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <h3 className="font-serif-jp text-lg font-bold text-primary">{label}を選択してください</h3>
              <button type="button" onClick={close} className="text-muted">
                ✕
              </button>
            </div>
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`${label}名で検索`}
              className="mb-2 w-full rounded-lg border border-border px-3 py-2 text-sm"
            />
            <div className="mb-4 max-h-64 overflow-y-auto rounded-lg border border-border">
              {filteredOptions.length === 0 ? (
                <p className="px-3 py-3 text-sm text-muted">見つかりません。</p>
              ) : (
                filteredOptions.map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    onClick={() => setSelected(o.id)}
                    className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-background ${
                      selected === o.id ? "bg-primary/10 font-semibold text-primary" : ""
                    }`}
                  >
                    <span className="min-w-0 flex-1 truncate">{o.name}</span>
                    {o.next ? (
                      <span className="shrink-0 rounded-full bg-accent/25 px-2 py-0.5 text-[11px] font-semibold text-primary">次の分 {o.next.fromLabel}〜</span>
                    ) : o.existing ? (
                      <span className="shrink-0 rounded-full bg-background px-2 py-0.5 text-[11px] font-normal text-muted">{o.existing.chip}</span>
                    ) : null}
                  </button>
                ))
              )}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={close}
                className="rounded-lg px-4 py-2 text-sm text-muted hover:bg-background"
              >
                キャンセル
              </button>
              <button
                type="button"
                onClick={handleCreate}
                disabled={!chosen || pending}
                className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-40"
              >
                {chosen?.next ? "次の分を作る" : chosen?.existing ? "開く" : "作成へ進む"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
