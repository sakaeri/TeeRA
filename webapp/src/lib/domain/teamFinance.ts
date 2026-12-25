import "server-only";
import { fiscalYearMonths } from "@/lib/fiscalYear";
import { prisma } from "@/lib/prisma";

// 収支：チームごとの売上・人件費・その他の経費・利益。
// ・売上＝その月の依頼主への請求書（税抜・下書きも含む）。依頼主の担当チームに振り分ける
//   （同じ依頼主を2つのチームが担当することはない前提。担当チームが無い依頼主は本部）
// ・人件費＝その月の給料明細の支給合計と、受け取ったスタッフの請求書（提出済み・承認済み、税抜）。
//   勤務ごとにチームを決める：依頼主の勤務はその依頼主の担当チーム（スタッフは複数チームに
//   入れるが、依頼主は1チームだけなので）、自社の勤務などはシフトのチーム、どちらも無ければ本部。
//   勤務に結びつかない分（月給・手で足した行・有給など）は、その人に決めたチーム（StaffFinanceTeam・
//   適用開始月つき）へ。決めていなければ、その明細でいちばん金額の多いチームへ（勤務が無ければ本部）
//   会社の設定で選んだときだけ、会社負担の社会保険料も足す（給料明細の「社会保険料」「厚生年金」など
//   の控除と同額＝労使折半とみなす。雇用保険・子ども子育て拠出金は入れないので概算）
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

// 勤務に結びつかない分を入れるチームの設定（その月に効いているもの）
export type StaffFinanceSetting = { target: string; fromMonth: string } | null;

