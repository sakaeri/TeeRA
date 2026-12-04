// 年度（決算期）。年度初めの月は会社ごとに決める（1＝1月〜12月、4＝4月〜翌3月）。
// 年度は始まる年で呼ぶ（4月始まりの「2026年度」は 2026-04〜2027-03）

export function normalizeFiscalStartMonth(value: unknown): number {
  const n = Math.trunc(Number(value));
  return n >= 1 && n <= 12 ? n : 1;
}

// その年度の12か月（"YYYY-MM"）
export function fiscalYearMonths(year: number, startMonth: number): string[] {
  return Array.from({ length: 12 }, (_, i) => {
    const m = startMonth - 1 + i;
    return `${year + Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, "0")}`;
  });
}

// その月が入る年度
export function fiscalYearOf(month: string, startMonth: number): number {
  const y = Number(month.slice(0, 4));
  return Number(month.slice(5, 7)) >= startMonth ? y : y - 1;
}

export function fiscalYearLabel(year: number, startMonth: number): string {
  return startMonth === 1 ? `${year}年` : `${year}年度`;
}

// 「2026年4月〜2027年3月」（1月始まりなら null）
export function fiscalYearRangeLabel(year: number, startMonth: number): string | null {
  if (startMonth === 1) return null;
  const months = fiscalYearMonths(year, startMonth);
  const fmt = (m: string) => `${Number(m.slice(0, 4))}年${Number(m.slice(5, 7))}月`;
  return `${fmt(months[0])}〜${fmt(months[11])}`;
}
