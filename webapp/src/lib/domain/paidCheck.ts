import { prisma } from "@/lib/prisma";
import { todayJst } from "@/lib/date";

// 発行履歴の「振込済み」「入金済み」の記録。会社の控えで、スタッフ・依頼主には見せない。
// 金額は済みにした時に画面に出ていた額を残し、後から金額が変わったら差額を出す

export function paidData(amount: number | null, userId: string) {
  if (amount === null) return { paidAt: null, paidAmount: null, paidByUserId: null };
  if (!Number.isSafeInteger(amount) || Math.abs(amount) > 2_000_000_000) throw new Error("invalid_amount");
  return { paidAt: new Date(), paidAmount: amount, paidByUserId: userId };
}

export type PaidState = {
  amount: number;
  // 済みにした日（「12/25」）。まだなら null
  paidOn: string | null;
  // 済みにした後に変わった金額（+3000）。同じなら0
  diff: number;
};

export function paidState(row: { paidAt: Date | null; paidAmount: number | null }, amount: number): PaidState {
  if (!row.paidAt) return { amount, paidOn: null, diff: 0 };
  const [, m, d] = new Date(row.paidAt.getTime() + 9 * 3600e3).toISOString().slice(0, 10).split("-").map(Number);
  return { amount, paidOn: `${m}/${d}`, diff: amount - (row.paidAmount ?? amount) };
}

// 発行履歴の並び順：0＝急ぐもの（差額・期限切れ）、1＝残り、2＝済み
export const paidRank = (state: PaidState, overdue = false) => (state.diff !== 0 || overdue ? 0 : state.paidOn ? 2 : 1);

// この月までに「振込済み」「入金済み」を使ったことがあるか（あれば、発行履歴に最初からボタンを出す）
export async function usedPayrollPaid(companyId: string, targetMonth: string) {
  const where = { companyId, targetMonth: { lte: targetMonth }, paidAt: { not: null } };
  const [slip, invoice] = await Promise.all([
    prisma.salarySlip.findFirst({ where, select: { id: true } }),
    prisma.staffInvoice.findFirst({ where, select: { id: true } }),
  ]);
  return Boolean(slip || invoice);
}
export async function usedInvoicePaid(companyId: string, periodLabel: string) {
  return Boolean(await prisma.invoice.findFirst({ where: { issuingCompanyId: companyId, periodLabel: { lte: periodLabel }, paidAt: { not: null } }, select: { id: true } }));
}

// 支払期限を過ぎた、まだ入金済みでない請求書。使い始めた月より前の分は出さない（使っていない会社には何も出ない）
export async function listOverdueInvoices(companyId: string, relationshipIds: Set<string>) {
  const first = await prisma.invoice.findFirst({
    where: { issuingCompanyId: companyId, paidAt: { not: null } },
    orderBy: { periodLabel: "asc" },
    select: { periodLabel: true },
  });
  if (!first) return [];
  const rows = await prisma.invoice.findMany({
    where: {
      issuingCompanyId: companyId,
      status: "ISSUED",
      paidAt: null,
      periodLabel: { gte: first.periodLabel },
      dueDate: { lt: new Date(`${todayJst()}T00:00:00.000Z`) },
    },
    select: { id: true, periodLabel: true, companyRelationshipId: true },
    orderBy: { periodLabel: "asc" },
  });
  return rows.filter((r) => relationshipIds.has(r.companyRelationshipId));
}
