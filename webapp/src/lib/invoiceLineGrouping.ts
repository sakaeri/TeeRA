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
  return invoiceLayoutGroups(lines, layout, lineOrder).map((g) => g.row);
}

// PDFの1行と、その行にまとめた元の明細。請求書の入力画面で、PDFと同じ並びで見せて直すのに使う
export function invoiceLayoutGroups<T extends GroupableInvoiceLine>(
  lines: T[],
  layout: Exclude<InvoiceLineLayout, "DETAIL">,
  lineOrder?: unknown,
): { row: InvoiceLayoutRow; members: T[] }[] {
  return applyLineOrder(groupInvoiceLinesWithMembers(lines, { byStaff: layout === "STAFF_TASK" }), lineOrder);
}

// 数量も金額も0の行（前の月から引き継いだまま使わなかった交通費など）。PDFには載せない
export function isEmptyInvoiceRow(row: { hours: number; amount: number }) {
  return row.hours === 0 && row.amount === 0;
}

// 保存した並び順（目印の配列）どおりに並べる。並び順に無い行（その月に新しく出てきた行）は、元の順で後ろに付ける
export function applyLineOrder<R extends { orderKey: string } | { row: { orderKey: string } }>(rows: R[], lineOrder: unknown): R[] {
  const order = Array.isArray(lineOrder) ? lineOrder.filter((k): k is string => typeof k === "string") : [];
  if (order.length === 0) return rows;
  const keyOf = (r: R) => ("row" in r ? r.row.orderKey : r.orderKey);
  const index = new Map(order.map((k, i) => [k, i] as const));
  const known = rows.filter((r) => index.has(keyOf(r))).sort((a, b) => index.get(keyOf(a))! - index.get(keyOf(b))!);
  return [...known, ...rows.filter((r) => !index.has(keyOf(r)))];
}

// byStaff=trueなら「スタッフ ／ 業務」ごとにまとめ、スタッフ名順に並べる
export function groupInvoiceLines<T extends GroupableInvoiceLine>(lines: T[], options: { byStaff?: boolean } = {}): InvoiceLayoutRow[] {
  return groupInvoiceLinesWithMembers(lines, options).map((g) => g.row);
}

function groupInvoiceLinesWithMembers<T extends GroupableInvoiceLine>(lines: T[], options: { byStaff?: boolean } = {}): { row: InvoiceLayoutRow; members: T[] }[] {
  const byStaff = options.byStaff ?? false;
  type Group = { row: InvoiceLayoutRow; members: T[]; grouped: boolean };
  const result: Group[] = [];
  const byKey = new Map<string, Group>();
  // 手で追加した行は「スタッフ名＋内容」で見分ける（翌月に引き継いだ行も同じ目印になる）。同じものが何行もあれば何番目か
  const customSeen = new Map<string, number>();
  for (const l of lines) {
    if (!l.shiftId) {
      const seenKey = `${l.staffName}\u0000${l.description}`;
      const n = customSeen.get(seenKey) ?? 0;
      customSeen.set(seenKey, n + 1);
      const row: InvoiceLayoutRow = {
        orderKey: JSON.stringify(["custom", l.staffName, l.description, n]),
        shiftId: null,
        staffName: l.staffName,
        description: l.description,
        hours: l.hours,
        unit: l.unit ?? null,
        rate: l.rate,
        amount: l.amount,
        taxRatePercent: l.taxRatePercent,
      };
      result.push({ row, members: [l], grouped: false });
      continue;
    }
    const taskLabel = groupLabel(l.description);
    const label = byStaff && l.staffName ? `${l.staffName} ／ ${taskLabel}` : taskLabel;
    const key = JSON.stringify(["group", byStaff ? l.staffName : "", taskLabel, l.rate, l.taxRatePercent, l.unit ?? ""]);
    const existing = byKey.get(key);
    if (existing) {
      existing.row.hours += l.hours;
      existing.row.amount += l.amount;
      existing.members.push(l);
      continue;
    }
    // スタッフ名は内容の欄に入れたので、PDFで二重に出さない（staffNameは空）
    const group: Group = {
      row: { orderKey: key, shiftId: null, staffName: "", description: label, hours: l.hours, unit: l.unit ?? null, rate: l.rate, amount: l.amount, taxRatePercent: l.taxRatePercent },
      members: [l],
      grouped: true,
    };
    byKey.set(key, group);
    result.push(group);
  }
  // 業務の行を先に、手で追加した行（交通費など）をその後に並べる
  const groupedRows = result.filter((r) => r.grouped);
  // スタッフごとのときは、同じ人の業務が続けて並ぶようにスタッフ名順（同じ人の中は元の順）
  if (byStaff) groupedRows.sort((a, b) => (a.members[0].staffName ?? "").localeCompare(b.members[0].staffName ?? "", "ja"));
  return [...groupedRows, ...result.filter((r) => !r.grouped)].map(({ row, members }) => ({
    // 何件分かは2ページ目の実績表でわかるので、内容の欄には添えない
    row: { ...row, hours: Math.round(row.hours * 100) / 100 },
    members,
  }));
}

// 発行時のスナップショットから載せ方を読む。lineLayoutが無い以前の発行分は、
// groupLinesByTask=trueなら業務ごと、それ以外（未設定・false＝当時の「1件ずつ」）は1件ずつ。
export function invoiceLineLayoutFromSnapshot(snap: Record<string, unknown>): InvoiceLineLayout {
  const layout = snap.lineLayout;
  if (layout === "TASK" || layout === "STAFF_TASK" || layout === "DETAIL") return layout;
  return snap.groupLinesByTask === true ? "TASK" : "DETAIL";
}
