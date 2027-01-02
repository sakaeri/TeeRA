import "server-only";
import { renderToBuffer } from "@react-pdf/renderer";
import { buildSalarySlipPdfLines, orderSalarySlipPdfLines, resolveWorkplaceNamesByShiftId, type ComputedWorkLine } from "@/lib/domain/payroll";
import { prisma } from "@/lib/prisma";
import { sanitizeExpenses } from "@/lib/staffInvoiceTotals";
import { StaffInvoiceDocument } from "@/lib/pdf/staffInvoice";
import type { StaffInvoice } from "@/generated/prisma/client";

const STATUS_LABEL: Record<string, string | null> = { SUBMITTED: "確認中", RETURNED: "差し戻し", APPROVED: null, REQUESTED: null, DRAFT: null };

// スタッフの請求書のPDFを作る（1枚ずつのPDFと、給料明細の一括PDFの両方で使う）
// watermarked：見本（確認を依頼している間・支払明細の下書き）。保存・共有はさせない
export type StaffInvoicePdfSource = Pick<
  StaffInvoice,
  | "workLines"
  | "showWorkplace"
  | "targetMonth"
  | "periodRangeLabel"
  | "status"
  | "issuerName"
  | "issuerAddress"
  | "registrationNumber"
  | "expenses"
  | "workSubtotal"
  | "taxExclusive"
  | "taxAmount"
  | "withholding"
  | "withholdingAmount"
  | "expensesTotal"
  | "total"
  | "bankName"
  | "branchName"
  | "accountType"
  | "accountNumber"
  | "accountHolderName"
  | "note"
> & { company: { name: string }; submittedAt: Date; sourceSalarySlipId?: string | null };

export async function renderStaffInvoicePdf(
  invoice: StaffInvoicePdfSource,
  // layout：支払明細の今の載せ方ではなく、発行した時の載せ方で出す（直している間の、前に発行した請求書）
  opts: { watermarked?: boolean; layout?: { groupShiftLines: boolean; lineOrder: unknown } } = {},
) {
  const workLines = invoice.workLines as ComputedWorkLine[];
  const workplaceMap = await resolveWorkplaceNamesByShiftId(workLines.map((l) => l.shiftId));
  // 支払明細から作った請求書は、支払明細で選んだ載せ方（まとめる／1件ずつ・並び順）にそろえる
  const layout = opts.layout ?? (invoice.sourceSalarySlipId
    ? await prisma.salarySlip.findUnique({ where: { id: invoice.sourceSalarySlipId }, select: { groupShiftLines: true, lineOrder: true } })
    : null);
  const groupShiftLines = layout?.groupShiftLines ?? true;
  const grouped = orderSalarySlipPdfLines(
    buildSalarySlipPdfLines(workLines.map((l) => ({ ...l, kind: l.kind ?? (l.shiftId ? "SHIFT" : "CUSTOM") })), workplaceMap, {
      groupShiftLines,
      showWorkplace: invoice.showWorkplace,
    }),
    layout && groupShiftLines ? layout.lineOrder : [],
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
        watermarked: opts.watermarked ?? false,
      }}
    />,
  );
}
