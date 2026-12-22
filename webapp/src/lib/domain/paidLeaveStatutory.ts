import "server-only";
import { prisma } from "@/lib/prisma";
import { todayJst } from "@/lib/date";

// 有給休暇の法定の目安（労働基準法39条）。付与日数を「付与する」の欄に最初から入れておくための目安で、
// 会社が書き換えられる。出勤率8割以上の条件は、休んだ理由が記録から分からないので判断しない

const DAY_MS = 86400_000;
const ymd = (d: Date) => d.toISOString().slice(0, 10);

function addMonths(d: Date, months: number) {
  const r = new Date(d);
  r.setUTCMonth(r.getUTCMonth() + months);
  return r;
}

// 入社日から数えた付与日（6か月後、その後は1年ごと）。n=0 が最初の付与
export function grantDateFromHire(hire: Date, n: number) {
  return addMonths(hire, 6 + 12 * n);
}

// 入社日から計算した、この日以降でいちばん近い付与日（その回の番号つき）
export function upcomingGrantFromHire(hire: Date, from: Date) {
  for (let n = 0; n < 100; n++) {
    const d = grantDateFromHire(hire, n);
    if (d >= from) return { date: d, index: n };
  }
  return null;
}

// 付与日が入社から何回目の付与か（入社日から計算した付与日に一番近い回）
function grantIndexFor(hire: Date, grantDate: Date) {
  const months = (grantDate.getUTCFullYear() - hire.getUTCFullYear()) * 12 + (grantDate.getUTCMonth() - hire.getUTCMonth());
  return Math.max(0, Math.round((months - 6) / 12));
}

// 週5日以上（年217日以上）または週30時間以上の人
const NORMAL_DAYS = [10, 11, 12, 14, 16, 18, 20];
// 週4日以下・週30時間未満の人（年間の所定労働日数ごと）
const PROPORTIONAL: { min: number; days: number[] }[] = [
  { min: 169, days: [7, 8, 9, 10, 12, 13, 15] },
  { min: 121, days: [5, 6, 6, 8, 9, 10, 11] },
  { min: 73, days: [3, 4, 4, 5, 6, 6, 7] },
  { min: 48, days: [1, 2, 2, 2, 3, 3, 3] },
];

function serviceLabel(index: number) {
  const months = 6 + 12 * index;
  const y = Math.floor(months / 12);
  const m = months % 12;
  return `勤続${y ? `${y}年` : ""}${m ? `${m}か月` : ""}`;
}

export type PaidLeaveSuggestion = {
  grantDate: string;
  // 入社日から計算した付与日（保存した予定日が無い時に画面に出す）
  computedFromHire: boolean;
  days: number;
  service: string;
  basis: "NORMAL" | "PROPORTIONAL" | "TOO_FEW";
  // 数えた期間の勤務日数と、1年あたりに直した日数・週あたりの時間
  workDays: number;
  annualDays: number;
  weeklyHours: number;
  periodLabel: string;
  // 数えた期間の途中から記録が始まっている（TeeRAを使う前の勤務は数えられない）
  partialRecord: boolean;
  // その次の付与日
  nextAfter: string;
};

export async function paidLeaveSuggestion(params: {
  companyId: string;
  staffUserId: string;
  hireDate: Date | null;
  scheduledDate: Date | null;
}): Promise<PaidLeaveSuggestion | null> {
  const { hireDate } = params;
  if (!hireDate) return null;
  const today = new Date(`${todayJst()}T00:00:00.000Z`);
  const upcoming = params.scheduledDate ? null : upcomingGrantFromHire(hireDate, today);
  const grantDate = params.scheduledDate ?? upcoming?.date;
  if (!grantDate) return null;
  const index = upcoming?.index ?? grantIndexFor(hireDate, grantDate);
  // 数える期間：最初の付与は入社から6か月、その後は付与日までの1年
  const periodStart = index === 0 ? hireDate : addMonths(grantDate, -12);
  const periodMonths = index === 0 ? 6 : 12;

  const reports = await prisma.workReport.findMany({
    where: {
      staffUserId: params.staffUserId,
      outcome: "WORKED",
      approvalStatus: "APPROVED",
      shift: { companyId: params.companyId, date: { gte: periodStart, lt: grantDate } },
    },
    select: { computedMinutes: true, shift: { select: { date: true } } },
  });
  const workDays = new Set(reports.map((r) => ymd(r.shift.date))).size;
  const minutes = reports.reduce((s, r) => s + (r.computedMinutes ?? 0), 0);
  const weeks = Math.max(1, (grantDate.getTime() - periodStart.getTime()) / (7 * DAY_MS));
  const weeklyHours = Math.round((minutes / 60 / weeks) * 10) / 10;
  const annualDays = Math.round((workDays * 12) / periodMonths);
  const first = await prisma.shift.findFirst({
    where: { companyId: params.companyId, staffUserId: params.staffUserId },
    orderBy: { date: "asc" },
    select: { date: true },
  });
  const partialRecord = !first || first.date.getTime() > periodStart.getTime() + 14 * DAY_MS;

  const col = Math.min(index, 6);
  let basis: PaidLeaveSuggestion["basis"] = "TOO_FEW";
  let days = 0;
  if (annualDays >= 217 || weeklyHours >= 30) {
    basis = "NORMAL";
    days = NORMAL_DAYS[col];
  } else {
    const row = PROPORTIONAL.find((r) => annualDays >= r.min);
    if (row) {
      basis = "PROPORTIONAL";
      days = row.days[col];
    }
  }
  const lastDay = new Date(grantDate.getTime() - DAY_MS);
  return {
    grantDate: ymd(grantDate),
    computedFromHire: !params.scheduledDate,
    days,
    service: serviceLabel(index),
    basis,
    workDays,
    annualDays,
    weeklyHours,
    periodLabel: `${ymd(periodStart)}〜${ymd(lastDay)}`,
    partialRecord,
    nextAfter: ymd(grantDateFromHire(hireDate, index + 1)),
  };
}
