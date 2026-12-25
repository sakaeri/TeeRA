import { verifySession, getActiveMembership } from "@/lib/auth/session";
import { pdfTitle, pdfMonthLabel, pdfDispositionHeaders } from "@/lib/pdfTitle";
import { isMonthHiddenByFreePlan, freePlanHiddenResponse } from "@/lib/domain/plans";
import { isCompanyScopeAdmin, isLeaderOnly } from "@/lib/auth/permissions";
import { listClients } from "@/lib/domain/relationships";
import { invoicePeriod, listInvoicesForCompany } from "@/lib/domain/invoicing";
import { prisma } from "@/lib/prisma";
import { type InvoicePdfData } from "@/lib/pdf/invoice";
import { invoiceLineLayoutFromSnapshot } from "@/lib/invoiceLineGrouping";
import { mergePdfs, renderInvoicePdf, type InvoiceWorkRecord } from "@/lib/pdf/renderInvoicePdf";
import { invoiceRecipientName } from "@/lib/invoiceRecipient";

export async function GET(request: Request) {
  const { userId } = await verifySession();
  const membership = await getActiveMembership(userId);
  if (!membership || isLeaderOnly(membership)) return new Response("forbidden", { status: 403 });

  const url = new URL(request.url);
  const month = url.searchParams.get("month");
  if (!month) return new Response("month required", { status: 400 });
  if (await isMonthHiddenByFreePlan(membership.companyId, month)) return freePlanHiddenResponse();

  const allClients = await listClients(membership.companyId);
  let clients = allClients;
  if (!isCompanyScopeAdmin(membership)) {
    const myTeamIds = membership.teamMemberships.filter((tm) => tm.role === "TEAM_MANAGER").map((tm) => tm.teamId);
    const links = await prisma.teamClientRelationship.findMany({
      where: { teamId: { in: myTeamIds }, companyRelationshipId: { in: allClients.map((c) => c.id) } },
      select: { companyRelationshipId: true },
    });
    const allowedIds = new Set(links.map((l) => l.companyRelationshipId));
    clients = allClients.filter((c) => allowedIds.has(c.id));
  }
  const accessibleClientIds = new Set(clients.map((c) => c.id));

  const invoicesThisMonth = (await listInvoicesForCompany(membership.companyId, month)).filter(
    (inv) => inv.status === "ISSUED" && accessibleClientIds.has(inv.companyRelationshipId),
  );
  if (invoicesThisMonth.length === 0) return new Response("no issued invoices", { status: 404 });

  const issuingCompany = await prisma.company.findUniqueOrThrow({ where: { id: membership.companyId } });

  const parts: Uint8Array[] = [];
  for (const invoice of invoicesThisMonth) {
    const latestIssue = invoice.issues.reduce((latest, i) => (i.issuedAt > latest.issuedAt ? i : latest));
    const snap = latestIssue.snapshot as unknown as Record<string, unknown>;
    const clientName = invoiceRecipientName(invoice.companyRelationship);
    const data: InvoicePdfData = {
      issuingCompanyName: issuingCompany.name,
      sealImageDataUrl: (snap.sealImageDataUrl as string | null | undefined) ?? null,
      sealOpacity: (snap.sealOpacity as number | null | undefined) ?? null,
      issuingCompanyAddress: issuingCompany.address,
      issuingCompanyPhoneNumber: issuingCompany.phoneNumber,
      // 発行時点の宛名（この機能より前に発行したものは今の宛名）
      clientName: (snap.clientName as string | undefined) ?? clientName,
      periodLabel: snap.periodLabel as string,
      periodRangeLabel: (snap.periodRangeLabel as string | null | undefined) ?? null,
      periodStart: (await invoicePeriod(invoice.companyRelationshipId, invoice.periodLabel)).start.toISOString().slice(0, 10),
      dueDate: (snap.dueDate as string | undefined)?.slice(0, 10) ?? null,
      note: snap.note as string | null,
      issuedAt: (snap.issuedAt as string).slice(0, 10),
      registered: snap.registered as boolean,
      invoiceRegistrationNumber: snap.invoiceRegistrationNumber as string | null,
      bankName: (snap.bankName as string | null) ?? null,
      branchName: (snap.branchName as string | null) ?? null,
      accountType: (snap.accountType as string | null) ?? null,
      accountNumber: (snap.accountNumber as string | null) ?? null,
      accountHolderName: (snap.accountHolderName as string | null) ?? null,
      lines: snap.lines as InvoicePdfData["lines"],
      lineLayout: invoiceLineLayoutFromSnapshot(snap),
      lineOrder: snap.lineOrder,
      brackets: snap.brackets as InvoicePdfData["brackets"],
      subtotalAll: snap.subtotalAll as number,
      taxAll: snap.taxAll as number,
      total: snap.total as number,
      watermarked: false,
    };
    parts.push(await renderInvoicePdf(data, (snap.workRecord as InvoiceWorkRecord | null | undefined) ?? null));
  }

  const mergedBytes = await mergePdfs(parts);

  return new Response(new Uint8Array(mergedBytes), {
    headers: {
      "Content-Type": "application/pdf",
      ...pdfDispositionHeaders(pdfTitle(["請求書", pdfMonthLabel(month), "まとめ"]), `invoices-${month}.pdf`, "attachment"),
    },
  });
}
