import { redirect } from "next/navigation";
import Link from "next/link";
import { requireCompanyAdminOrEditor } from "@/lib/auth/session";
import { isCompanyScopeAdmin, isLeaderOnly } from "@/lib/auth/permissions";
import { prisma } from "@/lib/prisma";
import { FinanceTabs } from "@/components/company/FinanceTabs";
import { FinanceView } from "@/components/company/FinanceView";
import { computeTeamFinance, monthsOf } from "@/lib/domain/teamFinance";
import { listExpensePresets } from "@/lib/domain/teamExpenses";
import { listProfitDeductions } from "@/lib/domain/profitDeductions";
import { todayJstParts, earliestAllowedMonth, cutoffMonthString } from "@/lib/date";
import { normalizeFiscalStartMonth } from "@/lib/fiscalYear";

function currentMonth() {
  const today = todayJstParts();
  return `${today.year}-${String(today.month).padStart(2, "0")}`;
}

// 収支：チームごとの売上・人件費・その他の経費・利益。本部の管理者・編集者は全チーム、
// マネージャーは自分のチームだけ。リーダーは見られない。
export default async function FinancePage({ searchParams }: PageProps<"/company/finance">) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (isLeaderOnly(membership)) redirect("/company/calendar");
  const sp = await searchParams;
  const company = await prisma.company.findUniqueOrThrow({ where: { id: membership.companyId } });
  const minMonth = cutoffMonthString(earliestAllowedMonth(company.planTier));

  const todayMonth = currentMonth();
  const yearParam = typeof sp.year === "string" && /^\d{4}$/.test(sp.year) ? Number(sp.year) : null;
  const monthParam = typeof sp.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.month) ? sp.month : todayMonth;
  if (!yearParam && minMonth && monthParam < minMonth) redirect(`/company/finance?month=${minMonth}`);

  const fiscalStartMonth = normalizeFiscalStartMonth(company.financeFiscalStartMonth);
  const yearMonths = yearParam ? monthsOf({ year: yearParam, fiscalStartMonth }) : [];
  const months = yearParam ? yearMonths.filter((m) => !minMonth || m >= minMonth) : monthsOf({ month: monthParam });

  const isAdmin = isCompanyScopeAdmin(membership);
  const managedTeamIds = membership.teamMemberships.filter((tm) => tm.role === "TEAM_MANAGER").map((tm) => tm.teamId);
  const finance = months.length
    ? await computeTeamFinance({ companyId: membership.companyId, months, visibleTeamIds: isAdmin ? null : managedTeamIds, includeSocialInsurance: company.financeEmployerSocialInsurance })
    : { rows: [], details: {} };
  const teams = await prisma.team.findMany({
    where: { companyId: membership.companyId, ...(isAdmin ? {} : { id: { in: managedTeamIds } }) },
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true },
  });

  const presets = await listExpensePresets(membership.companyId);
  const deductions = await listProfitDeductions(membership.companyId);

  const atHistoryCutoff = minMonth !== null && (yearParam ? yearMonths[0] <= minMonth : monthParam === minMonth);

  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-8 sm:py-10">
      <FinanceTabs active="finance" invoicesEnabled={company.agencyEnabled} />
      {atHistoryCutoff ? (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-accent/10 px-3 py-2 text-xs text-primary">
          <span>無料プランでは過去データの閲覧は直近3ヶ月までです。それ以前を見るにはプランのアップグレードが必要です。</span>
          <Link href="/company/wallet" className="shrink-0 font-semibold underline whitespace-nowrap">
            プランをアップグレードする
          </Link>
        </div>
      ) : null}
      <FinanceView
        mode={yearParam ? "year" : "month"}
        targetMonth={yearParam ? yearMonths[0] : monthParam}
        fiscalStartMonth={fiscalStartMonth}
        todayMonth={todayMonth}
        minMonth={minMonth}
        rows={finance.rows}
        details={finance.details}
        teams={teams}
        canUseHq={isAdmin}
        presets={presets}
        deductions={deductions}
        includeSocialInsurance={company.financeEmployerSocialInsurance}
      />
    </main>
  );
}
