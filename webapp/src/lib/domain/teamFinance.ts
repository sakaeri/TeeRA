import "server-only";
import { prisma } from "@/lib/prisma";

// 収支：チームごとの売上・人件費・その他の経費・利益。
// ・売上＝その月の依頼主への請求書（税抜・下書きも含む）。依頼主の担当チームに振り分ける
//   （同じ依頼主を2つのチームが担当することはない前提。担当チームが無い依頼主は本部）
// ・人件費＝その月の給料明細の支給合計と、受け取ったスタッフの請求書（提出済み・承認済み、税抜）。
//   勤務ごとにチームを決める：依頼主の勤務はその依頼主の担当チーム（スタッフは複数チームに
//   入れるが、依頼主は1チームだけなので）、自社の勤務などはシフトのチーム、どちらも無ければ本部。
//   勤務に結びつかない分（手で足した行・有給など）は、その明細でいちばん金額の多いチームへ
// ・その他の経費＝手で入れた経費（TeamExpense）
// teamKey は チームID、本部（チームなし）は HQ_KEY。

export const HQ_KEY = "hq";

export type FinanceRow = {
  key: string;
  name: string;
  revenue: number;
  labor: number;
  expenses: number;
  profit: number;
  // 下書き（未発行）の請求書・給料明細が入っている
  hasDraft: boolean;
};

export type FinanceDetail = {
  clients: { name: string; amount: number; draft: boolean }[];
  staff: { name: string; amount: number; draft: boolean }[];
  expenses: {
    id: string;
    date: string;
    name: string;
    amount: number;
    memo: string | null;
    attachments: { id: string; fileName: string; contentType: string }[];
  }[];
};

export type TeamFinance = {
  rows: FinanceRow[];
  details: Record<string, FinanceDetail>;
};

export function monthsOf(params: { month?: string; year?: number }): string[] {
  if (params.year) return Array.from({ length: 12 }, (_, i) => `${params.year}-${String(i + 1).padStart(2, "0")}`);
  return [params.month!];
}

function addTo(map: Map<string, number>, key: string, amount: number) {
  map.set(key, (map.get(key) ?? 0) + amount);
}

// 金額を、チームごとの重みに合わせて分ける（端数は最後のチームへ）。重みが無ければ本部
function allocate(total: number, weights: Map<string, number>): Map<string, number> {
  const result = new Map<string, number>();
  const entries = [...weights.entries()].filter(([, w]) => w > 0);
  const sum = entries.reduce((s, [, w]) => s + w, 0);
  if (sum <= 0) {
    result.set(HQ_KEY, total);
    return result;
  }
  let rest = total;
  entries.forEach(([key, w], i) => {
    const part = i === entries.length - 1 ? rest : Math.round((total * w) / sum);
    result.set(key, part);
    rest -= part;
  });
  return result;
}

