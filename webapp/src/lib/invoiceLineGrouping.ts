// 請求書PDFの明細を「業務×単価×税率」ごとに1行にまとめる。
// シフト由来の行（shiftIdあり）だけをまとめ、手で追加した行（交通費など）は1行ずつのまま。
// 金額は元の行の金額を足すだけ（計算し直さない）なので、合計は1件ずつの時と必ず一致する。

export type GroupableInvoiceLine = {
  shiftId?: string | null;
  staffName: string;
  description: string;
  hours: number;
  // 数量の単位（HOUR/DAY/COUNT）。まとめる時は単位が同じ行だけをまとめる
  unit?: string | null;
  rate: number;
  amount: number;
  taxRatePercent: number;
};

// 「2026-10-03 勤務（キャディ）（土日祝）」→「キャディ（土日祝）」
// 「2026-10-03 キャンセル料（キャディ）」→「キャンセル料（キャディ）」
export function groupLabel(description: string) {
  const withoutDate = description.replace(/^\d{4}-\d{2}-\d{2}\s+/, "");
  return withoutDate.replace(/^勤務（(.+?)）/, "$1");
}

// PDFの明細の載せ方：業務×単価ごと／スタッフ×業務×単価ごと／1件ずつ（以前に発行したもの）
export type InvoiceLineLayout = "TASK" | "STAFF_TASK" | "DETAIL";

// PDFに載る1行。orderKeyは手で並べ替えた順を覚えておくための目印（月が変わっても同じ行なら同じ目印）。
// DBのJSONに保存するので、\u0000を含まないようJSONの配列を文字列にしたものを使う
export type InvoiceLayoutRow = GroupableInvoiceLine & { orderKey: string };

export function layoutInvoiceLines<T extends GroupableInvoiceLine>(lines: T[], layout: InvoiceLineLayout, lineOrder?: unknown): InvoiceLayoutRow[] {
  if (layout === "DETAIL") return lines.map((l, i) => ({ ...l, orderKey: `detail:${i}` }));
  return applyLineOrder(groupInvoiceLines(lines, { byStaff: layout === "STAFF_TASK" }), lineOrder);
}

// 保存した並び順（目印の配列）どおりに並べる。並び順に無い行（その月に新しく出てきた行）は、元の順で後ろに付ける
export function applyLineOrder<R extends { orderKey: string }>(rows: R[], lineOrder: unknown): R[] {
  const order = Array.isArray(lineOrder) ? lineOrder.filter((k): k is string => typeof k === "string") : [];
  if (order.length === 0) return rows;
  const index = new Map(order.map((k, i) => [k, i] as const));
  const known = rows.filter((r) => index.has(r.orderKey)).sort((a, b) => index.get(a.orderKey)! - index.get(b.orderKey)!);
  return [...known, ...rows.filter((r) => !index.has(r.orderKey))];
}

// byStaff=trueなら「スタッフ ／ 業務」ごとにまとめ、スタッフ名順に並べる
export function groupInvoiceLines<T extends GroupableInvoiceLine>(lines: T[], options: { byStaff?: boolean } = {}): InvoiceLayoutRow[] {
  const byStaff = options.byStaff ?? false;
  type Row = InvoiceLayoutRow & { count: number; grouped: boolean };
  const result: Row[] = [];
  const byKey = new Map<string, Row>();
  // 手で追加した行は「内容」で見分ける（翌月に引き継いだ行も同じ目印になる）。同じ内容が何行もあれば何番目か
  const customSeen = new Map<string, number>();
  for (const l of lines) {
    if (!l.shiftId) {
      const n = customSeen.get(l.description) ?? 0;
      customSeen.set(l.description, n + 1);
      result.push({ ...l, orderKey: JSON.stringify(["custom", l.description, n]), count: 1, grouped: false });
      continue;
    }
    const taskLabel = groupLabel(l.description);
    const label = byStaff && l.staffName ? `${l.staffName} ／ ${taskLabel}` : taskLabel;
    const key = `${byStaff ? l.staffName : ""}\u0000${taskLabel}\u0000${l.rate}\u0000${l.taxRatePercent}\u0000${l.unit ?? ""}`;
    const existing = byKey.get(key);
    if (existing) {
      existing.hours += l.hours;
      existing.amount += l.amount;
      existing.count += 1;
      continue;
    }
    const group = { orderKey: JSON.stringify(["group", byStaff ? l.staffName : "", taskLabel, l.rate, l.taxRatePercent, l.unit ?? ""]), shiftId: null, staffName: byStaff ? l.staffName : "", description: label, hours: l.hours, unit: l.unit ?? null, rate: l.rate, amount: l.amount, taxRatePercent: l.taxRatePercent, count: 1, grouped: true };
    byKey.set(key, group);
    result.push(group);
  }
  // 業務の行を先に、手で追加した行（交通費など）をその後に並べる
  const groupedRows = result.filter((r) => r.grouped);
  // スタッフごとのときは、同じ人の業務が続けて並ぶようにスタッフ名順（同じ人の中は元の順）
  if (byStaff) groupedRows.sort((a, b) => a.staffName.localeCompare(b.staffName, "ja"));
  const ordered = [...groupedRows, ...result.filter((r) => !r.grouped)];
  return ordered.map(({ count, grouped, ...g }) => {
    if (!grouped) return g;
    // スタッフ名は内容の欄に入れたので、PDFで二重に出さない
    g.staffName = "";
    void count;
    // 何件分かは2ページ目の実績表でわかるので、内容の欄には添えない
    return { ...g, hours: Math.round(g.hours * 100) / 100 };
  });
}

// 発行時のスナップショットから載せ方を読む。lineLayoutが無い以前の発行分は、
// groupLinesByTask=trueなら業務ごと、それ以外（未設定・false＝当時の「1件ずつ」）は1件ずつ。
export function invoiceLineLayoutFromSnapshot(snap: Record<string, unknown>): InvoiceLineLayout {
  const layout = snap.lineLayout;
  if (layout === "TASK" || layout === "STAFF_TASK" || layout === "DETAIL") return layout;
  return snap.groupLinesByTask === true ? "TASK" : "DETAIL";
}
