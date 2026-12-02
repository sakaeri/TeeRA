"use client";

import { useId, useState, useTransition } from "react";
import { overtimeLabel, type OvertimeRule } from "@/lib/overtime";

// 業務内容の単価の「残業」。なし／あり（◯時間を超えた分を、◯%増し か 時給◯円）
export function RateOvertimeEditor({
  rule,
  employeeNote = false,
  onSave,
}: {
  rule: OvertimeRule | null;
  // スタッフの単価：雇用のスタッフについての注意を出す
  employeeNote?: boolean;
  onSave: (rule: OvertimeRule | null) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [enabled, setEnabled] = useState(Boolean(rule));
  const [afterHours, setAfterHours] = useState(rule ? String(rule.afterMinutes / 60) : "8");
  const [kind, setKind] = useState<"percent" | "hourly">(rule?.hourly != null ? "hourly" : "percent");
  const [value, setValue] = useState(rule ? String(rule.hourly ?? rule.percent ?? "") : "25");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  // 同じ画面で複数の業務内容の残業を開いても、選択がまざらないように
  const radioName = useId();

  if (!editing) {
    return (
      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted" data-testid="rate-overtime">
        <span>残業：{overtimeLabel(rule)}</span>
        <button type="button" onClick={() => setEditing(true)} className="text-primary underline">
          変える
        </button>
      </div>
    );
  }

  const minutes = Math.round(Number(afterHours) * 60);
  const num = Math.round(Number(value));
  const valid = !enabled || (minutes > 0 && minutes <= 24 * 60 && num > 0);
  const lowForEmployee = enabled && (minutes > 8 * 60 || (kind === "percent" && num < 25));
  const pill = (active: boolean) =>
    `flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 font-semibold transition-colors ${
      active ? "border-primary bg-primary/10 text-primary" : "border-border bg-white text-muted hover:border-primary/40"
    }`;
  const field = "h-8 rounded-lg border border-border bg-white px-2 text-sm text-foreground";
  return (
    <div className="mt-2 flex flex-col gap-3 rounded-xl border border-border bg-background/60 p-3 text-xs" data-testid="rate-overtime-form">
      <div className="flex items-center gap-3">
        <span className="w-16 shrink-0 font-semibold text-foreground">残業</span>
        <div className="flex gap-2">
          <label className={pill(!enabled)}>
            <input type="radio" name={radioName} checked={!enabled} onChange={() => setEnabled(false)} className="accent-primary" />
            残業なし
          </label>
          <label className={pill(enabled)}>
            <input type="radio" name={radioName} checked={enabled} onChange={() => setEnabled(true)} className="accent-primary" />
            残業あり
          </label>
        </div>
      </div>
      {enabled ? (
        <>
          <div className="flex items-center gap-3">
            <span className="w-16 shrink-0 text-muted">残業になる</span>
            <div className="flex flex-wrap items-center gap-1.5">
              <span>1日</span>
              <input
                type="number"
                step="0.25"
                min="0.25"
                value={afterHours}
                onChange={(e) => setAfterHours(e.target.value)}
                aria-label="残業になる時間"
                className={`${field} w-16 text-right`}
              />
              <span>時間を超えた分</span>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className="w-16 shrink-0 text-muted">計算</span>
            <div className="flex flex-wrap items-center gap-1.5">
              <select value={kind} onChange={(e) => setKind(e.target.value as "percent" | "hourly")} aria-label="残業の計算" className={field}>
                <option value="percent">割増（%）</option>
                <option value="hourly">時給（円）</option>
              </select>
              <input
                type="number"
                min="1"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                aria-label={kind === "percent" ? "残業の割増（%）" : "残業の時給"}
                className={`${field} w-20 text-right`}
              />
              <span>{kind === "percent" ? "%増し" : "円"}</span>
            </div>
          </div>
        </>
      ) : null}
      {employeeNote && lowForEmployee ? (
        <p className="text-amber-700">雇用のスタッフは、1日8時間を超えた分に25%以上の割増が必要です（労働基準法）。業務委託の人なら契約どおりで大丈夫です。</p>
      ) : null}
      {error ? <p className="text-red-600">{error}</p> : null}
      <div className="flex gap-2 border-t border-border/60 pt-3">
        <button
          type="button"
          disabled={pending || !valid}
          onClick={() =>
            startTransition(async () => {
              try {
                await onSave(enabled ? { afterMinutes: minutes, percent: kind === "percent" ? num : null, hourly: kind === "hourly" ? num : null } : null);
                setEditing(false);
              } catch {
                setError("保存できませんでした");
              }
            })
          }
          className="rounded-lg bg-primary px-4 py-1.5 font-semibold text-primary-foreground disabled:opacity-50"
        >
          保存
        </button>
        <button type="button" onClick={() => setEditing(false)} className="rounded-lg border border-border bg-white px-4 py-1.5 font-semibold text-muted hover:text-foreground">
          やめる
        </button>
      </div>
    </div>
  );
}