export type FinanceDetail = {
  clients: { name: string; amount: number; draft: boolean }[];
  staff: {
    staffUserId: string;
    name: string;
    amount: number;
    // amountのうち会社負担の社会保険料
    socialInsurance: number;
    draft: boolean;
    viaInvoice: boolean;
    setting: StaffFinanceSetting;
  }[];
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

// 給料明細の控除のうち、会社も同じ額を負担する社会保険（健康保険・介護保険・厚生年金）
const SOCIAL_INSURANCE_LABEL = /社会保険|健康保険|介護保険|厚生年金/;
export function employerSocialInsuranceOf(deductions: unknown): number {
  if (!Array.isArray(deductions)) return 0;
  return deductions.reduce((sum: number, d) => {
    const label = typeof d?.label === "string" ? d.label : "";
    const amount = Math.round(Number(d?.amount) || 0);
    return SOCIAL_INSURANCE_LABEL.test(label) && amount > 0 ? sum + amount : sum;
  }, 0);
}

// year は年度（fiscalStartMonth 始まりの12か月。1なら1月〜12月）
export function monthsOf(params: { month?: string; year?: number; fiscalStartMonth?: number }): string[] {
  if (params.year) return fiscalYearMonths(params.year, params.fiscalStartMonth ?? 1);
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

export async function computeTeamFinance(params: {
  companyId: string;
  months: string[];
  visibleTeamIds: string[] | null;
  // 会社負担の社会保険料を人件費に入れる
  includeSocialInsurance?: boolean;
}): Promise<TeamFinance> {
  const { companyId, months } = params;
  const first = months[0];
  const last = months[months.length - 1];
  const rangeStart = new Date(`${first}-01T00:00:00Z`);
  const [ly, lm] = last.split("-").map(Number);
  const rangeEnd = new Date(Date.UTC(ly, lm, 1));

  const [teams, teamLinks, invoices, slips, staffInvoices, expenses, financeTeams] = await Promise.all([
    prisma.team.findMany({ where: { companyId }, orderBy: { createdAt: "asc" }, select: { id: true, name: true } }),
    prisma.teamClientRelationship.findMany({ where: { team: { companyId } }, orderBy: { createdAt: "asc" } }),
    prisma.invoice.findMany({
      where: { issuingCompanyId: companyId, periodLabel: { in: months } },
      include: { lines: { select: { amount: true } }, companyRelationship: { include: { clientCompany: { select: { name: true } } } } },
    }),
    prisma.salarySlip.findMany({
      where: { companyId, targetMonth: { in: months } },
      include: {
        lines: { select: { amount: true, shiftId: true, shift: { select: { teamId: true, companyRelationshipId: true } } } },
        staff: { select: { name: true } },
      },
    }),
    prisma.staffInvoice.findMany({
      // スタッフの確認待ち（会社が支払明細から作って依頼した請求書）も、下書きの扱いで人件費に入れる（その支払明細は数えないため）
      where: { companyId, targetMonth: { in: months }, status: { in: ["SUBMITTED", "APPROVED", "REQUESTED"] } },
      include: { staff: { select: { name: true } } },
    }),
    prisma.teamExpense.findMany({
      where: { companyId, date: { gte: rangeStart, lt: rangeEnd } },
      include: { attachments: { select: { id: true, fileName: true, contentType: true }, orderBy: { createdAt: "asc" } } },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }],
    }),
    prisma.staffFinanceTeam.findMany({ where: { companyId }, orderBy: { fromMonth: "asc" } }),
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

  // スタッフに決めたチーム：その月以前でいちばん新しい記録（無ければいちばん古い記録をさかのぼって使う）
  const settingsByStaff = new Map<string, { target: string; fromMonth: string }[]>();
  for (const f of financeTeams) {
    const list = settingsByStaff.get(f.staffUserId) ?? [];
    list.push({ target: f.target, fromMonth: f.fromMonth });
    settingsByStaff.set(f.staffUserId, list);
  }
  const settingFor = (staffUserId: string, month: string): StaffFinanceSetting => {
    const list = settingsByStaff.get(staffUserId);
    if (!list?.length) return null;
    return [...list].reverse().find((f) => f.fromMonth <= month) ?? list[0];
  };
  // 勤務に結びつかない分の行き先。決めていない（自動）ならnull
  const unlinkedKeyFor = (staffUserId: string, month: string) => {
    const setting = settingFor(staffUserId, month);
    if (!setting || setting.target === "auto") return null;
    return setting.target === HQ_KEY ? HQ_KEY : keyOfTeam(setting.target);
  };
  const mainKey = (byTeam: Map<string, number>) => [...byTeam.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? HQ_KEY;
  const lastMonth = months[months.length - 1];

  const revenue = new Map<string, number>();
  const labor = new Map<string, number>();
  const expenseTotals = new Map<string, number>();
  const drafts = new Set<string>();
  type StaffEntry = { name: string; amount: number; socialInsurance: number; draft: boolean; viaInvoice: boolean };
  const details = new Map<
    string,
    { clients: Map<string, { amount: number; draft: boolean }>; staff: Map<string, StaffEntry>; expenses: FinanceDetail["expenses"] }
  >();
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
  const addStaff = (key: string, staffUserId: string, name: string, amount: number, draft: boolean, viaInvoice: boolean, socialInsurance = 0) => {
    const m = detailOf(key).staff;
    const prev = m.get(staffUserId) ?? { name, amount: 0, socialInsurance: 0, draft: false, viaInvoice };
    m.set(staffUserId, {
      name,
      amount: prev.amount + amount,
      socialInsurance: prev.socialInsurance + socialInsurance,
      draft: prev.draft || draft,
      viaInvoice: prev.viaInvoice && viaInvoice,
    });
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

  // 人件費（給料明細）。スタッフの請求書になった分は、二重に数えないよう請求書の方を使う。
  // 週払いは同じ月に何枚もあるので、月ごとではなく「その明細から作った請求書」「請求書に入っている勤務」で見分ける
  const invoicedSlipIds = new Set(staffInvoices.map((si) => si.sourceSalarySlipId).filter((id): id is string => Boolean(id)));
  const invoicedShiftIds = new Set(
    staffInvoices.flatMap((si) => ((si.workLines as { shiftId?: string }[]) ?? []).map((l) => l.shiftId).filter((id): id is string => Boolean(id))),
  );
  // スタッフが自分で作った請求書がある月は、下書きの明細のうち勤務に結びつかない分（月給など）は請求書に含まれているとみなす
  const selfInvoicedMonths = new Set(staffInvoices.filter((si) => !si.sourceSalarySlipId).map((si) => `${si.staffUserId}:${si.targetMonth}`));
  for (const slip of slips) {
    if (invoicedSlipIds.has(slip.id)) continue;
    const skipUnlinked = slip.status === "DRAFT" && selfInvoicedMonths.has(`${slip.staffUserId}:${slip.targetMonth}`);
    const byTeam = new Map<string, number>();
    let unlinked = skipUnlinked ? 0 : slip.paidLeaveDaysUsed * slip.paidLeaveDailyRate;
    for (const l of slip.lines) {
      if (l.shiftId && invoicedShiftIds.has(l.shiftId)) continue;
      if (l.shift) addTo(byTeam, keyOfShift(l.shift), l.amount);
      else if (!skipUnlinked) unlinked += l.amount;
    }
    if (unlinked !== 0) addTo(byTeam, unlinkedKeyFor(slip.staffUserId, slip.targetMonth) ?? mainKey(byTeam), unlinked);
    const draft = slip.status === "DRAFT";
    // 会社負担の社会保険料は、その明細の支給と同じ割合でチームに分ける
    const insurance = params.includeSocialInsurance ? employerSocialInsuranceOf(slip.deductions) : 0;
    const insuranceByTeam = insurance > 0 ? allocate(insurance, byTeam) : new Map<string, number>();
    for (const key of new Set([...byTeam.keys(), ...insuranceByTeam.keys()])) {
      const ins = insuranceByTeam.get(key) ?? 0;
      const amount = (byTeam.get(key) ?? 0) + ins;
      if (amount === 0) continue;
      addTo(labor, key, amount);
      if (draft) drafts.add(key);
      addStaff(key, slip.staffUserId, slip.staff.name ?? "スタッフ", amount, draft, false, ins);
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
    // 勤務の分は勤務のチームの割合で、その他の項目（交通費など）は勤務に結びつかない分として分ける
    const assigned = unlinkedKeyFor(si.staffUserId, si.targetMonth);
    const byTeam = weights.size > 0 ? allocate(si.workSubtotal, weights) : new Map([[assigned ?? HQ_KEY, si.workSubtotal]]);
    // 支払明細から作った請求書の「その他の項目」は控除（源泉など）なので、支払明細と同じく人件費からは引かない
    if (si.expensesTotal !== 0 && !si.sourceSalarySlipId) addTo(byTeam, assigned ?? mainKey(weights), si.expensesTotal);
    const draft = si.status === "REQUESTED";
    for (const [key, amount] of byTeam) {
      if (amount === 0) continue;
      addTo(labor, key, amount);
      if (draft) drafts.add(key);
      addStaff(key, si.staffUserId, si.staff.name ?? "スタッフ", amount, draft, true);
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
      staff: sortDesc(
        [...(d?.staff ?? new Map<string, StaffEntry>()).entries()].map(([staffUserId, v]) => ({
          staffUserId,
          ...v,
          setting: settingFor(staffUserId, lastMonth),
        })),
      ),
      expenses: d?.expenses ?? [],
    };
  }
  return { rows, details: detailRecord };
}

// スタッフの「勤務に結びつかない分」を入れるチームを、fromMonthの月から変える（本部の管理者・編集者だけ）
export async function setStaffFinanceTeam(params: { companyId: string; staffUserId: string; fromMonth: string; target: string }) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(params.fromMonth)) throw new Error("invalid_month");
  const target = params.target;
  if (target !== "auto" && target !== HQ_KEY) {
    const team = await prisma.team.findFirst({ where: { id: target, companyId: params.companyId }, select: { id: true } });
    if (!team) throw new Error("invalid_team");
  }
  const staff = await prisma.companyMembership.findFirst({
    where: { companyId: params.companyId, userId: params.staffUserId },
    select: { id: true },
  });
  if (!staff) throw new Error("invalid_staff");
  await prisma.staffFinanceTeam.upsert({
    where: { companyId_staffUserId_fromMonth: { companyId: params.companyId, staffUserId: params.staffUserId, fromMonth: params.fromMonth } },
    create: { companyId: params.companyId, staffUserId: params.staffUserId, fromMonth: params.fromMonth, target },
    update: { target },
  });
}
