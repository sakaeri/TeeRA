"use client";

import { useState, useTransition } from "react";
import { formatQuantity, isQuantityUnit, QUANTITY_UNIT_LABEL } from "@/lib/quantityUnit";
import { invoiceLayoutGroups, isEmptyInvoiceRow } from "@/lib/invoiceLineGrouping";
import { deleteLineAction, setInvoiceLineOrderAction, updateLineAction } from "@/app/company/invoices/actions";

type Line = {
  id: string;
  shiftId: string | null;
  staffName: string;
  description: string;
  hours: number;
  unit: string | null;
  rate: number;
  amount: number;
  taxRatePercent: number;
};

// 請求書の明細を、PDFと同じ行・同じ順で並べる。
// ・▲▼で行の順番を変える（押すたびに保存。翌月の請求書にも引き継ぐ）
// ・まとめた行を押すと、中の勤務を1件ずつ直せる。手で追加した行（交通費など）はその場で直せる
export function InvoiceLineGroups({
  invoiceId,
  lines,
  layout,
  initialOrder,
  editable,
}: {
  invoiceId: string;
  lines: Line[];
  layout: "TASK" | "STAFF_TASK";
  initialOrder: string[];
  editable: boolean;
}) {
  const [order, setOrder] = useState(initialOrder);
  const [openKeys, setOpenKeys] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const groups = invoiceLayoutGroups(lines, layout, order);

  function move(index: number, delta: number) {
    const to = index + delta;
    if (to < 0 || to >= groups.length) return;
    const keys = groups.map((g) => g.row.orderKey);
    [keys[index], keys[to]] = [keys[to], keys[index]];
    setOrder(keys);
    setError(null);
    startTransition(async () => {
      try {
        await setInvoiceLineOrderAction(invoiceId, keys);
      } catch {
        setError("順番を保存できませんでした。画面を開き直してください");
      }
    });
  }

  function toggle(key: string) {
    setOpenKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  if (groups.length === 0) {
    return <p className="py-4 text-center text-sm text-muted">対象のシフトがありません。</p>;
  }

  return (
    <div className="flex flex-col gap-2" data-testid="invoice-line-groups">
      {error ? <p className="text-xs text-red-600">{error}</p> : null}
      {groups.map(({ row, members }, i) => {
        const custom = members.length === 1 && !members[0].shiftId;
        const open = openKeys.has(row.orderKey);
        const empty = isEmptyInvoiceRow(row);
        return (
          <div key={row.orderKey} className="rounded-xl border border-border bg-white" data-testid="invoice-line-group">
            <div className="flex items-stretch gap-1">
              {editable ? (
                <div className="flex shrink-0 flex-col justify-center border-r border-border/60 px-1">
                  <button
                    type="button"
                    aria-label="上へ"
                    disabled={i === 0}
                    onClick={() => move(i, -1)}
                    className="rounded px-1.5 py-0.5 text-xs text-primary hover:bg-primary/10 disabled:opacity-20"
                  >
                    ▲
                  </button>
                  <button
                    type="button"
                    aria-label="下へ"
                    disabled={i === groups.length - 1}
                    onClick={() => move(i, 1)}
                    className="rounded px-1.5 py-0.5 text-xs text-primary hover:bg-primary/10 disabled:opacity-20"
                  >
                    ▼
                  </button>
                </div>
              ) : null}
              {custom ? (
                <div className="min-w-0 flex-1 px-2 py-2">
                  {/* 入力欄は明細の行ごと（id）に作る。並びが変わっても、別の人の数字が残らないように */}
                  <LineFields key={members[0].id} line={members[0]} editable={editable} label={`${row.staffName ? `${row.staffName} / ` : ""}${row.description}`} />
                  {empty ? <p className="mt-1 text-xs text-muted">数量・金額が0なので、PDFには載りません</p> : null}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => toggle(row.orderKey)}
                  aria-expanded={open}
                  className="flex min-w-0 flex-1 items-center gap-2 px-2 py-2 text-left"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold" data-testid="invoice-line-group-label">
                      {row.description}
                    </span>
                    <span className="block text-xs text-muted">
                      {formatQuantity(row.hours, null)}
                      {isQuantityUnit(row.unit) ? QUANTITY_UNIT_LABEL[row.unit] : ""} × {row.rate.toLocaleString()}円（税
                      {row.taxRatePercent === 0 ? "なし" : `${row.taxRatePercent}%`}）・{members.length}件
                    </span>
                  </span>
                  <span className="shrink-0 text-sm font-semibold">{row.amount.toLocaleString()}円</span>
                  <span className="shrink-0 text-xs text-muted">{open ? "▲閉じる" : "▼1件ずつ"}</span>
                </button>
              )}
            </div>
            {!custom && open ? (
              <ul className="border-t border-border/60 bg-gray-50 px-3 py-2">
                {members.map((l) => (
                  <li key={l.id} className="border-b border-border/40 py-2 last:border-b-0">
                    <LineFields line={l} editable={editable} label={`${l.staffName ? `${l.staffName} / ` : ""}${l.description}`} />
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

// 明細1件の数量・単価・税率・金額と✕（下書きの時だけ直せる）
function LineFields({ line: l, editable, label }: { line: Line; editable: boolean; label: string }) {
  const [, startTransition] = useTransition();
  return (
    <div className="flex flex-col gap-1 text-sm">
      <div className="flex items-start justify-between gap-2">
        <span className="min-w-0 break-words">{label}</span>
        {editable ? (
          <button
            type="button"
            title="この明細を消す"
            onClick={() => startTransition(() => deleteLineAction(l.id))}
            className="shrink-0 px-1 text-xs text-red-600"
          >
            ✕
          </button>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        <label className="flex items-center gap-1">
          数量
          {editable ? (
            <input
              type="number"
              defaultValue={l.hours}
              onBlur={(e) => startTransition(() => updateLineAction(l.id, { hours: Number(e.target.value) }))}
              className="w-16 rounded border border-border px-1 py-0.5 text-sm text-foreground"
            />
          ) : (
            <span className="text-foreground">{formatQuantity(l.hours, null)}</span>
          )}
          {isQuantityUnit(l.unit) ? <span>{QUANTITY_UNIT_LABEL[l.unit]}</span> : null}
        </label>
        <label className="flex items-center gap-1">
          単価
          {editable ? (
            <input
              type="number"
              defaultValue={l.rate}
              onBlur={(e) => startTransition(() => updateLineAction(l.id, { rate: Number(e.target.value) }))}
              className="w-20 rounded border border-border px-1 py-0.5 text-sm text-foreground"
            />
          ) : (
            <span className="text-foreground">{l.rate.toLocaleString()}円</span>
          )}
        </label>
        <label className="flex items-center gap-1">
          税率
          {editable ? (
            <select
              defaultValue={l.taxRatePercent}
              onChange={(e) => startTransition(() => updateLineAction(l.id, { taxRatePercent: Number(e.target.value) }))}
              className="rounded border border-border px-1 py-0.5 text-sm text-foreground"
            >
              <option value={10}>10%</option>
              <option value={8}>8%</option>
              <option value={0}>なし</option>
            </select>
          ) : (
            <span className="text-foreground">{l.taxRatePercent === 0 ? "なし" : `${l.taxRatePercent}%`}</span>
          )}
        </label>
        <span className="ml-auto text-sm font-semibold text-foreground">{l.amount.toLocaleString()}円</span>
      </div>
    </div>
  );
}
