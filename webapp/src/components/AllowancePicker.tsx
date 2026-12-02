"use client";

import { useState } from "react";
import { allowanceAppliesTo } from "@/lib/allowanceScope";

// 勤務に付ける手当を選ぶ欄（帯同手当・チップなど）。決まった金額の手当はチェックだけ、
// 毎回入れる手当はチェックすると金額の欄が出る。会社・スタッフの両方の画面で使う。

export type AllowanceOption = {
  id: string;
  name: string;
  amountType: "FIXED" | "VARIABLE";
  staffAmount: number | null;
  // 給料から引くもの（食堂の利用など）
  isDeduction?: boolean;
  // 使う勤務先・対象のスタッフ（空・なし＝すべて）
  workplaceKeys?: string[];
  staffUserIds?: string[];
};

// 選んだ手当（キー＝手当のID、値＝毎回入れる手当の金額。決まった金額の手当は空文字）
export type AllowanceSelection = Record<string, string>;

export function selectionToItems(selection: AllowanceSelection) {
  return Object.entries(selection).map(([allowanceId, amount]) => ({ allowanceId, amount: amount ? Number(amount) : null }));
}

export function selectionFromAllowances(list: { allowanceId: string; amount: number }[], options: AllowanceOption[]): AllowanceSelection {
  const variable = new Set(options.filter((o) => o.amountType === "VARIABLE").map((o) => o.id));
  return Object.fromEntries(list.map((a) => [a.allowanceId, variable.has(a.allowanceId) ? String(a.amount) : ""]));
}

// 毎回入れる手当で、金額が入っていないものの名前（保存する前に知らせる）
export function missingAmounts(selection: AllowanceSelection, options: AllowanceOption[]) {
  return options.filter((o) => o.amountType === "VARIABLE" && o.id in selection && !(Number(selection[o.id]) > 0)).map((o) => o.name);
}

// context（勤務先・スタッフ）を渡すと、その勤務で使える手当を上に出し、ほかの手当は「ほかの手当」に畳む（会社の画面）。
// 渡さなければ全部をそのまま出す（スタッフの画面は、使える手当だけを渡している）
export function AllowancePicker({
  options,
  value,
  onChange,
  context,
}: {
  options: AllowanceOption[];
  value: AllowanceSelection;
  onChange: (next: AllowanceSelection) => void;
  context?: { companyRelationshipId: string | null | undefined; staffUserId?: string | null };
}) {
  const [showOthers, setShowOthers] = useState(false);
  if (options.length === 0) return null;
  if (!context) return <AllowanceList options={options} value={value} onChange={onChange} />;
  const main = options.filter((o) => o.id in value || allowanceAppliesTo(o, context));
  const others = options.filter((o) => !main.includes(o));
  return (
    <div className="flex flex-col gap-1.5" data-testid="allowance-picker-scoped">
      {main.length > 0 ? (
        <AllowanceList options={main} value={value} onChange={onChange} />
      ) : (
        <p className="text-xs text-muted">この勤務先・スタッフで使う手当はありません。</p>
      )}
      {others.length > 0 ? (
        <div className="text-xs">
          <button type="button" onClick={() => setShowOthers((v) => !v)} className="text-muted underline" data-testid="allowance-others-toggle">
            {showOthers ? "▲ ほかの手当を閉じる" : `▼ ほかの手当（${others.length}）`}
          </button>
          {showOthers ? (
            <div className="mt-1.5 rounded-lg bg-background px-2 py-2">
              <AllowanceList options={others} value={value} onChange={onChange} />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function AllowanceList({
  options,
  value,
  onChange,
}: {
  options: AllowanceOption[];
  value: AllowanceSelection;
  onChange: (next: AllowanceSelection) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5 text-sm" data-testid="allowance-picker">
      {options.map((o) => {
        const checked = o.id in value;
        return (
          <div key={o.id} className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={checked}
                onChange={(e) => {
                  const next = { ...value };
                  if (e.target.checked) next[o.id] = "";
                  else delete next[o.id];
                  onChange(next);
                }}
                className="h-4 w-4 accent-primary"
                aria-label={o.name}
              />
              <span>
                {o.name}
                {o.amountType === "FIXED" && o.staffAmount != null ? (
                  <span className="ml-1 text-xs text-muted">
                    {o.isDeduction ? "−" : ""}
                    {o.staffAmount.toLocaleString()}円
                  </span>
                ) : null}
                {o.isDeduction ? (
                  <span className="ml-1 rounded bg-rose-50 px-1 text-[10px] text-rose-700" data-testid="allowance-deduction-tag">
                    給料から引く
                  </span>
                ) : null}
              </span>
            </label>
            {checked && o.amountType === "VARIABLE" ? (
              <input
                type="number"
                min="1"
                inputMode="numeric"
                value={value[o.id]}
                onChange={(e) => onChange({ ...value, [o.id]: e.target.value })}
                placeholder="金額（円）"
                aria-label={`${o.name}の金額`}
                className="w-28 rounded-lg border border-border px-2 py-1 text-sm"
              />
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
