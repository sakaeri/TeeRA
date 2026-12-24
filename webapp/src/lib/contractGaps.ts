// 契約書に「未設定」のまま載ってしまう項目。スタッフに送る前に会社へ知らせる。
type ContractFields = {
  scheduleType: string | null;
  fixedWeekdays: number[];
  workStartTime: string | null;
  workEndTime: string | null;
  restNote: string | null;
  paymentClosingDay: string | null;
  paymentDay: string | null;
  contractPeriodType: string | null;
  contractEndDate: string | null;
};

export function contractGaps(t: ContractFields): string[] {
  const gaps: string[] = [];
  if (t.contractPeriodType === "FIXED_TERM" && !t.contractEndDate) gaps.push("契約の終了日");
  if (t.scheduleType !== "SHIFT") {
    if (t.fixedWeekdays.length === 0) gaps.push("勤務する曜日・休み");
    if (!t.workStartTime || !t.workEndTime) gaps.push("勤務時間");
  } else if (!t.restNote?.trim()) {
    gaps.push("休み");
  }
  if (!t.paymentClosingDay?.trim()) gaps.push("給料の締め日");
  if (!t.paymentDay?.trim()) gaps.push("給料の支払日");
  return gaps;
}

// 未設定の項目が残っている時だけ、そのまま送ってよいか確かめる（送るのは止めない）
export function confirmContractGaps(gaps: string[]): boolean {
  if (gaps.length === 0) return true;
  return window.confirm(`次の項目が未設定のまま、契約書に載ります。\n\n・${gaps.join("\n・")}\n\nこのまま進めますか？`);
}
