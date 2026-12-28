import { redirect } from "next/navigation";
import { closingDayLabel } from "@/lib/closingPeriod";
import { requireCompanyAdminOrEditor } from "@/lib/auth/session";
import { canManageAny, isCompanyScopeAdmin, isLeaderOnly } from "@/lib/auth/permissions";
import { listClients } from "@/lib/domain/relationships";
import {
  invoicePeriod,
  getOrCreateInvoice,
  computeInvoiceTotals,
  listInvoicesForCompany,
  listBankAccounts,
  unbilledEarlierShifts,
  manuallyBilledEarlierShifts,
  listMissingInvoiceShifts,
  listInvoiceCancellations,
} from "@/lib/domain/invoicing";
import { pdfQuotaRemaining } from "@/lib/domain/plans";
import { prisma } from "@/lib/prisma";
import { InvoiceEditor } from "@/components/company/InvoiceEditor";
import { FinanceTabs } from "@/components/company/FinanceTabs";
import { MonthNavBar } from "@/components/company/MonthNavBar";
import { CreateRecordButton, type CreateRecordOption } from "@/components/company/CreateRecordButton";
import { todayJstParts, earliestAllowedMonth, cutoffMonthString } from "@/lib/date";
import Link from "next/link";
import { DraftInvoiceActions } from "@/components/company/DraftInvoiceActions";
import { PaidCheck, PaidMode, PaidNote } from "@/components/company/PaidCheck";
import { PaidSortedList } from "@/components/company/PaidSortedList";
import { listOverdueInvoices, paidRank, paidState, usedInvoicePaid } from "@/lib/domain/paidCheck";
import { PdfLink } from "@/components/PdfLink";
import { IssueHistory } from "@/components/company/IssueHistory";
import { invoiceRecipientName } from "@/lib/invoiceRecipient";

function currentMonth() {
  const today = todayJstParts();
  return `${today.year}-${String(today.month).padStart(2, "0")}`;
}

