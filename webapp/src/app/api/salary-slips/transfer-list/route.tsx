import { renderToBuffer } from "@react-pdf/renderer";
import { isMonthHiddenByFreePlan, freePlanHiddenResponse } from "@/lib/domain/plans";
import { verifySession, getActiveMembership } from "@/lib/auth/session";
import { canManageAny, isCompanyScopeAdmin, isLeaderOnly } from "@/lib/auth/permissions";
import { listStaff } from "@/lib/domain/roster";
import { buildTransferList } from "@/lib/domain/transferList";
import { prisma } from "@/lib/prisma";
import { TransferListDocument } from "@/lib/pdf/transferList";

// 振込一覧のPDF（発行済みの給料明細・承認済みの業務委託の請求書。振り込んだら手書きでチェックする用）
export async function GET(request: Request) {
  const { userId } = await verifySession();
  const membership = await getActiveMembership(userId);
  // 本部（管理者・編集者）は全員分、チームのマネージャーは自分のチームの人だけ。リーダー・スタッフは見られない
  if (!membership || (!isCompanyScopeAdmin(membership) && isLeaderOnly(membership))) return new Response("forbidden", { status: 403 });

  const month = new URL(request.url).searchParams.get("month");
  if (!month || !/^\d{4}-\d{2}$/.test(month)) return new Response("month required", { status: 400 });
  if (await isMonthHiddenByFreePlan(membership.companyId, month)) return freePlanHiddenResponse();

  // 一括PDFと同じ：自社で払う人だけ。チームの管理者は自分のチームの人だけ
  const allStaff = await listStaff(membership.companyId);
  const payableStaff = allStaff.filter((s) => !s.viaAgencyRelationshipName);
  const staff = isCompanyScopeAdmin(membership)
    ? payableStaff
    : payableStaff.filter((s) => canManageAny(membership, s.teams.map((t) => t.teamId)));

  const [list, company] = await Promise.all([
    buildTransferList({ companyId: membership.companyId, targetMonth: month, staffUserIds: new Set(staff.map((s) => s.userId)) }),
    prisma.company.findUniqueOrThrow({ where: { id: membership.companyId }, select: { name: true } }),
  ]);
  const buffer = await renderToBuffer(<TransferListDocument companyName={company.name} targetMonth={month} list={list} />);
  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="transfer-list-${month}.pdf"`,
    },
  });
}
