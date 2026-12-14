"use client";

import { useId } from "react";
import type { OvertimeRule } from "@/lib/overtime";

// 業務内容の単価の「残業」。なし／あり（◯時間を超えた分を、◯%増し か 時給◯円）。
// 単価の「変更」の画面の中で、ほかの項目と一緒に保存する（入力中の値は OvertimeDraft で持つ）
export type OvertimeDraft = { enabled: boolean; afterHours: string; kind: "percent" | "hourly"; value: string };

export function overtimeDraft(rule: OvertimeRule | null): OvertimeDraft {
  return {
    enabled: Boolean(rule),
    afterHours: rule ? String(rule.afterMinutes / 60) : "8",
    kind: rule?.hourly != null ? "hourly" : "percent",
    value: rule ? String(rule.hourly ?? rule.percent ?? "") : "25",
  };
}

// 入力から残業の決まりを作る。valid=false なら保存できない。changed は今の決まりと違うか
export function overtimeFromDraft(d: OvertimeDraft, current: OvertimeRule | null): { valid: boolean; rule: OvertimeRule | null; changed: boolean } {
  const minutes = Math.round(Number(d.afterHours) * 60);
  const num = Math.round(Number(d.value));
  const valid = !d.enabled || (minutes > 0 && minutes <= 24 * 60 && num > 0);
  const rule = d.enabled ? { afterMinutes: minutes, percent: d.kind === "percent" ? num : null, hourly: d.kind === "hourly" ? num : null } : null;
  const key = (r: OvertimeRule | null) => (r ? `${r.afterMinutes}|${r.percent ?? ""}|${r.hourly ?? ""}` : "none");
  return { valid, rule, changed: valid && key(rule) !== key(current) };
}

export function OvertimeFields({
  draft,
  onChange,
  employeeNote = false,
}: {
  draft: OvertimeDraft;
  onChange: (d: OvertimeDraft) => void;
  // スタッフの単価：雇用のスタッフについての注意を出す
  employeeNote?: boolean;
}) {
  // 同じ画面で複数の業務内容の残業を開いても、選択がまざらないように
  const radioName = useId();
  const { enabled, afterHours, kind, value } = draft;
  const set = (patch: Partial<OvertimeDraft>) => onChange({ ...draft, ...patch });
  const minutes = Math.round(Number(afterHours) * 60);
  const num = Math.round(Number(value));
  const lowForEmployee = enabled && (minutes > 8 * 60 || (kind === "percent" && num < 25));
  const pill = (active: boolean) =>
    `flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 font-semibold transition-colors ${
      active ? "border-primary bg-primary/10 text-primary" : "border-border bg-white text-muted hover:border-primary/40"
    }`;
  const field = "h-8 rounded-lg border border-border bg-white px-2 text-sm text-foreground";
  return (
    <div className="flex flex-col gap-2 text-xs" data-testid="rate-overtime-form">
      <div className="flex gap-2">
        <label className={pill(!enabled)}>
          <input type="radio" name={radioName} checked={!enabled} onChange={() => set({ enabled: false })} className="accent-primary" />
          残業なし
        </label>
        <label className={pill(enabled)}>
          <input type="radio" name={radioName} checked={enabled} onChange={() => set({ enabled: true })} className="accent-primary" />
          残業あり
        </label>
      </div>
      {enabled ? (
        <>
          <div className="flex flex-wrap items-center gap-1.5">
            <span>1日</span>
            <input
              type="number"
              step="0.25"
              min="0.25"
              value={afterHours}
              onChange={(e) => set({ afterHours: e.target.value })}
              aria-label="残業になる時間"
              className={`${field} w-16 text-right`}
            />
            <span>時間を超えた分は</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <select value={kind} onChange={(e) => set({ kind: e.target.value as "percent" | "hourly" })} aria-label="残業の計算" className={field}>
              <option value="percent">割増（%）</option>
              <option value="hourly">時給（円）</option>
            </select>
            <input
              type="number"
              min="1"
              value={value}
              onChange={(e) => set({ value: e.target.value })}
              aria-label={kind === "percent" ? "残業の割増（%）" : "残業の時給"}
              className={`${field} w-20 text-right`}
            />
            <span>{kind === "percent" ? "%増し" : "円"}</span>
          </div>
        </>
      ) : null}
      {employeeNote && lowForEmployee ? (
        <p className="text-amber-700">雇用のスタッフは、1日8時間を超えた分に25%以上の割増が必要です（労働基準法）。業務委託の人なら契約どおりで大丈夫です。</p>
      ) : null}
    </div>
  );
}