export async function computeTeamFinance(params: { companyId: string; months: string[]; visibleTeamIds: string[] | null }): Promise<TeamFinance> {
  const { companyId, months } = params;
  const first = months[0];
  const last = months[months.length - 1];
  const rangeStart = new Date(`${first}-01T00:00:00Z`);
  const [ly, lm] = last.split("-").map(Number);
  const rangeEnd = new Date(Date.UTC(ly, lm, 1));

  const [teams, teamLinks, invoices, slips, staffInvoices, expenses] = await Promise.all([
    prisma.team.findMany({ where: { companyId }, orderBy: { createdAt: "asc" }, select: { id: true, name: true } }),
    prisma.teamClientRelationship.findMany({ where: { team: { companyId } }, orderBy: { createdAt: "asc" } }),
    prisma.invoice.findMany({
      where: { issuingCompanyId: companyId, periodLabel: { in: months } },
      include: { lines: { select: { amount: true } }, companyRelationship: { include: { clientCompany: { select: { name: true } } } } },
    }),
    prisma.salarySlip.findMany({
      where: { companyId, targetMonth: { in: months } },
      include: {
        lines: { select: { amount: true, shift: { select: { teamId: true, companyRelationshipId: true } } } },
        staff: { select: { name: true } },
      },
    }),
    prisma.staffInvoice.findMany({
      where: { companyId, targetMonth: { in: months }, status: { in: ["SUBMITTED", "APPROVED"] } },
      include: { staff: { select: { name: true } } },
    }),
    prisma.teamExpense.findMany({
      where: { companyId, date: { gte: rangeStart, lt: rangeEnd } },
      include: { attachments: { select: { id: true, fileName: true, contentType: true }, orderBy: { createdAt: "asc" } } },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }],
    }),
  ]);

  const teamIds = new Set(teams.map((t) => t.id));
  const keyOfTeam = (teamId: string | null | undefined) => (teamId && teamIds.has(teamId) ? teamId : HQ_KEY);
  const teamOfClient = new Map<string, string>();
  for (const l of teamLinks) if (!teamOfClient.has(l.companyRelationshipId)) teamOfClient.set(l.companyRelationshipId, l.teamId);
  // 勤務のチーム：依頼主の担当チーム → シフトのチーム → 本部
  const keyOfShift = (shift: { teamId: string | null; companyRelationshipId: string | null }) => {
    const clientTeam = shift.companyRelationshipId ? teamOfClient.get(shift.companyRelationshipId) : undefined;
    return keyOfTeam(clientTeam ?? shift.teamId);
  };

  const revenue = new Map<string, number>();
  const labor = new Map<string, number>();
  const expenseTotals = new Map<string, number>();
  const drafts = new Set<string>();
  const details = new Map<string, { clients: Map<string, { amount: number; draft: boolean }>; staff: Map<string, { amount: number; draft: boolean }>; expenses: FinanceDetail["expenses"] }>();
  const detailOf = (key: string) => {
    let d = details.get(key);
    if (!d) {
      d = { clients: new Map(), staff: new Map(), expenses: [] };
      details.set(key, d);
    }
    return d;
  };
  const addNamed = (m: Map<string, { amount: number; draft: boolean }>, name: string, amount: number, draft: boolean) => {
    const prev = m.get(name) ?? { amount: 0, draft: false };
    m.set(name, { amount: prev.amount + amount, draft: prev.draft || draft });
  };

  // 売上
  for (const inv of invoices) {
    const amount = inv.lines.reduce((s, l) => s + l.amount, 0);
    const key = keyOfTeam(teamOfClient.get(inv.companyRelationshipId));
    const draft = inv.status === "DRAFT";
    addTo(revenue, key, amount);
    if (draft && amount !== 0) drafts.add(key);
    const name = inv.companyRelationship.clientCompany?.name ?? inv.companyRelationship.proxyName ?? "依頼主";
    if (amount !== 0) addNamed(detailOf(key).clients, name, amount, draft);
  }

  // 人件費（給料明細）。同じ月に提出・承認済みのスタッフ請求書があるスタッフは、二重に数えないよう請求書の方を使う
  const invoicedStaffMonths = new Set(staffInvoices.map((si) => `${si.staffUserId}:${si.targetMonth}`));
  for (const slip of slips) {
    if (invoicedStaffMonths.has(`${slip.staffUserId}:${slip.targetMonth}`)) continue;
    const byTeam = new Map<string, number>();
    let unlinked = slip.paidLeaveDaysUsed * slip.paidLeaveDailyRate;
    for (const l of slip.lines) {
      if (l.shift) addTo(byTeam, keyOfShift(l.shift), l.amount);
      else unlinked += l.amount;
    }
    if (unlinked !== 0) {
      const main = [...byTeam.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? HQ_KEY;
      addTo(byTeam, main, unlinked);
    }
    const draft = slip.status === "DRAFT";
    for (const [key, amount] of byTeam) {
      if (amount === 0) continue;
      addTo(labor, key, amount);
      if (draft) drafts.add(key);
      addNamed(detailOf(key).staff, slip.staff.name ?? "スタッフ", amount, draft);
    }
  }

  // 人件費（受け取ったスタッフの請求書）。勤務の金額の割合でチームに分ける
  const invoiceLines = staffInvoices.map((si) => {
    const lines = ((si.workLines as { shiftId?: string; amount?: number }[]) ?? []).filter((l) => l.shiftId);
    return { si, lines };
  });
  const shiftIds = [...new Set(invoiceLines.flatMap(({ lines }) => lines.map((l) => l.shiftId!)))];
  const shiftTeams = shiftIds.length
    ? new Map(
        (await prisma.shift.findMany({ where: { id: { in: shiftIds } }, select: { id: true, teamId: true, companyRelationshipId: true } })).map((s) => [
          s.id,
          s,
        ]),
      )
    : new Map<string, { teamId: string | null; companyRelationshipId: string | null }>();
  for (const { si, lines } of invoiceLines) {
    const weights = new Map<string, number>();
    for (const l of lines) {
      const shift = shiftTeams.get(l.shiftId!);
      addTo(weights, shift ? keyOfShift(shift) : HQ_KEY, Number(l.amount) || 0);
    }
    const total = si.workSubtotal + si.expensesTotal;
    for (const [key, amount] of allocate(total, weights)) {
      if (amount === 0) continue;
      addTo(labor, key, amount);
      addNamed(detailOf(key).staff, `${si.staff.name ?? "スタッフ"}（請求書）`, amount, false);
    }
  }

  // その他の経費
  for (const e of expenses) {
    const key = keyOfTeam(e.teamId);
    addTo(expenseTotals, key, e.amount);
    detailOf(key).expenses.push({
      id: e.id,
      date: e.date.toISOString().slice(0, 10),
      name: e.name,
      amount: e.amount,
      memo: e.memo,
      attachments: e.attachments,
    });
  }

  const visible = params.visibleTeamIds ? new Set(params.visibleTeamIds) : null;
  const rowOf = (key: string, name: string): FinanceRow => {
    const r = revenue.get(key) ?? 0;
    const lb = labor.get(key) ?? 0;
    const ex = expenseTotals.get(key) ?? 0;
    return { key, name, revenue: r, labor: lb, expenses: ex, profit: r - lb - ex, hasDraft: drafts.has(key) };
  };
  const rows = teams.filter((t) => !visible || visible.has(t.id)).map((t) => rowOf(t.id, t.name));
  // 本部（チームなし）の行は本部の人だけに見せる。中身が何も無ければ出さない
  if (!visible) {
    const hq = rowOf(HQ_KEY, "本部（チームなし）");
    if (hq.revenue || hq.labor || hq.expenses || teams.length === 0) rows.push(hq);
  }

  const sortDesc = <T extends { amount: number }>(list: T[]) => list.sort((a, b) => b.amount - a.amount);
  const detailRecord: Record<string, FinanceDetail> = {};
  for (const row of rows) {
    const d = details.get(row.key);
    detailRecord[row.key] = {
      clients: sortDesc([...(d?.clients ?? new Map()).entries()].map(([name, v]) => ({ name, ...v }))),
      staff: sortDesc([...(d?.staff ?? new Map()).entries()].map(([name, v]) => ({ name, ...v }))),
      expenses: d?.expenses ?? [],
    };
  }
  return { rows, details: detailRecord };
}
