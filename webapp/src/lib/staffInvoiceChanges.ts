import { sanitizeExpenses, type StaffInvoiceExpense } from "@/lib/staffInvoiceTotals";

// 差し戻した時点の請求書の中身。出し直した時に、何を変えたかを「合計：10,000円 → 12,000円」のように出す
export type StaffInvoiceSnapshot = {
  total: number;
  workCount: number;
  expenses: StaffInvoiceExpense[];
  note: string | null;
  issuerName: string | null;
  issuerAddress: string | null;
  registrationNumber: string | null;
};

export function staffInvoiceSnapshot(inv: {
  total: number;
  workLines: unknown;
  expenses: unknown;
  note: string | null;
  issuerName: string | null;
  issuerAddress: string | null;
  registrationNumber: string | null;
}): StaffInvoiceSnapshot {
  return {
    total: inv.total,
    workCount: Array.isArray(inv.workLines) ? inv.workLines.length : 0,
    expenses: sanitizeExpenses(inv.expenses),
    note: inv.note,
    issuerName: inv.issuerName,
    issuerAddress: inv.issuerAddress,
    registrationNumber: inv.registrationNumber,
  };
}

function parseSnapshot(raw: unknown): StaffInvoiceSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  return {
    total: Number(r.total) || 0,
    workCount: Number(r.workCount) || 0,
    expenses: sanitizeExpenses(r.expenses),
    note: str(r.note),
    issuerName: str(r.issuerName),
    issuerAddress: str(r.issuerAddress),
    registrationNumber: str(r.registrationNumber),
  };
}

const yen = (n: number) => `${n.toLocaleString()}円`;
const expenseText = (e: StaffInvoiceExpense) => `${e.label} ${yen(e.amount)}`;
const blank = (v: string | null) => v || "（なし）";

// 出し直した時の「何を変えたか」。差し戻した時点の中身が無い時（以前の差し戻し）は null
export function describeStaffInvoiceChanges(beforeRaw: unknown, after: StaffInvoiceSnapshot): string[] | null {
  const before = parseSnapshot(beforeRaw);
  if (!before) return null;
  const lines: string[] = [];
  if (before.issuerName !== after.issuerName) lines.push(`名前：${blank(before.issuerName)} → ${blank(after.issuerName)}`);
  if (before.issuerAddress !== after.issuerAddress) lines.push(`住所：${blank(before.issuerAddress)} → ${blank(after.issuerAddress)}`);
  if (before.registrationNumber !== after.registrationNumber) {
    lines.push(`登録番号：${blank(before.registrationNumber)} → ${blank(after.registrationNumber)}`);
  }
  if (before.workCount !== after.workCount) lines.push(`勤務の行：${before.workCount}件 → ${after.workCount}件`);
  // その他の項目は名前でくらべる（同じ名前で金額が変わったら「→」、無くなった・増えたものはそのまま出す）
  const beforeByLabel = new Map(before.expenses.map((e) => [e.label, e]));
  const afterLabels = new Set(after.expenses.map((e) => e.label));
  for (const e of after.expenses) {
    const prev = beforeByLabel.get(e.label);
    if (!prev) lines.push(`その他の項目を追加：${expenseText(e)}`);
    else if (prev.amount !== e.amount) lines.push(`${e.label}：${yen(prev.amount)} → ${yen(e.amount)}`);
  }
  for (const e of before.expenses) if (!afterLabels.has(e.label)) lines.push(`その他の項目を削除：${expenseText(e)}`);
  if ((before.note ?? "") !== (after.note ?? "")) lines.push(after.note ? `備考：${after.note}` : "備考を消しました");
  if (before.total !== after.total) lines.push(`合計：${yen(before.total)} → ${yen(after.total)}`);
  return lines;
}
