import { requireCompanyAdminOrEditor } from "@/lib/auth/session";
import { confirmedPaidLeaveDatesForMonth } from "@/lib/domain/paidLeaveRequests";
import { closingDayLabel } from "@/lib/closingPeriod";
import { canManageAny, isCompanyScopeAdmin, isLeaderOnly } from "@/lib/auth/permissions";
import { listStaff } from "@/lib/domain/roster";
import { type SalaryContractNotice, type SlipRecalcItem, listSlipRecalc, payrollPeriod, getEmploymentType, getOrCreateSalarySlip, salaryContractNotice, listExcludedSalaryShifts, excludedLineItems, listPayrollCancellations, listMissedEarlierShifts, getTotals, listSalarySlipsForCompany, salarySlipRange, nextSalarySlipStart, salarySlipPartLabels, resolveWorkplaceNamesByShiftId, workLineLabel, buildSalarySlipPdfGroups, salarySlipPdfLineKey } from "@/lib/domain/payroll";
import { pdfQuotaRemaining } from "@/lib/domain/plans";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import { SalarySlipEditor } from "@/components/company/SalarySlipEditor";
import { FinanceTabs } from "@/components/company/FinanceTabs";
import { MonthNavBar } from "@/components/company/MonthNavBar";
import { CreateRecordButton, type CreateRecordOption } from "@/components/company/CreateRecordButton";
import { todayJstParts, earliestAllowedMonth, cutoffMonthString } from "@/lib/date";
import { redirect } from "next/navigation";
import Link from "next/link";
import { PdfLink } from "@/components/PdfLink";
import { listAllowances } from "@/lib/domain/allowances";
import { IssueHistory } from "@/components/company/IssueHistory";
import { DraftSlipActions } from "@/components/company/DraftSlipActions";
import { parseLastIssued, approvedStaffInvoiceStaffIds, checkStaffInvoiceRates, listReceivedStaffInvoices, listStaffInvoiceMessages, staffInvoiceOpenCost, sanitizeExpenses, salarySlipRequestCost, usesStaffConfirmation } from "@/lib/domain/staffInvoices";
import { listUnapprovedWork } from "@/lib/domain/workReports";
import type { ComputedWorkLine } from "@/lib/domain/payroll";
import { MarkAllPaidButton, PaidCheck, PaidMode, PaidNote } from "@/components/company/PaidCheck";
import { PaidSortedList } from "@/components/company/PaidSortedList";
import { paidRank, paidState, usedPayrollPaid } from "@/lib/domain/paidCheck";
import { SlipPeriodLine, CreateNextSlipButton } from "@/components/company/SlipPeriodLine";
import { ReceivedStaffInvoiceList, ReceivedStaffInvoiceView, type ReceivedInvoiceDetail } from "@/components/company/ReceivedStaffInvoices";

// 明細に入る勤務の期間（週払いなどで途中までの明細は、その期間だけ）
async function slipWorkRange(slip: Parameters<typeof salarySlipRange>[0]) {
  const { start, end } = await salarySlipRange(slip);
  return { start, end };
}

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

// 請求書に入っている勤務の期間（例：「11/18〜11/22」）
function workRangeLabel(workLines: unknown) {
  const dates = ((Array.isArray(workLines) ? workLines : []) as { description?: string }[])
    .map((l) => l.description?.match(/^\d{4}-\d{2}-\d{2}/)?.[0])
    .filter((d): d is string => Boolean(d))
    .sort();
  if (dates.length === 0) return "";
  const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  return dates[0] === dates[dates.length - 1] ? md(dates[0]) : `${md(dates[0])}〜${md(dates[dates.length - 1])}`;
}

const ISSUED_ROW_CLASS = "flex items-center gap-2 sm:gap-3 rounded-lg border border-border bg-white/60 px-4 py-2.5 text-sm";
const PDF_BUTTON_CLASS = "shrink-0 rounded-md border border-primary/40 px-2.5 py-1 text-xs font-semibold text-primary hover:bg-primary/5";

