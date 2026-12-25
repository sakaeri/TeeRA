import { renderToBuffer } from "@react-pdf/renderer";
import { pdfTitle, pdfDispositionHeaders } from "@/lib/pdfTitle";
import { isMonthHiddenByFreePlan, freePlanHiddenResponse } from "@/lib/domain/plans";
import { requireCompanyAdminOrEditor } from "@/lib/auth/session";
import { isCompanyScopeAdmin, myManagedOrLedTeamIds } from "@/lib/auth/permissions";
import { listShiftsForMonth } from "@/lib/domain/shifts";
import { prisma } from "@/lib/prisma";
import { todayJst, todayJstParts } from "@/lib/date";
import { CalendarPdfDocument, type CalendarPdfData } from "@/lib/pdf/calendar";
import { reportDisplay } from "@/lib/workReportDisplay";
import { invoicedCancellationShiftIds, isBillableWorkRecord, workRecordRows, workRecordShiftInclude } from "@/lib/domain/workRecord";

export async function GET(request: Request) {
  const { membership } = await requireCompanyAdminOrEditor();

  const url = new URL(request.url);
  const today = todayJstParts();
  const year = Number(url.searchParams.get("y")) || today.year;
  const month = Number(url.searchParams.get("m")) || today.month;
  if (await isMonthHiddenByFreePlan(membership.companyId, `${year}-${String(month).padStart(2, "0")}`)) return freePlanHiddenResponse();
  // マネージャー・リーダーは、カレンダーの画面と同じく自分のチームのシフトだけ
  const restrictToTeamIds = isCompanyScopeAdmin(membership) ? undefined : myManagedOrLedTeamIds(membership);
  const requestedTeamId = url.searchParams.get("team") || undefined;
  const teamId = requestedTeamId && (!restrictToTeamIds || restrictToTeamIds.includes(requestedTeamId)) ? requestedTeamId : undefined;
  const companyRelationshipId = url.searchParams.get("rel") || undefined;
  // スタッフで絞り込み中（その会社のスタッフだけ受け付ける）
  const requestedStaffId = url.searchParams.get("staff") || undefined;
  const staffMember = requestedStaffId
    ? await prisma.companyMembership.findFirst({
        where: { companyId: membership.companyId, userId: requestedStaffId },
        include: { user: { select: { name: true } } },
      })
    : null;
  const staffUserId = staffMember?.userId;
  // "actual" のときは実績表（請求の内容）、それ以外はシフト表
  const kind = url.searchParams.get("kind") === "actual" ? "actual" : "schedule";

  const [shifts, company, team, relationship] = await Promise.all([
    listShiftsForMonth({ companyId: membership.companyId, year, month, teamId, restrictToTeamIds, companyRelationshipId }),
    prisma.company.findUniqueOrThrow({ where: { id: membership.companyId } }),
    teamId ? prisma.team.findFirst({ where: { id: teamId, companyId: membership.companyId } }) : null,
    companyRelationshipId
      ? prisma.companyRelationship.findFirst({
          where: {
            id: companyRelationshipId,
            OR: [{ agencyCompanyId: membership.companyId }, { clientCompanyId: membership.companyId }],
          },
          include: { clientCompany: true, agencyCompany: true },
        })
      : null,
  ]);

  // 依頼主/派遣会社どちらの絞り込みかは関係の向きで判定する
  // (listShiftsForMonthの絞り込みロジックと同じ考え方)。
  const relationshipTypeLabel = relationship
    ? (relationship.agencyCompanyId === membership.companyId ? "依頼主" : "派遣会社")
    : undefined;
  const relationshipName = relationship
    ? (relationship.agencyCompanyId === membership.companyId
        ? (relationship.clientCompany?.name ?? relationship.proxyName ?? "")
        : (relationship.agencyCompany?.name ?? relationship.proxyName ?? ""))
    : undefined;
  const filterLabel =
    [
      team?.name,
      relationshipTypeLabel && relationshipName ? `${relationshipTypeLabel}：${relationshipName}` : null,
      staffMember ? `スタッフ：${staffMember.user.name}` : null,
    ]
      .filter(Boolean)
      .join("・") || undefined;

  const data: CalendarPdfData = {
    companyName: company.name,
    year,
    month,
    issuedAt: todayJst(),
    filterLabel,
    // 依頼主/派遣会社で絞り込んでいる時は全行が同じ勤務先になり冗長なため、
    // 勤務先の列を外して業務内容だけを出す（絞り込みなし/チーム絞り込みの時は
    // 複数の勤務先が混在し得るので「業務内容／依頼主」の両方を出す）。
    thirdColumn: companyRelationshipId ? "task" : "workplace",
    shifts: shifts.filter((s) => !staffUserId || s.staffUserId === staffUserId).map((s) => ({
      date: s.date.toISOString().slice(0, 10),
      staffName: s.staff.name,
      startTime: s.startTime,
      endTime: s.endTime,
      isAllDay: s.isAllDay,
      isUndecided: s.isUndecided,
      // 派遣会社が自社（依頼主）の現場に入れたシフトは、勤務先の代わりに派遣会社名を出す
      clientName:
        s.companyId !== membership.companyId
          ? `派遣：${s.companyRelationship?.agencyCompany?.name ?? "派遣会社"}`
          : (s.companyRelationship?.clientCompany?.name ?? s.companyRelationship?.proxyName ?? null),
      taskName: s.taskName,
      ...(() => {
        const report = reportDisplay(s.workReport);
        return { outcome: report.outcome, reportedTimeLabel: report.reportedTimeLabel };
      })(),
    })),
  };

  // 実績表（請求の内容）：請求書と同じ条件で、承認済みの出勤と、キャンセル料を請求書に入れた取消だけを載せる
  if (kind === "actual") {
    const monthStart = new Date(Date.UTC(year, month - 1, 1));
    const monthEnd = new Date(Date.UTC(year, month, 1));
    const actualShifts = await prisma.shift.findMany({
      where: {
        companyId: membership.companyId,
        date: { gte: monthStart, lt: monthEnd },
        status: { not: "SUPERSEDED" },
        ...(teamId ? { teamId } : restrictToTeamIds ? { teamId: { in: restrictToTeamIds } } : {}),
        ...(companyRelationshipId ? { companyRelationshipId } : {}),
        ...(staffUserId ? { staffUserId } : {}),
      },
      include: workRecordShiftInclude,
      orderBy: [{ date: "asc" }, { startTime: "asc" }],
    });
    data.title = "実績表";
    data.note = "※承認済みの業務報告と、請求書に入れたキャンセル料のみを載せています。";
    const invoiced = await invoicedCancellationShiftIds(actualShifts);
    data.shifts = await workRecordRows(actualShifts.filter((s) => isBillableWorkRecord(s, invoiced)));
  }

  const buffer = await renderToBuffer(<CalendarPdfDocument data={data} />);

  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/pdf",
      ...pdfDispositionHeaders(
        pdfTitle([kind === "actual" ? "勤務実績" : "シフト表", `${year}年${month}月`, staffMember?.user.name || relationshipName || team?.name]),
        `${kind === "actual" ? "work-record" : "shift-calendar"}-${year}-${String(month).padStart(2, "0")}.pdf`,
      ),
    },
  });
}
