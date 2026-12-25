import "server-only";
import { prisma } from "@/lib/prisma";
import { todayJst } from "@/lib/date";
import { getEmploymentType, payrollPeriod } from "@/lib/domain/payroll";
import { normalizeClosingDay } from "@/lib/closingPeriod";
import { expiringSoon, paidLeaveLotsAfterReserved, type PaidLeaveLot } from "@/lib/paidLeaveLots";

// 休み希望を有給休暇で取る時の決まり。
// ・出せるのは雇用の人で、有給が付与されて残日数がある時だけ（業務委託・まだ付与されていない人・使い切った人は出せない）
// ・残日数より多くは出せない。申請中・休みで確定した有給のうち、まだ給料明細の使用日数に入っていない分を先に引いて数える
//   （給料明細の使用日数を保存すると残日数はそこで減るので、その月の分は二重に引かない）

// 有給で休む申請の日（申請中・休みで確定した分。見送られた分は除く）
async function paidLeaveRequestDates(companyId: string, staffUserId: string) {
  const rows = await prisma.shiftRequest.findMany({
    where: { companyId, staffUserId, desire: "OFF", usePaidLeave: true, status: "PENDING" },
    select: { dates: true, acknowledgedAt: true },
  });
  return (await withoutWorkedDates(companyId, staffUserId, rows)).map((d) => d.toISOString().slice(0, 10));
}

// 有給の日のうち、結局出勤にした日を除く（出勤の報告が出ている日と、確定した後にシフトを入れた日）。
// 出勤の給料と有給の両方を払わないように
async function withoutWorkedDates(companyId: string, staffUserId: string, rows: { dates: Date[]; acknowledgedAt: Date | null }[]) {
  const all = rows.flatMap((r) => r.dates);
  if (all.length === 0) return [];
  const shifts = await prisma.shift.findMany({
    where: { companyId, staffUserId, status: "CONFIRMED", date: { in: all } },
    select: { date: true, createdAt: true, workReport: { select: { outcome: true, submittedAt: true } } },
  });
  return rows.flatMap((r) =>
    r.dates.filter(
      (d) =>
        !shifts.some((s) => {
          if (s.date.getTime() !== d.getTime()) return false;
          if (s.workReport?.submittedAt) return s.workReport.outcome === "WORKED";
          return r.acknowledgedAt !== null && s.createdAt > r.acknowledgedAt;
        }),
    ),
  );
}

// 有給の希望がある日に、会社が確かめたうえでシフトを入れた時：その日の有給は見送りにする
// （スタッフには「有給休暇は見送られました」と出る）。ほかの日はそのまま
export async function dismissPaidLeaveOnShiftDates(companyId: string, staffUserId: string, dates: Date[]) {
  for (const date of dates) {
    await prisma.$transaction(async (tx) => {
      const requests = await tx.shiftRequest.findMany({
        where: { companyId, staffUserId, desire: "OFF", usePaidLeave: true, status: "PENDING", dates: { has: date } },
      });
      for (const r of requests) {
        const rest = r.dates.filter((d) => d.getTime() !== date.getTime());
        if (rest.length === 0) {
          await tx.shiftRequest.update({ where: { id: r.id }, data: { status: "DISMISSED" } });
          continue;
        }
        await tx.shiftRequest.update({ where: { id: r.id }, data: { dates: rest } });
        await tx.shiftRequest.create({
          data: { staffUserId, companyId, teamId: r.teamId, desire: "OFF", usePaidLeave: true, dates: [date], note: r.note, status: "DISMISSED" },
        });
      }
    });
  }
}

// 有給で休む申請に、いま使える日数（0なら「有給を使う」は出さない）
export async function paidLeaveAvailableForRequest(companyId: string, staffUserId: string) {
  const membership = await prisma.companyMembership.findUnique({
    where: { userId_companyId: { userId: staffUserId, companyId } },
    select: { paidLeaveBalance: true, nextPaidLeaveGrantDate: true },
  });
  if (!membership || membership.paidLeaveBalance <= 0) return { available: 0, lots: [] as PaidLeaveLot[], expiring: null, balance: membership?.paidLeaveBalance ?? 0, nextGrantDate: null as string | null };
  const nextGrantDate = membership.nextPaidLeaveGrantDate?.toISOString().slice(0, 10) ?? null;
  if ((await getEmploymentType(companyId, staffUserId, todayJst().slice(0, 7))) === "CONTRACTOR") {
    return { available: 0, lots: [] as PaidLeaveLot[], expiring: null, balance: membership.paidLeaveBalance, nextGrantDate };
  }
  // 申請した有給を給料明細の月（締め日で区切る）ごとに数え、その月の給料明細にもう入れた使用日数を引く
  const company = await prisma.company.findUnique({ where: { id: companyId }, select: { payrollClosingDay: true } });
  const closingDay = normalizeClosingDay(company?.payrollClosingDay);
  const slipMonthOf = (ymd: string) => {
    const [y, m, d] = ymd.split("-").map(Number);
    if (closingDay === null || d <= closingDay) return ymd.slice(0, 7);
    const next = new Date(Date.UTC(y, m, 1));
    return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}`;
  };
  const byMonth = new Map<string, string[]>();
  for (const d of (await paidLeaveRequestDates(companyId, staffUserId)).sort()) byMonth.set(slipMonthOf(d), [...(byMonth.get(slipMonthOf(d)) ?? []), d]);
  const reservedDates: string[] = [];
  if (byMonth.size > 0) {
    const used = await prisma.salarySlip.groupBy({
      by: ["targetMonth"],
      where: { companyId, staffUserId, targetMonth: { in: [...byMonth.keys()] } },
      _sum: { paidLeaveDaysUsed: true },
    });
    const usedByMonth = new Map(used.map((u) => [u.targetMonth, u._sum.paidLeaveDaysUsed ?? 0]));
    for (const [ym, dates] of byMonth) reservedDates.push(...dates.slice(usedByMonth.get(ym) ?? 0));
  }
  const today = new Date(`${todayJst()}T00:00:00.000Z`);
  const events = await prisma.paidLeaveEvent.findMany({ where: { membership: { companyId, userId: staffUserId } } });
  const lots = paidLeaveLotsAfterReserved(events, reservedDates, today);
  return {
    available: lots.reduce((sum, l) => sum + l.days, 0),
    lots,
    // もうすぐ期限が切れる、まだ使っていない分（スタッフの画面に出す）
    expiring: expiringSoon(lots, today),
    balance: membership.paidLeaveBalance,
    nextGrantDate,
  };
}

// 給料明細の対象期間に入る「休みで確定した有給」の日（明細の使用日数の目安）
export async function confirmedPaidLeaveDatesForMonth(companyId: string, staffUserId: string, targetMonth: string) {
  const { start, end } = await payrollPeriod(companyId, targetMonth);
  const rows = await prisma.shiftRequest.findMany({
    where: { companyId, staffUserId, desire: "OFF", usePaidLeave: true, status: "PENDING", acknowledgedAt: { not: null } },
    select: { dates: true, acknowledgedAt: true },
  });
  return (await withoutWorkedDates(companyId, staffUserId, rows))
    .filter((d) => d >= start && d < end)
    .map((d) => d.toISOString().slice(0, 10))
    .sort();
}