export default async function PayrollPage({
  searchParams,
}: PageProps<"/company/payroll">) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (isLeaderOnly(membership)) redirect("/company/calendar");
  const sp = await searchParams;
  const requestedMonth = typeof sp.month === "string" ? sp.month : previousMonth();
  const staffUserId = typeof sp.staff === "string" ? sp.staff : undefined;
  // 週払いで同じ月に何枚もある時の、何枚目か
  const slipSequence = typeof sp.seq === "string" && /^\d{1,2}$/.test(sp.seq) ? Number(sp.seq) : 1;
  const staffInvoiceId = typeof sp.staffInvoice === "string" ? sp.staffInvoice : undefined;
  // 業務委託のスタッフの請求書を会社が作る画面（スタッフのID）

  const [allStaff, company] = await Promise.all([
    listStaff(membership.companyId),
    prisma.company.findUniqueOrThrow({ where: { id: membership.companyId } }),
  ]);

  const historyCutoff = earliestAllowedMonth(company.planTier);
  const minMonth = cutoffMonthString(historyCutoff);
  if (minMonth && requestedMonth < minMonth) {
    const params = new URLSearchParams({ month: minMonth });
    if (staffUserId) params.set("staff", staffUserId);
    redirect(`/company/payroll?${params.toString()}`);
  }
  const targetMonth = requestedMonth;
  // 締め日が末日でない会社は、給料明細の対象期間を画面に出す
  const payrollPeriodInfo = await payrollPeriod(membership.companyId, targetMonth);
  const payrollPeriodRange = payrollPeriodInfo.rangeLabel;
  const payrollClosingLabel = closingDayLabel(payrollPeriodInfo.closingDay);
  // カレンダー/スタッフ詳細パネルと同様、カットオフ月そのものを見ている
  // 時だけバナーを出す（無料プランというだけで常時表示すると邪魔になる）。
  const atHistoryCutoff = minMonth !== null && targetMonth === minMonth;
  // TeeRAを使っていない（実体のない）派遣会社にタグ付けされているスタッフは
  // 実際の給与を派遣会社側が払う想定のため、ここでの給与計算対象からは
  // 除外する（誤ってここから給料明細を発行してしまわないように）。
  const payableStaff = allStaff.filter((s) => !s.viaAgencyRelationshipName);
  // チームマネージャー/リーダーは自チームのスタッフしか選べない（本部管理者/
  // 編集者は全社分）。
  const staff = isCompanyScopeAdmin(membership)
    ? payableStaff
    : payableStaff.filter((s) => s.teams.some((t) => membership.teamMemberships.some((tm) => tm.teamId === t.teamId)));

  type SlipData = {
    id: string;
    status: string;
    lines: { id: string; kind: string; description: string; hours: number; rate: number; amount: number }[];
    deductions: { id: string; label: string; amount: number }[];
    removedDeductions: { id: string; label: string; amount: number }[];
    paymentDay: string | null;
    issueDate: string | null;
    groupShiftLines: boolean;
    showWorkplace: boolean;
    pdfGroups: { orderKey: string; description: string; hours: number; unit: string | null; rate: number; amount: number; mixedRate: boolean; memberIds: string[] }[];
    lineOrder: string[];
    note: string | null;
    paidLeaveDaysUsed: number;
    paidLeaveDailyRate: number;
    paidLeaveBalance: number;
    paidLeaveNextGrantDate: string | null;
    paidLeaveConfirmedDates: string[];
    hidePaidLeave: boolean;
    totals: ReturnType<typeof getTotals>;
    issues: { id: string; issuedAt: string; chargedTee: boolean; hidden: boolean }[];
    unresolved: {
      shiftId: string;
      workReportId: string;
      date: string;
      taskName: string;
      source: "workReport" | "shift";
      companyRelationshipId: string | null;
      rateId: string | null;
      rateStartsFrom: string | null;
      workplaceName?: string;
    }[];
    // 発行した後に直している時：今の単価・業務報告で計算し直すと変わるもの
    recalc: SlipRecalcItem[];
    invoicedShiftCount: number;
    contractNotice: SalaryContractNotice | null;
    excludedShifts: (Awaited<ReturnType<typeof listExcludedSalaryShifts>>[number] & { earlier?: boolean })[];
    // 業務委託の契約の仮スタッフ（確認を依頼せず、会社が支払明細を発行する）
    proxyContractor: boolean;
    // 前の月までに明細に入っていない承認済みの勤務（入れる／❌）
    missedShifts: Awaited<ReturnType<typeof listMissedEarlierShifts>>;
    // この明細の期間の、まだ承認されていない勤務
    unapprovedWork: Awaited<ReturnType<typeof listUnapprovedWork>>;
    excludedLines: ReturnType<typeof excludedLineItems>;
    monthCancellations: Awaited<ReturnType<typeof listPayrollCancellations>>;
    // 業務委託の人：支払明細の内容でスタッフに確認してもらい、請求書にする（雇用の人は null）
    staffRequest: {
      state: "NONE" | "REQUESTED" | "INVOICED" | "FIX";
      // スタッフが発行した後に、会社が直している途中
      revising: boolean;
      fixReason: string | null;
      messages: Awaited<ReturnType<typeof listStaffInvoiceMessages>>;
      // スタッフが発行した請求書（発行履歴に出す。直している間は、前に発行したもの）
      issued: { invoiceId: string; issuedAt: string } | null;
      costNote: string | null;
      taxExclusive: boolean;
      // 会社が決めた項目（設定＞手当の「業務委託の請求書で選ぶ」）。＋追加で選べる
      presets: { name: string; unitPrice: number | null; isDeduction: boolean }[];
    } | null;
  };

  let slipData: SlipData | null = null;
  // 業務委託の人の支払明細の対象期間（「◯日まで」・次の分を作る）
  let slipPeriod: {
    slipId: string;
    firstDay: string;
    lastDay: string;
    monthLastDay: string;
    label: string;
    partial: boolean;
    editable: boolean;
    canCreateNext: boolean;
    nextFromDay: string | null;
  } | null = null;
  const targetStaffTeamIds = staffUserId
    ? (await prisma.teamMembership.findMany({ where: { userId: staffUserId }, select: { teamId: true } })).map((r) => r.teamId)
    : [];
  // タグ付きスタッフはURL直指定でも給与計算の対象にしない（ピッカーの
  // 除外だけでは、?staff=idを直接開かれた場合に素通りしてしまうため）。
  const isPayableStaff = payableStaff.some((s) => s.userId === staffUserId);
  if (staffUserId && isPayableStaff && canManageAny(membership, targetStaffTeamIds)) {
    const slip = await getOrCreateSalarySlip({
      companyId: membership.companyId,
      staffUserId,
      targetMonth,
      sequence: slipSequence,
    });
    const totals = getTotals(slip);
    const issues = await prisma.salarySlipIssue.findMany({
      where: { salarySlipId: slip.id },
      orderBy: { issuedAt: "desc" },
    });
    const staffMembership = await prisma.companyMembership.findFirstOrThrow({
      where: { companyId: membership.companyId, userId: staffUserId },
      select: { paidLeaveBalance: true, nextPaidLeaveGrantDate: true, contractorTaxExclusive: true },
    });
    const isContractorSlip = (await getEmploymentType(slip.companyId, slip.staffUserId, slip.targetMonth)) === "CONTRACTOR";
    // 仮スタッフ（ログインできない）は確認できないので、会社が支払明細を発行する
    const staffConfirms = isContractorSlip && (await usesStaffConfirmation(slip));
    if (isContractorSlip) {
      const range = await salarySlipRange(slip);
      const isLatest =
        (await prisma.salarySlip.count({
          where: { companyId: slip.companyId, staffUserId: slip.staffUserId, targetMonth: slip.targetMonth, sequence: { gt: slip.sequence } },
        })) === 0;
      const next = slip.status !== "DRAFT" && isLatest ? await nextSalarySlipStart(slip) : null;
      slipPeriod = {
        slipId: slip.id,
        firstDay: range.firstDay,
        lastDay: range.lastDay,
        monthLastDay: range.monthLastDay,
        // 「〜12/31までの勤務」「2枚目・〜12/15までの勤務」（始まりは前の月の残りを入れることもあるので書かない）
        label: `${slip.sequence > 1 ? `${slip.sequence}枚目・` : ""}${range.untilLabel}までの勤務`,
        partial: range.partLabel !== null || slip.sequence > 1,
        editable: slip.status === "DRAFT" && isLatest && !(await prisma.staffInvoice.count({ where: { sourceSalarySlipId: slip.id, lastIssued: { not: Prisma.DbNull } } })),
        canCreateNext: next !== null,
        nextFromDay: next?.fromDay ?? null,
      };
    }
    const linkedInvoice = staffConfirms ? await prisma.staffInvoice.findUnique({ where: { sourceSalarySlipId: slip.id } }) : null;
    const issuedInvoiceAt = slip.status === "INVOICED" ? linkedInvoice?.submittedAt : parseLastIssued(linkedInvoice?.lastIssued)?.invoice.submittedAt;
    const slipQuota = staffConfirms ? await pdfQuotaRemaining(membership.companyId, targetMonth) : null;
    // 残業の行がある勤務（勤務の行は残業の前までなので、「丸めて計算」は出さない）
    const overtimeShiftIds = new Set(slip.lines.filter((l) => l.kind === "OVERTIME" && l.shiftId).map((l) => l.shiftId!));
    // 時給の行で、丸める前の実働（分）。丸めで時間が変わった行に「実働 7:53 を丸めて計算」と出す
    const rawMinutesByShift = new Map(
      (
        await prisma.workReport.findMany({
          where: { shiftId: { in: slip.lines.filter((l) => l.kind === "SHIFT" && l.shiftId).map((l) => l.shiftId!) } },
          select: { shiftId: true, computedMinutes: true },
        })
      ).map((r) => [r.shiftId, r.computedMinutes]),
    );
    slipData = {
      id: slip.id,
      status: slip.status,
      // 勤務の行は日付順、手当の行はその日の勤務のすぐ下、手で足した行は最後
      lines: [...slip.lines].sort((x, y) => {
        // 月給の行がいちばん上、手で足した行はいちばん下
        const rank = (l: { kind: string; autoKey: string | null }) => (l.autoKey ? -1 : l.kind === "CUSTOM" ? 1 : 0);
        if (rank(x) !== rank(y)) return rank(x) - rank(y);
        if (x.kind === "CUSTOM") return 0;
        const d = x.description.slice(0, 10).localeCompare(y.description.slice(0, 10));
        if (d !== 0) return d;
        // 同じ日：勤務 → 残業 → 手当・キャンセル補償
        const sub = (k: string) => (k === "OVERTIME" ? 1 : k === "ALLOWANCE" || k === "CANCEL_PAY" ? 2 : 0);
        return sub(x.kind) - sub(y.kind);
      }).map((l) => ({
        id: l.id,
        kind: l.kind,
        description: l.description,
        hours: l.hours,
        rate: l.rate,
        amount: l.amount,
        rawMinutes:
          l.kind === "SHIFT" && l.shiftId && !l.description.includes("（日給）") && !l.isManuallyEdited && !overtimeShiftIds.has(l.shiftId)
            ? (rawMinutesByShift.get(l.shiftId) ?? null)
            : null,
      })),
      deductions: slip.deductions as { id: string; label: string; amount: number }[],
      removedDeductions: slip.status === "DRAFT" ? ((slip.removedDeductions as { id: string; label: string; amount: number }[]) ?? []) : [],
      paymentDay: slip.paymentDay,
      issueDate: slip.issueDate,
      groupShiftLines: slip.groupShiftLines,
      showWorkplace: slip.showWorkplace,
      // 「まとめる」の時の、PDFと同じまとめた行（▲▼で並べ替える。並び順は lineOrder）と、その中の明細の行
      pdfGroups: buildSalarySlipPdfGroups(slip.lines, await resolveWorkplaceNamesByShiftId(slip.lines.map((l) => l.shiftId).filter((id): id is string => Boolean(id))), {
        groupShiftLines: true,
        showWorkplace: slip.showWorkplace,
      }).map(({ row, members }) => ({
        orderKey: salarySlipPdfLineKey(row),
        description: row.description,
        hours: Math.round(row.hours * 100) / 100,
        unit: row.unit ?? null,
        rate: row.rate,
        amount: row.amount,
        mixedRate: row.mixedRate ?? false,
        memberIds: members.map((m) => m.id),
      })),
      lineOrder: Array.isArray(slip.lineOrder) ? slip.lineOrder.filter((k): k is string => typeof k === "string") : [],
      note: slip.note,
      paidLeaveDaysUsed: slip.paidLeaveDaysUsed,
      paidLeaveDailyRate: slip.paidLeaveDailyRate,
      paidLeaveBalance: staffMembership.paidLeaveBalance,
      paidLeaveNextGrantDate: staffMembership.nextPaidLeaveGrantDate
        ? staffMembership.nextPaidLeaveGrantDate.toISOString().slice(0, 10)
        : null,
      // スタッフが有給休暇で申請し、会社が確定した日（この明細の月の分。使用日数の目安）
      paidLeaveConfirmedDates: await confirmedPaidLeaveDatesForMonth(slip.companyId, slip.staffUserId, slip.targetMonth),
      // 有給休暇は雇用の契約の人のもの。業務委託の契約（支払明細）の人は、有給の記録も使用もなければ欄を出さない
      hidePaidLeave:
        slip.paidLeaveDaysUsed === 0 &&
        staffMembership.paidLeaveBalance === 0 &&
        !staffMembership.nextPaidLeaveGrantDate &&
        isContractorSlip,
      totals,
      issues: issues.map((i) => ({ id: i.id, issuedAt: i.issuedAt.toISOString(), chargedTee: i.chargedTee, hidden: i.hiddenAt !== null })),
      unresolved: slip.unresolved,
      recalc: await listSlipRecalc(slip.id),
      invoicedShiftCount: slip.invoicedCount,
      contractNotice: slip.status === "DRAFT" ? await salaryContractNotice({ companyId: slip.companyId, staffUserId: slip.staffUserId, targetMonth: slip.targetMonth }) : null,
      excludedShifts:
        slip.status === "DRAFT"
          ? await (async () => {
              const periodStart = (await payrollPeriod(slip.companyId, slip.targetMonth)).start.toISOString().slice(0, 10);
              return (await listExcludedSalaryShifts(slip.id)).map((x) => ({ ...x, earlier: x.date < periodStart }));
            })()
          : [],
      // 前の月までの入れ忘れは、その月の1枚目の明細にだけ出す
      missedShifts: slip.status === "DRAFT" && slip.sequence === 1 ? await listMissedEarlierShifts(slip) : [],
      unapprovedWork: slip.status === "DRAFT" ? await listUnapprovedWork({ companyId: slip.companyId, staffUserId: slip.staffUserId, ...(await slipWorkRange(slip)) }) : [],
      excludedLines: slip.status === "DRAFT" ? excludedLineItems(slip.excludedLineKeys) : [],
      // この月のキャンセル（まだキャンセル補償を明細に入れていないもの）
      monthCancellations:
        slip.status === "DRAFT" ? await listPayrollCancellations({ companyId: slip.companyId, staffUserId: slip.staffUserId, targetMonth: slip.targetMonth, excludedShiftIds: slip.excludedShiftIds }) : [],
      proxyContractor: isContractorSlip && !staffConfirms,
      staffRequest: staffConfirms
        ? {
            state:
              slip.status === "REQUESTED" ? "REQUESTED" : slip.status === "INVOICED" ? "INVOICED" : linkedInvoice?.returnReason && slip.status === "DRAFT" ? "FIX" : "NONE",
            revising: slip.status === "DRAFT" && Boolean(linkedInvoice?.lastIssued),
            fixReason: linkedInvoice?.returnReason ?? null,
            messages: linkedInvoice ? await listStaffInvoiceMessages(linkedInvoice.id, "COMPANY", company.name) : [],
            issued:
              linkedInvoice && issuedInvoiceAt && (slip.status === "INVOICED" || slip.status === "DRAFT")
                ? { invoiceId: linkedInvoice.id, issuedAt: issuedInvoiceAt.toISOString() }
                : null,
            costNote:
              (await salarySlipRequestCost({ ...slip, staffInvoice: linkedInvoice })) === "free"
                ? null
                : slipQuota && (slipQuota.unlimited || (slipQuota.quota > 0 && slipQuota.remaining > 0))
                  ? "プランの無料枠を1件使います"
                  : "1Teeを使います",
            taxExclusive: staffMembership.contractorTaxExclusive,
            presets: (await listAllowances(slip.companyId, { allUsages: true }))
              .filter((a) => a.usage === "INVOICE" && (a.staffUserIds.length === 0 || a.staffUserIds.includes(slip.staffUserId)))
              .map((a) => ({ name: a.name, unitPrice: a.amountType === "FIXED" ? a.staffAmount : null, isDeduction: a.isDeduction })),
          }
        : null,
    };
  }

  // 対象月の一覧 — 月とスタッフ選択は別物なので、表示中の月に存在する
  // 明細（下書き/発行済み）を「下書き中」「発行履歴」に分けて表示する。
  // チームマネージャー/リーダーは自チームのスタッフ分だけに絞る。
  const accessibleStaffIds = new Set(staff.map((s) => s.userId));
  const slipsThisMonth = (await listSalarySlipsForCompany(membership.companyId, targetMonth)).filter((s) =>
    accessibleStaffIds.has(s.staffUserId),
  );
  const pdfQuota = await pdfQuotaRemaining(membership.companyId, targetMonth);
  // スタッフが請求書として発行した支払明細は、請求書の方を発行履歴に出す
  const draftSlips = slipsThisMonth.filter((s) => s.status === "DRAFT" || s.status === "REQUESTED");
  const issuedSlips = slipsThisMonth.filter((s) => s.status === "ISSUED");
  // 前の月までの入れ忘れがあるスタッフ（下書き中の一覧に「入れ忘れあり」と出す）
  // 前の月を途中までにした（週払い）残りは「前の月の残りあり」、それ以外は「入れ忘れあり」
  const missedChipBySlipId = new Map(
    (
      await Promise.all(
        draftSlips
          .filter((s) => s.status === "DRAFT" && s.sequence === 1)
          .map(async (s) => {
            const missed = await listMissedEarlierShifts(s);
            if (missed.length === 0) return null;
            const chip: string = missed.some((m) => !m.leftover) ? "入れ忘れあり" : "前の月の残りあり";
            return [s.id, chip] as const;
          }),
      )
    ).filter((x): x is readonly [string, string] => x !== null),
  );
  // 週払い：「（2枚目）12/8〜12/14」と、次の分を作れる明細（業務委託の人の、確認を依頼した・発行したいちばん後の明細）
  const partLabels = await salarySlipPartLabels(slipsThisMonth);
  const slipById = new Map(slipsThisMonth.map((s) => [s.id, s]));
  const slipHref = (s: { staffUserId: string; sequence: number }) =>
    `/company/payroll?month=${targetMonth}&staff=${s.staffUserId}${s.sequence > 1 ? `&seq=${s.sequence}` : ""}`;
  const nextFromBySlipId = new Map<string, string>();
  for (const s of slipsThisMonth) {
    if (s.status === "DRAFT" || slipsThisMonth.some((o) => o.staffUserId === s.staffUserId && o.sequence > s.sequence)) continue;
    if ((await getEmploymentType(s.companyId, s.staffUserId, s.targetMonth)) !== "CONTRACTOR") continue;
    const next = await nextSalarySlipStart(s);
    if (!next) continue;
    const [, m, d] = next.fromDay.split("-").map(Number);
    nextFromBySlipId.set(s.id, `${m}/${d}`);
  }
  // ＋新しく作成の選択肢。この月に明細がある人は、いちばん後の明細の状態も出す
  // （週払いは次の分を作り、それ以外は今ある明細を開く）
  const latestSlipByStaff = new Map<string, (typeof slipsThisMonth)[number]>();
  for (const s of slipsThisMonth) {
    if (s.sequence > (latestSlipByStaff.get(s.staffUserId)?.sequence ?? 0)) latestSlipByStaff.set(s.staffUserId, s);
  }
  const createOptions: CreateRecordOption[] = staff.map((s) => {
    const slip = latestSlipByStaff.get(s.userId);
    if (!slip) return { id: s.userId, name: s.name };
    const fromLabel = nextFromBySlipId.get(slip.id);
    return {
      id: s.userId,
      name: s.name,
      existing: { chip: slip.status === "ISSUED" ? "発行済み" : slip.status === "REQUESTED" ? "確認待ち" : "下書き", href: slipHref(slip) },
      ...(fromLabel ? { next: { slipId: slip.id, fromLabel } } : {}),
    };
  });
  const selectedStaffName = staffUserId ? (allStaff.find((s) => s.userId === staffUserId)?.name ?? "") : "";

  // 業務委託のスタッフから届いた請求書（自分が扱えるスタッフの分だけ）
  const receivedInvoices = await listReceivedStaffInvoices(membership.companyId, targetMonth, accessibleStaffIds);
  // 承認するまで（確認待ち・差し戻し中）は「業務委託のスタッフから届いた請求書」の欄、承認したら「発行履歴」に移す
  const approvedInvoices = receivedInvoices.filter((inv) => inv.status === "APPROVED");
  // 「振込済み」の記録。使ったことが無い会社には「振込済みを記録する」だけ出す
  const canMarkPaid = new Set(staff.filter((s) => canManageAny(membership, s.teams.map((t) => t.teamId))).map((s) => s.userId));
  const slipPaid = new Map(issuedSlips.map((s) => [s.id, paidState(s, getTotals(s).net)]));
  const invoicePaid = new Map(approvedInvoices.map((i) => [i.id, paidState(i, i.total)]));
  const paidRows = [...slipPaid.values(), ...invoicePaid.values()];
  const usedPaid = await usedPayrollPaid(membership.companyId, targetMonth);
  const unpaidSlips = issuedSlips.filter((s) => canMarkPaid.has(s.staffUserId) && !slipPaid.get(s.id)!.paid);
  const unpaidInvoices = approvedInvoices.filter((i) => canMarkPaid.has(i.staffUserId) && !invoicePaid.get(i.id)!.paid);
  const unpaidLabel = `${new Set([...unpaidSlips, ...unpaidInvoices].map((r) => r.staffUserId)).size}人・${(
    unpaidSlips.reduce((sum, s) => sum + slipPaid.get(s.id)!.amount, 0) + unpaidInvoices.reduce((sum, i) => sum + i.total, 0)
  ).toLocaleString()}円`;
  const receivedRows = await Promise.all(
    receivedInvoices.filter((inv) => inv.status !== "APPROVED").map(async (inv) => ({
      id: inv.id,
      staffName: inv.staff.name,
      status: inv.status,
      opened: inv.chargeSettledAt != null,
      freeToOpen: (await staffInvoiceOpenCost(inv)) === "free",
      sequence: inv.sequence,
      periodRangeLabel: inv.periodRangeLabel,
    })),
  );
  const invoicedStaffIds = await approvedStaffInvoiceStaffIds(membership.companyId, targetMonth);
  // 前の仕組み（スタッフが作って出す）で届いた請求書がある時だけ「届いた請求書」の欄を出す
  const showReceivedSection = receivedRows.length > 0;
  // 開いた（1件分を精算した）請求書だけ中身を見られる
  const openedInvoice = staffInvoiceId ? receivedInvoices.find((i) => i.id === staffInvoiceId && i.chargeSettledAt) : undefined;
  const openedWorkLines = openedInvoice ? (openedInvoice.workLines as ComputedWorkLine[]) : [];
  const openedWorkplaces = await resolveWorkplaceNamesByShiftId(openedWorkLines.map((l) => l.shiftId));
  // 確認待ちの請求書は、今の単価と合っているかを確かめる（単価を直した時は差し戻して出し直してもらう）
  const rateCheck = openedInvoice && openedInvoice.status === "SUBMITTED" ? await checkStaffInvoiceRates(openedInvoice) : null;
  const openedMessages = openedInvoice ? await listStaffInvoiceMessages(openedInvoice.id, "COMPANY", company.name) : [];
  const invoiceDetail: ReceivedInvoiceDetail | null = openedInvoice
    ? {
        id: openedInvoice.id,
        staffName: openedInvoice.staff.name,
        targetMonth: openedInvoice.targetMonth,
        status: openedInvoice.status,
        submittedAt: new Date(openedInvoice.submittedAt!.getTime() + 9 * 3600e3).toISOString().slice(0, 10),
        periodRangeLabel: openedInvoice.periodRangeLabel,
        // 「2026-11-18 〇〇ゴルフ場（キャディ）」／業務内容だけなら「2026-11-18 キャディ」（PDFと同じ書き方）
        lines: openedWorkLines.map((l) => ({
          ...l,
          // 手当の行は「2026-11-18 帯同手当」のまま
          label:
            l.kind === "ALLOWANCE" || l.kind === "CANCEL_PAY" || l.kind === "OVERTIME"
              ? l.description
              : `${l.description.slice(0, 10)} ${workLineLabel(l.description, openedWorkplaces.get(l.shiftId) ?? null, openedInvoice.showWorkplace)}`,
          isDaily: l.description.endsWith("（日給）"),
          isAllowance: l.kind === "ALLOWANCE" || l.kind === "CANCEL_PAY",
        })),
        showWorkplace: openedInvoice.showWorkplace,
        expenses: sanitizeExpenses(openedInvoice.expenses),
        note: openedInvoice.note,
        issuerName: openedInvoice.issuerName,
        issuerAddress: openedInvoice.issuerAddress,
        registrationNumber: openedInvoice.registrationNumber,
        bankLine: openedInvoice.bankName
          ? [openedInvoice.bankName, openedInvoice.branchName, openedInvoice.accountType, openedInvoice.accountNumber, openedInvoice.accountHolderName].filter(Boolean).join(" ")
          : null,
        withholding: openedInvoice.withholding,
        taxExclusive: openedInvoice.taxExclusive,
        workSubtotal: openedInvoice.workSubtotal,
        taxAmount: openedInvoice.taxAmount,
        withholdingAmount: openedInvoice.withholdingAmount,
        expensesTotal: openedInvoice.expensesTotal,
        total: openedInvoice.total,
        returnReason: openedInvoice.returnReason,
        messages: openedMessages,
        staffUserId: openedInvoice.staffUserId,
        rateChanged: rateCheck?.changed ?? [],
        rateUnresolved: rateCheck?.unresolved ?? [],
      }
    : null;

  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-8 sm:py-10">
      <FinanceTabs active="payroll" invoicesEnabled={company.agencyEnabled} />

      {atHistoryCutoff ? (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-accent/10 px-3 py-2 text-xs text-primary">
          <span>無料プランでは過去データの閲覧は直近3ヶ月までです。それ以前を見るにはプランのアップグレードが必要です。</span>
          <Link href="/company/wallet" className="shrink-0 font-semibold underline whitespace-nowrap">
            プランをアップグレードする
          </Link>
        </div>
      ) : null}

      <MonthNavBar basePath="/company/payroll" targetMonth={targetMonth} minMonth={minMonth} todayMonth={currentMonth()} />

      {invoiceDetail ? (
        <>
          <Link href={`/company/payroll?month=${targetMonth}`} className="mb-4 inline-block text-sm text-primary underline">
            ← 一覧に戻る
          </Link>
          <ReceivedStaffInvoiceView invoice={invoiceDetail} />
        </>
      ) : slipData ? (
        <>
          <Link href={`/company/payroll?month=${targetMonth}`} className="mb-4 inline-block text-sm text-primary underline">
            ← 一覧に戻る
          </Link>
          {!slipPeriod && payrollPeriodRange ? (
            <p className="mb-3 rounded-lg bg-sky-50 px-3 py-2 text-xs text-sky-900" data-testid="payroll-period-range">
              対象期間：{payrollPeriodRange}（{payrollClosingLabel}）
            </p>
          ) : null}
          <SalarySlipEditor
            staffUserId={staffUserId!}
            slip={slipData}
            periodSlot={slipPeriod ? <SlipPeriodLine {...slipPeriod} /> : null}
            staffName={selectedStaffName}
            willUseFreeQuota={pdfQuota.unlimited || (pdfQuota.quota > 0 && pdfQuota.remaining > 0)}
            pdfQuota={
              pdfQuota.unlimited || pdfQuota.quota > 0
                ? { remaining: pdfQuota.remaining, quota: pdfQuota.quota, unlimited: pdfQuota.unlimited, monthLabel: `${Number(targetMonth.slice(5, 7))}月分` }
                : null
            }
          />
          {slipData.staffRequest?.issued ? (
            <IssueHistory
              kind="staffInvoice"
              docId={slipData.staffRequest.issued.invoiceId}
              issues={[{ id: slipData.staffRequest.issued.invoiceId, issuedAt: slipData.staffRequest.issued.issuedAt }]}
            />
          ) : null}
          {slipData.issues.length ? <IssueHistory kind="salary" docId={slipData.id} issues={slipData.issues} /> : null}
        </>
      ) : (
        <>
          <section>
            <div className="mb-3 flex items-center justify-between">
              <h2 className="font-serif-jp text-lg font-bold text-primary">下書き中</h2>
              <CreateRecordButton
                basePath="/company/payroll"
                targetMonth={targetMonth}
                paramName="staff"
                label="スタッフ"
                options={createOptions}
              />
            </div>
            {draftSlips.length === 0 ? (
              <p className="text-sm text-muted">下書き中の給与明細はありません。</p>
            ) : (
              <ul className="flex flex-col gap-1">
                {draftSlips.map((slip) => (
                  <li key={slip.id} className="flex flex-col gap-1" data-testid="draft-slip-row">
                    {/* 名前の行。「＋次の分を作る」はスマホで名前がつぶれないよう、その下に右寄せで出す */}
                    <div className="flex items-center gap-1">
                    <Link
                      href={slipHref(slip)}
                      className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-border bg-white/60 px-4 py-2.5 text-sm hover:bg-background"
                    >
                      {/* 名前と札を1行にそろえる（長い名前は…で切る） */}
                      <span className="min-w-0 flex-1 truncate font-medium">
                        {slip.staff.name}
                        {partLabels.get(slip.id) ? (
                          <span className="ml-1.5 text-xs font-normal text-muted" data-testid="slip-part-label">
                            {partLabels.get(slip.id)}
                          </span>
                        ) : null}
                      </span>
                      {slip.status === "REQUESTED" ? (
                        <span className="shrink-0 whitespace-nowrap rounded-full bg-amber-100 px-2 py-0.5 text-[11px] text-amber-900">スタッフの確認待ち</span>
                      ) : slip.staffInvoice?.returnReason ? (
                        <span className="shrink-0 whitespace-nowrap rounded-full bg-red-100 px-2 py-0.5 text-[11px] text-red-800">直してほしい</span>
                      ) : slip.issues.length > 0 || slip.staffInvoice?.lastIssued ? (
                        <span className="shrink-0 whitespace-nowrap rounded-full bg-accent/20 px-2 py-0.5 text-[11px] text-accent">修正中</span>
                      ) : null}
                      {missedChipBySlipId.has(slip.id) ? (
                        <span className="shrink-0 whitespace-nowrap rounded-full bg-amber-100 px-2 py-0.5 text-[11px] text-amber-900" data-testid="missed-shifts-chip">
                          {missedChipBySlipId.get(slip.id)}
                        </span>
                      ) : null}
                      {invoicedStaffIds.has(slip.staffUserId) ? (
                        <span className="shrink-0 whitespace-nowrap rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] text-emerald-800">
                          請求書受取済み
                        </span>
                      ) : null}
                    </Link>
                    {slip.status === "DRAFT" && !slipsThisMonth.some((o) => o.staffUserId === slip.staffUserId && o.sequence > slip.sequence) ? <DraftSlipActions slipId={slip.id} staffName={slip.staff.name} revising={slip.issues.length > 0 || Boolean(slip.staffInvoice?.lastIssued)} invoice={Boolean(slip.staffInvoice?.lastIssued)} /> : null}
                    </div>
                    {nextFromBySlipId.has(slip.id) ? (
                      <div className="flex justify-end">
                        <CreateNextSlipButton slipId={slip.id} fromLabel={nextFromBySlipId.get(slip.id)!} />
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {showReceivedSection ? (
            <ReceivedStaffInvoiceList
              rows={receivedRows}
              targetMonth={targetMonth}
              quota={{ remaining: pdfQuota.remaining, unlimited: pdfQuota.unlimited, quota: pdfQuota.quota }}
            />
          ) : null}
          <section className="mt-10">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="font-serif-jp text-lg font-bold text-primary">発行履歴</h2>
              {issuedSlips.length > 0 || approvedInvoices.length > 0 ? (
                <div className="flex flex-wrap justify-end gap-2">
                  {/* 振り込む人と金額の一覧（振り込んだら手書きでチェックする用） */}
                  <PdfLink
                    href={`/api/salary-slips/transfer-list?month=${targetMonth}`}
                    className="rounded-lg border border-primary px-3 py-1.5 text-xs text-primary hover:bg-primary/5"
                  >
                    振込一覧PDF
                  </PdfLink>
                  <PdfLink
                    href={`/api/salary-slips/bulk-pdf?month=${targetMonth}`}
                    className="rounded-lg border border-primary px-3 py-1.5 text-xs text-primary hover:bg-primary/5"
                  >
                    一括PDFダウンロード
                  </PdfLink>
                </div>
              ) : null}
            </div>
            {issuedSlips.length === 0 && approvedInvoices.length === 0 ? (
              <p className="text-sm text-muted">この月に発行された給与明細はありません。</p>
            ) : (
              <PaidMode
                key={targetMonth}
                kind="slip"
                used={usedPaid}
                summary={
                  unpaidSlips.length + unpaidInvoices.length > 0 ? (
                    <>
                      <span>未振込 {unpaidLabel}</span>
                      <MarkAllPaidButton
                        slips={unpaidSlips.map((s) => ({ salarySlipId: s.id, paidAmount: slipPaid.get(s.id)!.amount }))}
                        invoices={unpaidInvoices.map((i) => ({ invoiceId: i.id, paidAmount: i.total }))}
                        label={paidRows.some((r) => r.paid) ? "残りも振込済みにする" : "全員を振込済みにする"}
                        message={`未振込の${unpaidLabel}を、振込済みにしますか？`}
                      />
                    </>
                  ) : paidRows.some((r) => r.diff !== 0) ? (
                    <span className="text-red-700">振込の後に金額が変わった人がいます</span>
                  ) : (
                    <span>すべて振込済み</span>
                  )
                }
              >
              <PaidSortedList rows={[
                ...approvedInvoices.map((inv) => ({ id: inv.id, rank: paidRank(invoicePaid.get(inv.id)!), node: (
                  <li key={inv.id} className={ISSUED_ROW_CLASS} data-testid="issued-row">
                    <div className="min-w-0 flex-1">
                    <Link
                      href={
                        // 支払明細から作った請求書は、その支払明細の画面で見る
                        inv.sourceSalarySlipId
                          ? slipHref(slipById.get(inv.sourceSalarySlipId) ?? { staffUserId: inv.staffUserId, sequence: 1 })
                          : `/company/payroll?month=${targetMonth}&staffInvoice=${inv.id}`
                      }
                      className="block font-medium text-primary"
                    >
                      {/* 左に名前と期間、右に金額と札で、2段に収める（スマホで名前がつぶれないように） */}
                      <span className="block truncate underline">{inv.staff.name}</span>
                      {/* 週払いなどで同じ人の請求書が何枚もある時は、どの期間の分かを添えて見分けられるようにする */}
                      {approvedInvoices.filter((x) => x.staffUserId === inv.staffUserId).length > 1 ? (
                        <span className="mt-0.5 block whitespace-nowrap text-xs font-normal text-muted" data-testid="invoice-work-range">
                          {workRangeLabel(inv.workLines)}
                        </span>
                      ) : null}
                    </Link>
                    <PaidNote kind="staffInvoice" id={inv.id} state={invoicePaid.get(inv.id)!} />
                    </div>
                    <span className="flex shrink-0 flex-col items-end gap-0.5 tabular-nums text-muted">
                      {inv.total.toLocaleString()}円
                      <span className="whitespace-nowrap rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] leading-none text-emerald-800">請求書</span>
                    </span>
                    {canMarkPaid.has(inv.staffUserId) ? <PaidCheck kind="staffInvoice" id={inv.id} name={inv.staff.name} state={invoicePaid.get(inv.id)!} /> : null}
                    <PdfLink href={`/api/staff-invoices/${inv.id}/pdf`} className={PDF_BUTTON_CLASS}>
                      PDF
                    </PdfLink>
                  </li>
                ) })),
                ...issuedSlips.map((slip) => {
                  // 一覧にはこのスタッフの最新発行分のPDFだけを出す。過去分は
                  // 詳細（編集画面）の発行履歴から辿れる。
                  const latestIssue = slip.issues.reduce((latest, i) =>
                    i.issuedAt > latest.issuedAt ? i : latest,
                  );
                  return { id: slip.id, rank: paidRank(slipPaid.get(slip.id)!), node: (
                    // 名前・金額・PDFを1行にそろえる（発行日時はPDFに書いてあるので一覧には出さない）
                    <li key={slip.id} className={ISSUED_ROW_CLASS} data-testid="issued-row">
                      <div className="min-w-0 flex-1">
                      <Link href={slipHref(slip)} className="block font-medium text-primary">
                        <span className="block truncate underline">{slip.staff.name}</span>
                        {partLabels.get(slip.id) ? <span className="block text-xs font-normal text-muted">{partLabels.get(slip.id)}</span> : null}
                      </Link>
                      <PaidNote kind="slip" id={slip.id} state={slipPaid.get(slip.id)!} />
                      </div>
                      <span className="shrink-0 tabular-nums text-muted">{getTotals(slip).net.toLocaleString()}円</span>
                      {canMarkPaid.has(slip.staffUserId) ? <PaidCheck kind="slip" id={slip.id} name={slip.staff.name} state={slipPaid.get(slip.id)!} /> : null}
                      <PdfLink href={`/api/salary-slips/${slip.id}/pdf?issueId=${latestIssue.id}`} className={PDF_BUTTON_CLASS}>
                        PDF
                      </PdfLink>
                    </li>
                  ) };
                }),
              ]} />
              </PaidMode>
            )}
          </section>
        </>
      )}
    </main>
  );
}
