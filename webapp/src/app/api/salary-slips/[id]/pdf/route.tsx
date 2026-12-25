import { renderToBuffer } from "@react-pdf/renderer";
import { pdfTitle, pdfMonthLabel, pdfDispositionHeaders } from "@/lib/pdfTitle";
import { isMonthHiddenByFreePlan, freePlanHiddenResponse } from "@/lib/domain/plans";
import { verifySession, getActiveMembership } from "@/lib/auth/session";
import { prisma } from "@/lib/prisma";
import { canManageAny } from "@/lib/auth/permissions";
import { getStaffTeamIds } from "@/lib/domain/teams";
import { getTotals, getEmploymentType, salarySlipRange, buildSalarySlipPdfLines, orderSalarySlipPdfLines, resolveWorkplaceNamesByShiftId } from "@/lib/domain/payroll";
import { todayJst } from "@/lib/date";
import { isPaidLeaveConfigured } from "@/lib/domain/paidLeave";
import { SalarySlipDocument, type SalarySlipPdfData } from "@/lib/pdf/salarySlip";
import { previewInvoiceFromSlip, usesStaffConfirmation } from "@/lib/domain/staffInvoices";
import { renderStaffInvoicePdf } from "@/lib/pdf/renderStaffInvoicePdf";

export async function GET(request: Request, { params }: RouteContext<"/api/salary-slips/[id]/pdf">) {
  const { id } = await params;
  const { userId } = await verifySession();
  const membership = await getActiveMembership(userId);
  if (!membership) return new Response("forbidden", { status: 403 });

  const url = new URL(request.url);
  const issueId = url.searchParams.get("issueId");

  const slip = await prisma.salarySlip.findUnique({
    where: { id },
    include: { lines: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] }, staff: true, company: true },
  });
  if (!slip) return new Response("not found", { status: 404 });

  // 会社側：本部は全員分、チームのマネージャーは自分のチームの人の明細だけ
  const isCompanyMember =
    membership.companyId === slip.companyId &&
    (membership.role !== "STAFF" || canManageAny(membership, await getStaffTeamIds(slip.staffUserId)));
  // 会社側は無料プランなら直近3か月まで（スタッフ本人の明細は制限しない）
  if (isCompanyMember && (await isMonthHiddenByFreePlan(slip.companyId, slip.targetMonth))) return freePlanHiddenResponse();
  // スタッフ本人は、電子交付に同意していれば、発行済みの内容（最新の発行）だけ見られる（下書きは見せない）
  let effectiveIssueId = issueId;
  if (!isCompanyMember) {
    if (slip.staffUserId !== userId) return new Response("forbidden", { status: 403 });
    const own = await prisma.companyMembership.findFirst({
      where: { userId, companyId: slip.companyId },
      select: { payslipEConsentAt: true },
    });
    if (!own?.payslipEConsentAt) return new Response("forbidden", { status: 403 });
    const latest = await prisma.salarySlipIssue.findFirst({ where: { salarySlipId: slip.id }, orderBy: { issuedAt: "desc" } });
    if (!latest) return new Response("not found", { status: 404 });
    if (!effectiveIssueId) effectiveIssueId = latest.id;
  }

  // 業務委託の人の見本は、スタッフが発行する請求書の形で出す（会社の画面だけ。保存・共有のボタンは出さない）
  if (!effectiveIssueId && slip.status !== "ISSUED" && (await usesStaffConfirmation(slip))) {
    const preview = await previewInvoiceFromSlip(slip.id);
    const buffer = await renderStaffInvoicePdf(preview, { watermarked: slip.status !== "INVOICED" });
    return new Response(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/pdf",
        ...pdfDispositionHeaders(
          pdfTitle(["請求書", pdfMonthLabel(slip.targetMonth), slip.staff.name, slip.sequence > 1 ? `${slip.sequence}枚目` : null]),
          `invoice-${slip.targetMonth}.pdf`,
        ),
      },
    });
  }

  let data: SalarySlipPdfData;
  if (effectiveIssueId) {
    const issue = await prisma.salarySlipIssue.findUnique({ where: { id: effectiveIssueId } });
    if (!issue || issue.salarySlipId !== slip.id) return new Response("not found", { status: 404 });
    const snap = issue.snapshot as unknown as Record<string, unknown>;
    const employmentType = await getEmploymentType(slip.companyId, slip.staffUserId, snap.targetMonth as string);
    const snapLines = snap.lines as { kind?: string; shiftId?: string | null; description: string; hours: number; rate: number; amount: number }[];
    const snapWorkplaceMap = await resolveWorkplaceNamesByShiftId(
      snapLines.map((l) => l.shiftId).filter((id): id is string => Boolean(id)),
    );
    data = {
      companyName: slip.company.name,
      companyAddress: slip.company.address,
      companyPhoneNumber: slip.company.phoneNumber,
      staffName: snap.staffName as string,
      targetMonth: snap.targetMonth as string,
      periodRangeLabel: (snap.periodRangeLabel as string | null | undefined) ?? null,
      issuedAt: (snap.issuedAt as string).slice(0, 10),
      paymentDay: (snap.paymentDay as string | null) ?? null,
      note: (snap.note as string | null) ?? null,
      isContractor: employmentType === "CONTRACTOR",
      lines: orderSalarySlipPdfLines(
        buildSalarySlipPdfLines(snapLines, snapWorkplaceMap, {
          groupShiftLines: (snap.groupShiftLines as boolean | undefined) ?? true,
          showWorkplace: (snap.showWorkplace as boolean | undefined) ?? true,
        }),
        // ▲▼の並び順は「まとめる」の時だけ（1件ずつは日付順）
        ((snap.groupShiftLines as boolean | undefined) ?? true) ? snap.lineOrder : [],
      ),
      deductions: snap.deductions as SalarySlipPdfData["deductions"],
      paidLeaveDaysUsed: snap.paidLeaveDaysUsed as number,
      paidLeaveDailyRate: snap.paidLeaveDailyRate as number,
      paidLeaveConfigured: Boolean(snap.paidLeaveConfigured),
      grossFromShifts: snap.grossFromShifts as number,
      paidLeaveAmount: snap.paidLeaveAmount as number,
      gross: snap.gross as number,
      totalDeductions: snap.totalDeductions as number,
      net: snap.net as number,
      watermarked: false,
    };
  } else {
    const totals = getTotals(slip);
    const employmentType = await getEmploymentType(slip.companyId, slip.staffUserId, slip.targetMonth);
    const membership = await prisma.companyMembership.findFirst({
      where: { companyId: slip.companyId, userId: slip.staffUserId },
      select: { nextPaidLeaveGrantDate: true, hireDateProvisional: true, paidLeaveBalance: true },
    });
    const liveWorkplaceMap = await resolveWorkplaceNamesByShiftId(
      slip.lines.map((l) => l.shiftId).filter((id): id is string => Boolean(id)),
    );
    data = {
      companyName: slip.company.name,
      companyAddress: slip.company.address,
      companyPhoneNumber: slip.company.phoneNumber,
      staffName: slip.staff.name,
      targetMonth: slip.targetMonth,
      periodRangeLabel: (await salarySlipRange(slip)).label,
      issuedAt: slip.issueDate && /^\d{4}-\d{2}-\d{2}$/.test(slip.issueDate) ? slip.issueDate : todayJst(),
      paymentDay: slip.paymentDay,
      note: slip.note,
      isContractor: employmentType === "CONTRACTOR",
      lines: orderSalarySlipPdfLines(
        buildSalarySlipPdfLines(slip.lines, liveWorkplaceMap, { groupShiftLines: slip.groupShiftLines, showWorkplace: slip.showWorkplace }),
        slip.groupShiftLines ? slip.lineOrder : [],
      ),
      deductions: slip.deductions as SalarySlipPdfData["deductions"],
      paidLeaveDaysUsed: slip.paidLeaveDaysUsed,
      paidLeaveDailyRate: slip.paidLeaveDailyRate,
      paidLeaveConfigured: isPaidLeaveConfigured(membership),
      ...totals,
      watermarked: true,
    };
  }

  const buffer = await renderToBuffer(<SalarySlipDocument data={data} />);

  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/pdf",
      ...pdfDispositionHeaders(
        pdfTitle([data.isContractor ? "支払明細" : "給料明細", pdfMonthLabel(data.targetMonth), data.staffName, slip.sequence > 1 ? `${slip.sequence}枚目` : null]),
        `salary-slip-${slip.targetMonth}.pdf`,
      ),
    },
  });
}