// 何も選んでいなければ先月を開く（月が明けてから前の月の分を作ることが多いため）
function previousMonth() {
  const today = todayJstParts();
  const d = new Date(Date.UTC(today.year, today.month - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export default async function InvoicesPage({
  searchParams,
}: PageProps<"/company/invoices">) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (isLeaderOnly(membership)) redirect("/company/calendar");
  const company = await prisma.company.findUniqueOrThrow({ where: { id: membership.companyId } });
  if (!company.agencyEnabled) {
    redirect("/company/roster");
  }

  const sp = await searchParams;
  const requestedMonth = typeof sp.month === "string" ? sp.month : previousMonth();
  const companyRelationshipId = typeof sp.client === "string" ? sp.client : undefined;

  const historyCutoff = earliestAllowedMonth(company.planTier);
  const minMonth = cutoffMonthString(historyCutoff);
  if (minMonth && requestedMonth < minMonth) {
    const params = new URLSearchParams({ month: minMonth });
    if (companyRelationshipId) params.set("client", companyRelationshipId);
    redirect(`/company/invoices?${params.toString()}`);
  }
  const periodLabel = requestedMonth;
  // カレンダー/スタッフ詳細パネルと同様、カットオフ月そのものを見ている
  // 時だけバナーを出す（無料プランというだけで常時表示すると邪魔になる）。
  const atHistoryCutoff = minMonth !== null && periodLabel === minMonth;

  const allClients = await listClients(membership.companyId);
  // チームマネージャー/リーダーは自チームに紐づく取引先しか選べない（本部
  // 管理者/編集者は全社分）。
  let clients = allClients;
  // 「入金済み」にできる依頼主（リーダーのチームの分は見るだけ）
  let canMarkPaid = new Set(allClients.map((c) => c.id));
  if (!isCompanyScopeAdmin(membership)) {
    const myTeamIds = membership.teamMemberships.map((tm) => tm.teamId);
    const links = await prisma.teamClientRelationship.findMany({
      where: { teamId: { in: myTeamIds }, companyRelationshipId: { in: allClients.map((c) => c.id) } },
      select: { companyRelationshipId: true, teamId: true },
    });
    canMarkPaid = new Set(links.filter((l) => canManageAny(membership, [l.teamId])).map((l) => l.companyRelationshipId));
    const allowedIds = new Set(links.map((l) => l.companyRelationshipId));
    clients = allClients.filter((c) => allowedIds.has(c.id));
  }

  type InvoiceData = {
    id: string;
    status: string;
    dueDate: string;
    issueDate: string;
    note: string;
    invoiceRegistrationNumber: string;
    registered: boolean;
    bankName: string;
    branchName: string;
    accountType: string;
    accountNumber: string;
    accountHolderName: string;
    lines: { id: string; shiftId: string | null; staffName: string; description: string; hours: number; unit: string | null; rate: number; amount: number; taxRatePercent: number }[];
    totals: ReturnType<typeof computeInvoiceTotals>;
    issues: { id: string; issuedAt: string; issueDate: string | null; hidden: boolean }[];
    unresolved: { shiftId: string; date: string; staffName: string; taskName: string | null; rateId: string | null; rateStartsFrom: string | null }[];
    groupLinesByTask: boolean;
    attachWorkRecord: boolean;
    lineOrder: string[];
    unbilledEarlier: { shiftId: string; date: string; staffName: string; label: string }[];
    manuallyBilledEarlier: { shiftId: string; date: string; staffName: string; label: string }[];
    missingShifts: Awaited<ReturnType<typeof listMissingInvoiceShifts>>;
    monthCancellations: Awaited<ReturnType<typeof listInvoiceCancellations>>;
  };

  let invoiceData: InvoiceData | null = null;
  let invoicePeriodRange: string | null = null;
  let invoiceClosingLabel = "";
  const targetClientTeamIds = companyRelationshipId
    ? (await prisma.teamClientRelationship.findMany({ where: { companyRelationshipId }, select: { teamId: true } })).map((r) => r.teamId)
    : [];
  if (companyRelationshipId && canManageAny(membership, targetClientTeamIds)) {
    const invoice = await getOrCreateInvoice({
      issuingCompanyId: membership.companyId,
      companyRelationshipId,
      periodLabel,
    });
    const registered = Boolean(invoice.invoiceRegistrationNumberSnapshot);
    const totals = computeInvoiceTotals({ lines: invoice.lines, registered });
    // 締め日が末日でない依頼主は、対象期間を画面に出す
    const period = await invoicePeriod(companyRelationshipId, periodLabel);
    invoicePeriodRange = period.rangeLabel;
    invoiceClosingLabel = closingDayLabel(period.closingDay);
    const issues = await prisma.invoiceIssue.findMany({
      where: { invoiceId: invoice.id },
      orderBy: { issuedAt: "desc" },
    });
    invoiceData = {
      id: invoice.id,
      status: invoice.status,
      dueDate: invoice.dueDate?.toISOString().slice(0, 10) ?? "",
      issueDate: invoice.issueDate ?? "",
      note: invoice.note ?? "",
      invoiceRegistrationNumber: invoice.invoiceRegistrationNumberSnapshot ?? "",
      registered,
      bankName: invoice.bankName ?? "",
      branchName: invoice.branchName ?? "",
      accountType: invoice.accountType ?? "",
      accountNumber: invoice.accountNumber ?? "",
      accountHolderName: invoice.accountHolderName ?? "",
      lines: invoice.lines.map((l) => ({
        id: l.id,
        shiftId: l.shiftId,
        staffName: l.staffName,
        description: l.description,
        hours: l.hours,
        unit: l.unit,
        rate: l.rate,
        amount: l.amount,
        taxRatePercent: l.taxRatePercent,
      })),
      totals,
      issues: issues.map((i) => {
        // 手で決めた発行日があれば、発行履歴にもその日を出す
        const issueDate = (i.snapshot as { issueDate?: unknown } | null)?.issueDate;
        return { id: i.id, issuedAt: i.issuedAt.toISOString(), issueDate: typeof issueDate === "string" ? issueDate : null, hidden: i.hiddenAt !== null };
      }),
      unresolved: invoice.unresolved,
      groupLinesByTask: invoice.groupLinesByTask,
      attachWorkRecord: invoice.attachWorkRecord,
      lineOrder: Array.isArray(invoice.lineOrder) ? invoice.lineOrder.filter((k): k is string => typeof k === "string") : [],
      // 前の月以前に請求していなかったシフト（「この請求書に入れる」で確認してから入れる）
      unbilledEarlier: await unbilledEarlierShifts(invoice.id),
      manuallyBilledEarlier: await manuallyBilledEarlierShifts(invoice.id),
      missingShifts: await listMissingInvoiceShifts(invoice.id),
      monthCancellations: await listInvoiceCancellations(invoice.id),
    };
  }

  // 対象月の一覧 — 月と依頼主選択は別物なので、表示中の月に存在する
  // 請求書（下書き/発行済み）を「下書き中」「発行履歴」に分けて表示する。
  // チームマネージャー/リーダーは自チームに紐づく取引先分だけに絞る。
  const accessibleClientIds = new Set(clients.map((c) => c.id));
  const invoicesThisMonth = (await listInvoicesForCompany(membership.companyId, periodLabel)).filter((inv) =>
    accessibleClientIds.has(inv.companyRelationshipId),
  );
  const pdfQuota = await pdfQuotaRemaining(membership.companyId, periodLabel);
  const bankAccounts = invoiceData ? await listBankAccounts(membership.companyId) : [];
  const draftInvoices = invoicesThisMonth.filter((inv) => inv.status !== "ISSUED");
  const issuedInvoices = invoicesThisMonth.filter((inv) => inv.status === "ISSUED");
  // 「入金済み」の記録。使ったことが無い会社には「入金済みを記録する」だけ出す。期限切れは、使い始めた月からの分だけ
  const paidByInvoice = new Map(
    issuedInvoices.map((inv) => [
      inv.id,
      paidState(inv, computeInvoiceTotals({ lines: inv.lines, registered: Boolean(inv.invoiceRegistrationNumberSnapshot) }).total),
    ]),
  );
  const usedPaid = await usedInvoicePaid(membership.companyId, periodLabel);
  const unpaid = [...paidByInvoice.values()].filter((p) => !p.paidOn);
  const overdue = invoiceData ? [] : (await listOverdueInvoices(membership.companyId, accessibleClientIds)).filter((o) => !minMonth || o.periodLabel >= minMonth);
  const overdueIds = new Set(overdue.map((o) => o.id));
  const overdueOtherMonths = new Map<string, number>();
  for (const o of overdue) if (o.periodLabel !== periodLabel) overdueOtherMonths.set(o.periodLabel, (overdueOtherMonths.get(o.periodLabel) ?? 0) + 1);
  // ＋新しく作成の選択肢。この月に請求書がある依頼主は、状態を出して今ある請求書を開く
  const invoiceByClient = new Map(invoicesThisMonth.map((inv) => [inv.companyRelationshipId, inv]));
  const createOptions: CreateRecordOption[] = clients.map((c) => {
    const inv = invoiceByClient.get(c.id);
    return {
      id: c.id,
      name: c.clientCompany?.name ?? c.proxyName ?? "",
      ...(inv
        ? { existing: { chip: inv.status === "ISSUED" ? "発行済み" : "下書き", href: `/company/invoices?month=${periodLabel}&client=${c.id}` } }
        : {}),
    };
  });
  const selectedClient = companyRelationshipId ? allClients.find((c) => c.id === companyRelationshipId) : undefined;
  // 現場の名前（依頼主名）と、請求書の宛名（直していればその名前）
  const selectedClientName = selectedClient?.clientCompany?.name ?? selectedClient?.proxyName ?? "";
  const selectedRecipientName = selectedClient ? invoiceRecipientName(selectedClient) : "";

  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-8 sm:py-10">
      <FinanceTabs active="invoices" invoicesEnabled={company.agencyEnabled} />

      {atHistoryCutoff ? (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-accent/10 px-3 py-2 text-xs text-primary">
          <span>無料プランでは過去データの閲覧は直近3ヶ月までです。それ以前を見るにはプランのアップグレードが必要です。</span>
          <Link href="/company/wallet" className="shrink-0 font-semibold underline whitespace-nowrap">
            プランをアップグレードする
          </Link>
        </div>
      ) : null}

      <MonthNavBar basePath="/company/invoices" targetMonth={periodLabel} minMonth={minMonth} todayMonth={currentMonth()} />

      {invoiceData ? (
        <>
          <Link href={`/company/invoices?month=${periodLabel}`} className="mb-4 inline-block text-sm text-primary underline">
            ← 一覧に戻る
          </Link>
          {invoicePeriodRange ? (
            <p className="mb-3 rounded-lg bg-sky-50 px-3 py-2 text-xs text-sky-900" data-testid="invoice-period-range">
              対象期間：{invoicePeriodRange}（この依頼主は{invoiceClosingLabel}）
            </p>
          ) : null}
          <InvoiceEditor
            invoice={invoiceData}
            clientName={selectedClientName}
            recipientName={selectedRecipientName}
            clientRelationshipId={companyRelationshipId}
            bankAccounts={bankAccounts.map((a) => ({
              id: a.id,
              bankName: a.bankName,
              branchName: a.branchName ?? "",
              accountType: a.accountType ?? "",
              accountNumber: a.accountNumber,
              accountHolderName: a.accountHolderName,
            }))}
            willUseFreeQuota={pdfQuota.unlimited || (pdfQuota.quota > 0 && pdfQuota.remaining > 0)}
            pdfQuota={
              pdfQuota.unlimited || pdfQuota.quota > 0
                ? { remaining: pdfQuota.remaining, quota: pdfQuota.quota, unlimited: pdfQuota.unlimited, monthLabel: `${Number(periodLabel.slice(5, 7))}月分` }
                : null
            }
          />
          {invoiceData.issues.length ? <IssueHistory kind="invoice" docId={invoiceData.id} issues={invoiceData.issues} /> : null}
        </>
      ) : (
        <>
          <section>
            <div className="mb-3 flex items-center justify-between">
              <h2 className="font-serif-jp text-lg font-bold text-primary">下書き中</h2>
              <CreateRecordButton
                basePath="/company/invoices"
                targetMonth={periodLabel}
                paramName="client"
                label="依頼主"
                options={createOptions}
              />
            </div>
            {draftInvoices.length === 0 ? (
              <p className="text-sm text-muted">下書き中の請求書はありません。</p>
            ) : (
              <ul className="flex flex-col gap-1">
                {draftInvoices.map((inv) => {
                  const name = inv.companyRelationship.clientCompany?.name ?? inv.companyRelationship.proxyName ?? "";
                  return (
                    <li key={inv.id} className="flex items-center gap-1" data-testid="draft-invoice-row">
                      <Link
                        href={`/company/invoices?month=${periodLabel}&client=${inv.companyRelationshipId}`}
                        className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-border bg-white/60 px-4 py-2 text-sm hover:bg-background"
                      >
                        <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
                        {inv.issues.length > 0 ? (
                          <span className="shrink-0 whitespace-nowrap rounded-full bg-accent/20 px-2 py-0.5 text-xs text-accent">
                            発行済み（修正中）
                          </span>
                        ) : null}
                      </Link>
                      <DraftInvoiceActions invoiceId={inv.id} clientName={name} revising={inv.issues.length > 0} />
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="mt-10">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="font-serif-jp text-lg font-bold text-primary">発行履歴</h2>
              {issuedInvoices.length > 0 ? (
                <PdfLink
                  href={`/api/invoices/bulk-pdf?month=${periodLabel}`}
                  className="rounded-lg border border-primary px-3 py-1.5 text-xs text-primary hover:bg-primary/5"
                >
                  一括PDFダウンロード
                </PdfLink>
              ) : null}
            </div>
            {overdueOtherMonths.size > 0 ? (
              <div className="mb-2 flex flex-wrap items-center gap-2 text-xs" data-testid="overdue-months">
                {[...overdueOtherMonths].map(([month, count]) => (
                  <Link key={month} href={`/company/invoices?month=${month}`} className="rounded-full bg-red-100 px-3 py-1 font-semibold text-red-800">
                    期限切れの未入金 {Number(month.slice(5))}月分 {count}件 →
                  </Link>
                ))}
              </div>
            ) : null}
            {issuedInvoices.length === 0 ? (
              <p className="text-sm text-muted">この月に発行された請求書はありません。</p>
            ) : (
              <PaidMode
                key={periodLabel}
                kind="invoice"
                used={usedPaid}
                summary={
                  unpaid.length > 0 ? (
                    <span>
                      未入金 {unpaid.length}件・{unpaid.reduce((sum, p) => sum + p.amount, 0).toLocaleString()}円
                    </span>
                  ) : [...paidByInvoice.values()].some((p) => p.diff !== 0) ? (
                    <span className="text-red-700">入金の後に金額が変わった請求書があります</span>
                  ) : (
                    <span>すべて入金済み</span>
                  )
                }
              >
              <PaidSortedList rows={
                issuedInvoices.map((inv) => {
                  const paid = paidByInvoice.get(inv.id)!;
                  const clientName = inv.companyRelationship.clientCompany?.name ?? inv.companyRelationship.proxyName ?? "";
                  // 一覧にはこの依頼主の最新発行分のPDFだけを出す。過去分は
                  // 詳細（編集画面）の発行履歴から辿れる。
                  const latestIssue = inv.issues.reduce((latest, i) =>
                    i.issuedAt > latest.issuedAt ? i : latest,
                  );
                  return { id: inv.id, rank: paidRank(paid, overdueIds.has(inv.id)), node: (
                    // 名前・金額・PDFを1行にそろえる（発行日時はPDFに書いてあるので一覧には出さない）
                    <li key={inv.id} className="flex items-center gap-2 rounded-lg border sm:gap-3 border-border bg-white/60 px-4 py-2.5 text-sm" data-testid="issued-row">
                      <div className="min-w-0 flex-1">
                      <Link
                        href={`/company/invoices?month=${periodLabel}&client=${inv.companyRelationshipId}`}
                        className="block truncate font-medium text-primary underline"
                      >
                        {clientName}
                      </Link>
                      <PaidNote
                        kind="invoice"
                        id={inv.id}
                        state={paid}
                        overdue={overdueIds.has(inv.id) && inv.dueDate ? `${inv.dueDate.getUTCMonth() + 1}/${inv.dueDate.getUTCDate()}` : null}
                      />
                      </div>
                      <span className="shrink-0 tabular-nums text-muted">{paid.amount.toLocaleString()}円</span>
                      {canMarkPaid.has(inv.companyRelationshipId) ? <PaidCheck kind="invoice" id={inv.id} name={clientName} state={paid} /> : null}
                      <PdfLink
                        href={`/api/invoices/${inv.id}/pdf?issueId=${latestIssue.id}`}
                        className="shrink-0 rounded-md border border-primary/40 px-2.5 py-1 text-xs font-semibold text-primary hover:bg-primary/5"
                      >
                        PDF
                      </PdfLink>
                    </li>
                  ) };
                })
              } />
              </PaidMode>
            )}
          </section>
        </>
      )}
    </main>
  );
}
