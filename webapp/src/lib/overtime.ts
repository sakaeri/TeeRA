// 残業：1日の実働が afterMinutes を超えた分を、時給◯円（hourly）か◯%増し（percent）で計算する。
// 時給の単価は「時給×(1+%)」、日給の単価は「日給÷(afterMinutes/60)×(1+%)」を残業の時給にする
export type OvertimeRule = { afterMinutes: number; percent: number | null; hourly: number | null };

export function overtimeRuleFrom(row: { overtimeAfterMinutes: number | null; overtimePercent: number | null; overtimeHourly: number | null } | null | undefined): OvertimeRule | null {
  if (!row || row.overtimeAfterMinutes == null || row.overtimeAfterMinutes <= 0) return null;
  if (row.overtimeHourly == null && row.overtimePercent == null) return null;
  return { afterMinutes: row.overtimeAfterMinutes, percent: row.overtimePercent, hourly: row.overtimeHourly };
}

export function overtimeHourlyRate(rule: OvertimeRule, wageType: "HOURLY" | "DAILY", rate: number): number {
  if (rule.hourly != null) return rule.hourly;
  const base = wageType === "HOURLY" ? rate : rate / (rule.afterMinutes / 60);
  return Math.round(base * (1 + (rule.percent ?? 0) / 100));
}

// 残業の分の時間（時間、小数2桁）。超えていなければ0
export function overtimeHours(rule: OvertimeRule, workedMinutes: number): number {
  const over = workedMinutes - rule.afterMinutes;
  return over > 0 ? Math.round((over / 60) * 100) / 100 : 0;
}

export function overtimeLabel(rule: OvertimeRule | null): string {
  if (!rule) return "残業なし";
  const h = rule.afterMinutes / 60;
  const after = Number.isInteger(h) ? `${h}時間` : `${Math.floor(h)}時間${rule.afterMinutes % 60}分`;
  return `${after}を超えた分は${rule.hourly != null ? `時給${rule.hourly.toLocaleString()}円` : `${rule.percent}%増し`}`;
}
