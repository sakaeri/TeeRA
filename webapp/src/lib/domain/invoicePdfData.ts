import type { Prisma } from "@/generated/prisma/client";
import { computeInvoiceTotals } from "@/lib/domain/invoicing";
import { todayJst } from "@/lib/date";
import { type InvoicePdfData } from "@/lib/pdf/invoice";
import { invoiceRecipientName } from "@/lib/invoiceRecipient";

export type DraftInvoiceForPdf = Prisma.InvoiceGetPayload<{
  include: { lines: true; issuingCompany: true; companyRelationship: { include: { clientCompany: true } } };
}>;

// 下書きの請求書から、見本のPDF（と画面の見本）に載せる内容を作る
export function draftInvoicePdfData(invoice: DraftInvoiceForPdf, period: { rangeLabel: string | null; start: Date }): InvoicePdfData {
  const registered = Boolean(invoice.invoiceRegistrationNumberSnapshot);
  const totals = computeInvoiceTotals({ lines: invoice.lines, registered });
  return {
    issuingCompanyName: invoice.issuingCompany.name,
    sealImageDataUrl: invoice.issuingCompany.sealImageDataUrl,
    sealOpacity: invoice.issuingCompany.sealOpacity,
    issuingCompanyAddress: invoice.issuingCompany.address,
    issuingCompanyPhoneNumber: invoice.issuingCompany.phoneNumber,
    clientName: invoiceRecipientName(invoice.companyRelationship),
    periodLabel: invoice.periodLabel,
    periodRangeLabel: period.rangeLabel,
    periodStart: period.start.toISOString().slice(0, 10),
    dueDate: invoice.dueDate?.toISOString().slice(0, 10) ?? null,
    note: invoice.note,
    issuedAt: invoice.issueDate && /^\d{4}-\d{2}-\d{2}$/.test(invoice.issueDate) ? invoice.issueDate : todayJst(),
    registered,
    invoiceRegistrationNumber: invoice.invoiceRegistrationNumberSnapshot,
    bankName: invoice.bankName,
    branchName: invoice.branchName,
    accountType: invoice.accountType,
    accountNumber: invoice.accountNumber,
    accountHolderName: invoice.accountHolderName,
    lines: invoice.lines,
    lineLayout: invoice.groupLinesByTask ? "TASK" : "STAFF_TASK",
    lineOrder: invoice.lineOrder,
    ...totals,
    watermarked: true,
  };
}
