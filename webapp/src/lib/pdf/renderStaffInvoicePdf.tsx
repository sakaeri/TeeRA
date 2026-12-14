import "server-only";
import { renderToBuffer } from "@react-pdf/renderer";
import { buildSalarySlipPdfLines, resolveWorkplaceNamesByShiftId, type ComputedWorkLine } from "@/lib/domain/payroll";
import { sanitizeExpenses } from "@/lib/staffInvoiceTotals";
import { StaffInvoiceDocument } from "@/lib/pdf/staffInvoice";
import type { StaffInvoice } from "@/generated/prisma/client";

const STATUS_LABEL: Record<string, string | null> = { SUBMITTED: "確認中", RETURNED: "差し戻し", APPROVED: null };

// スタッフの請求書のPDFを作る（1枚ずつのPDFと、給料明細の一括PDFの両方で使う）
export async function renderStaffInvoicePdf(invoice: StaffInvoice & { company: { name: string }; submittedAt: Date }) {
  const workLines = invoice.workLines as ComputedWorkLine[];
  const workplaceMap = await resolveWorkplaceNamesByShiftId(workLines.map((l) => l.shiftId));
  const grouped = buildSalarySlipPdfLines(
    workLines.map((l) => ({ ...l, kind: l.kind ?? "SHIFT" })),
    workplaceMap,
    { groupShiftLines: true, showWorkplace: invoice.showWorkplace },
  );
  return renderToBuffer(
    <StaffInvoiceDocument
      data={{
        companyName: invoice.company.name,
        targetMonth: invoice.targetMonth,
        periodRangeLabel: invoice.periodRangeLabel,
        submittedAt: new Date(invoice.submittedAt.getTime() + 9 * 3600e3).toISOString().slice(0, 10),
        statusLabel: STATUS_LABEL[invoice.status] ?? null,
        issuerName: invoice.issuerName ?? "",
        issuerAddress: invoice.issuerAddress,
        registrationNumber: invoice.registrationNumber,
        lines: grouped.map((l) => ({
          description: l.description.replace(/（日給）$/, ""),
          hours: l.hours,
          rate: l.rate,
          amount: l.amount,
          isDaily: l.description.endsWith("（日給）"),
          unit: l.unit ?? null,
          mixedRate: l.mixedRate ?? false,
        })),
        expenses: sanitizeExpenses(invoice.expenses),
        workSubtotal: invoice.workSubtotal,
        taxExclusive: invoice.taxExclusive,
        taxAmount: invoice.taxAmount,
        withholding: invoice.withholding,
        withholdingAmount: invoice.withholdingAmount,
        expensesTotal: invoice.expensesTotal,
        total: invoice.total,
        bank: {
          bankName: invoice.bankName,
          branchName: invoice.branchName,
          accountType: invoice.accountType,
          accountNumber: invoice.accountNumber,
          accountHolderName: invoice.accountHolderName,
        },
        note: invoice.note,
      }}
    />,
  );
}
