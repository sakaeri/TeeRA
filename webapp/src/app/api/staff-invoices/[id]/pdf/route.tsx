import { isMonthHiddenByFreePlan, freePlanHiddenResponse } from "@/lib/domain/plans";
import { pdfTitle, pdfMonthLabel, pdfDispositionHeaders } from "@/lib/pdfTitle";
import { verifySession, getActiveMembership } from "@/lib/auth/session";
import { canManageAny } from "@/lib/auth/permissions";
import { prisma } from "@/lib/prisma";
import { parseLastIssued } from "@/lib/domain/staffInvoices";
import { getStaffTeamIds } from "@/lib/domain/teams";
import { renderStaffInvoicePdf } from "@/lib/pdf/renderStaffInvoicePdf";


// 業務委託のスタッフの請求書のPDF。見られるのは、本人と、その請求書を開いた（1件分を精算した）会社の
// 支払明細を扱える人（本部の管理者・編集者と、そのスタッフのチームのマネージャー）だけ。下書きは出さない。
// 確認を依頼している間（スタッフが発行する前）は「見本」の透かしを入れる。
export async function GET(_request: Request, { params }: RouteContext<"/api/staff-invoices/[id]/pdf">) {
  const { id } = await params;
  const { userId } = await verifySession();
  const row = await prisma.staffInvoice.findUnique({ where: { id }, include: { company: { select: { name: true } }, staff: { select: { name: true } } } });
  // 会社が直している間は、前に発行した内容を出す
  const last = row?.status === "DRAFT" ? parseLastIssued(row.lastIssued) : null;
  const invoice = row && last ? { ...row, ...last.invoice, status: "APPROVED" as const } : row;
  if (!invoice || invoice.status === "DRAFT") return new Response("not found", { status: 404 });
  const sample = invoice.status === "REQUESTED";
  if (!sample && !invoice.submittedAt) return new Response("not found", { status: 404 });

  if (invoice.staffUserId !== userId) {
    const membership = await getActiveMembership(userId);
    if (!membership || membership.companyId !== invoice.companyId) return new Response("forbidden", { status: 403 });
    if (!canManageAny(membership, await getStaffTeamIds(invoice.staffUserId))) return new Response("forbidden", { status: 403 });
    // 開く前（1件分を精算する前）は中身を見せない
    if (!invoice.chargeSettledAt) return new Response("forbidden", { status: 403 });
    if (await isMonthHiddenByFreePlan(invoice.companyId, invoice.targetMonth)) return freePlanHiddenResponse();
  }

  const buffer = await renderStaffInvoicePdf({ ...invoice, submittedAt: invoice.submittedAt ?? new Date() }, { watermarked: sample, ...(last ? { layout: last.slip } : {}) });
  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/pdf",
      ...pdfDispositionHeaders(
        pdfTitle(["請求書", pdfMonthLabel(invoice.targetMonth), invoice.issuerName || invoice.staff.name, invoice.sequence > 1 ? `${invoice.sequence}枚目` : null]),
        `invoice-${invoice.targetMonth}.pdf`,
      ),
    },
  });
}
