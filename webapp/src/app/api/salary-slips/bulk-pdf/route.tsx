import { renderToBuffer } from "@react-pdf/renderer";
import { pdfFileName, pdfMonthLabel, pdfContentDisposition } from "@/lib/pdfFileName";
import { renderStaffInvoicePdf } from "@/lib/pdf/renderStaffInvoicePdf";
import { isMonthHiddenByFreePlan, freePlanHiddenResponse } from "@/lib/domain/plans";
import { PDFDocument } from "pdf-lib";
import { verifySession, getActiveMembership } from "@/lib/auth/session";
import { canManageAny, isCompanyScopeAdmin, isLeaderOnly } from "@/lib/auth/permissions";
import { listStaff } from "@/lib/domain/roster";
import { listSalarySlipsForCompany, getEmploymentType, buildSalarySlipPdfLines, orderSalarySlipPdfLines, resolveWorkplaceNamesByShiftId } from "@/lib/domain/payroll";
import { prisma } from "@/lib/prisma";
import { SalarySlipDocument, type SalarySlipPdfData } from "@/lib/pdf/salarySlip";

export async function GET(request: Request) {
  const { userId } = await verifySession();
  const membership = await getActiveMembership(userId);
  // 本部（管理者・編集者）は全員分、チームのマネージャーは自分のチームの人だけ。リーダー・スタッフは見られない
  if (!membership || (!isCompanyScopeAdmin(membership) && isLeaderOnly(membership))) return new Response("forbidden", { status: 403 });

  const url = new URL(request.url);
  const month = url.searchParams.get("month");
  if (!month) return new Response("month required", { status: 400 });
  if (await isMonthHiddenByFreePlan(membership.companyId, month)) return freePlanHiddenResponse();

  const allStaff = await listStaff(membership.companyId);
  const payableStaff = allStaff.filter((s) => !s.viaAgencyRelationshipName);
  const staff = isCompanyScopeAdmin(membership)
    ? payableStaff
    : payableStaff.filter((s) => canManageAny(membership, s.teams.map((t) => t.teamId)));
  const accessibleStaffIds = new Set(staff.map((s) => s.userId));

  const slipsThisMonth = (await listSalarySlipsForCompany(membership.companyId, month)).filter(
    (s) => s.status === "ISSUED" && accessibleStaffIds.has(s.staffUserId),
  );
  // 承認したスタッフの請求書（業務委託）も一緒にまとめる
  const approvedInvoices = (
    await prisma.staffInvoice.findMany({
      where: { companyId: membership.companyId, targetMonth: month, status: "APPROVED", submittedAt: { not: null } },
      include: { company: { select: { name: true } } },
      orderBy: { submittedAt: "asc" },
    })
  ).filter((inv) => accessibleStaffIds.has(inv.staffUserId));
  if (slipsThisMonth.length === 0 && approvedInvoices.length === 0) return new Response("no issued salary slips", { status: 404 });

  const company = await prisma.company.findUniqueOrThrow({ where: { id: membership.companyId } });

  const mergedPdf = await PDFDocument.create();
  for (const slip of slipsThisMonth) {
    const latestIssue = slip.issues.reduce((latest, i) => (i.issuedAt > latest.issuedAt ? i : latest));
    const snap = latestIssue.snapshot as unknown as Record<string, unknown>;
    const employmentType = await getEmploymentType(slip.companyId, slip.staffUserId, snap.targetMonth as string);
    const snapLines = snap.lines as { kind?: string; shiftId?: string | null; description: string; hours: number; rate: number; amount: number }[];
    const snapWorkplaceMap = await resolveWorkplaceNamesByShiftId(
      snapLines.map((l) => l.shiftId).filter((id): id is string => Boolean(id)),
    );
    const data: SalarySlipPdfData = {
      companyName: company.name,
      companyAddress: company.address,
      companyPhoneNumber: company.phoneNumber,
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
    const buffer = await renderToBuffer(<SalarySlipDocument data={data} />);
    const sourcePdf = await PDFDocument.load(buffer);
    const copiedPages = await mergedPdf.copyPages(sourcePdf, sourcePdf.getPageIndices());
    for (const page of copiedPages) mergedPdf.addPage(page);
  }

  for (const inv of approvedInvoices) {
    const buffer = await renderStaffInvoicePdf({ ...inv, submittedAt: inv.submittedAt! });
    const sourcePdf = await PDFDocument.load(buffer);
    const copiedPages = await mergedPdf.copyPages(sourcePdf, sourcePdf.getPageIndices());
    for (const page of copiedPages) mergedPdf.addPage(page);
  }

  const mergedBytes = await mergedPdf.save();

  return new Response(new Uint8Array(mergedBytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": pdfContentDisposition(pdfFileName(["給料明細", pdfMonthLabel(month), "まとめ"]), `salary-slips-${month}.pdf`, "attachment"),
    },
  });
}
