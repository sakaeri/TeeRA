import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { computeInvoiceTotals, invoicePeriod } from "@/lib/domain/invoicing";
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
    issuedAt: todayJst(),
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

export async function loadDraftInvoicePdfData(invoiceId: string) {
  const invoice = await prisma.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    include: {
      lines: { orderBy: { sortOrder: "asc" } },
      issuingCompany: true,
      companyRelationship: { include: { clientCompany: true } },
    },
  });
  const period = await invoicePeriod(invoice.companyRelationshipId, invoice.periodLabel);
  return { invoice, data: draftInvoicePdfData(invoice, period) };
}
