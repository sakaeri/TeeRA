import { requireCompanyAdminOrEditor } from "@/lib/auth/session";
import { reportDisplay } from "@/lib/workReportDisplay";
import { listShiftsForMonth, listShiftRequests, listShiftHistoryForMonth, listShiftDeletionLogsForMonth } from "@/lib/domain/shifts";
import { isCompanyScopeAdmin, myManagedOrLedTeamIds } from "@/lib/auth/permissions";
import {
  listPublicRecruitments,
  listClientRecruitments,
  listDeletedOrdersForMonth,
  affordableMaxEntries,
  resolveStaffOrigins,
  settlePastRecruitments,
} from "@/lib/domain/recruitment";
import { listStaff } from "@/lib/domain/roster";
import { listTeams } from "@/lib/domain/teams";
import { listClients, listAgencies, listAssignableAgencyStaff, countMonthlyShiftsByRelationship } from "@/lib/domain/relationships";
import { listPlacementRates, listPastTaskNamesForRelationship } from "@/lib/domain/contracts";
import { prisma } from "@/lib/prisma";
import { todayJstParts, earliestAllowedMonth, isBeforeCutoff } from "@/lib/date";
import { CalendarView } from "@/components/company/CalendarView";
import { redirect } from "next/navigation";

export default async function CompanyCalendarPage({
  searchParams,
}: PageProps<"/company/calendar">) {
  const { membership } = await requireCompanyAdminOrEditor();
  const sp = await searchParams;

  const company = await prisma.company.findUniqueOrThrow({ where: { id: membership.companyId } });
  const historyCutoff = earliestAllowedMonth(company.planTier);

  const today = todayJstParts();
  const dateParam = typeof sp.date === "string" && sp.date ? sp.date : undefined;
  // ホームの「よく使う操作」から、シフト作成・募集作成を開いた状態で来る
  const initialCreate = sp.create === "shift" || sp.create === "recruit" ? sp.create : undefined;
  // ダッシュボードの「未確定シフト」の「シフトを作る」から来た時の、その申請
  const initialAssignRequestId = typeof sp.assignRequest === "string" && sp.assignRequest ? sp.assignRequest : undefined;
  const [dateYear, dateMonth] = dateParam ? dateParam.split("-").map(Number) : [];
  const year = Number(sp.y) || dateYear || today.year;
  const month = Number(sp.m) || dateMonth || today.month;
  const relationshipId = typeof sp.rel === "string" && sp.rel ? sp.rel : undefined;

  if (isBeforeCutoff(year, month, historyCutoff)) {
    const params = new URLSearchParams({ y: String(historyCutoff!.year), m: String(historyCutoff!.month) });
    if (typeof sp.team === "string" && sp.team) params.set("team", sp.team);
    if (typeof sp.rel === "string" && sp.rel) params.set("rel", sp.rel);
    if (typeof sp.staff === "string" && sp.staff) params.set("staff", sp.staff);
    redirect(`/company/calendar?${params.toString()}`);
  }

  // 会社スコープの管理者/編集者は全社のシフトを見られる。チームマネージャー/
  // リーダーは自分が所属するチームのシフトしか見えない — sp.teamは「その中で
  // さらに1チームに絞る」ための任意フィルターであり、所属外のチームIDが来ても
  // 無視する（restrictToTeamIdsで最終的にDB側でも弾かれる）。
  const isAdmin = isCompanyScopeAdmin(membership);
  const myTeamIds = myManagedOrLedTeamIds(membership);
  const requestedTeamId = typeof sp.team === "string" && sp.team ? sp.team : undefined;
  const teamId = isAdmin || (requestedTeamId && myTeamIds.includes(requestedTeamId)) ? requestedTeamId : undefined;
  const restrictToTeamIds = isAdmin ? undefined : myTeamIds;

  // 過去日になっても埋まらなかった公開募集の枠を、このページを開いた
  // タイミングで自動精算する（未使用分のTeeを返金）— 以降のlistPublic
  // Recruitmentsに結果を反映させるため、Promise.allより前に完了させる。
  await settlePastRecruitments(membership.companyId);

  const [shifts, shiftHistory, staff, teams, shiftRequests, recruitments, clientRecruitments, deletedOrders, deletionLogs] = await Promise.all([
    listShiftsForMonth({ companyId: membership.companyId, year, month, teamId, restrictToTeamIds, companyRelationshipId: relationshipId }),
    listShiftHistoryForMonth({ companyId: membership.companyId, year, month, teamId, restrictToTeamIds, companyRelationshipId: relationshipId }),
    listStaff(membership.companyId, restrictToTeamIds),
    listTeams(membership.companyId),
    listShiftRequests({ companyId: membership.companyId, status: "PENDING" }),
    listPublicRecruitments({ companyId: membership.companyId }),
    listClientRecruitments(membership.companyId),
    listDeletedOrdersForMonth({ companyId: membership.companyId, year, month }),
    listShiftDeletionLogsForMonth({ companyId: membership.companyId, year, month }),
  ]);

  // スタッフで絞り込み（見られるスタッフの中から1人）：そのスタッフのシフトと出勤・休み希望だけを出し、
  // 募集・オーダーは出さない（その人の予定に関係ないため）
  const requestedStaffId = typeof sp.staff === "string" && sp.staff ? sp.staff : undefined;
  const staffFilterId = requestedStaffId && staff.some((s) => s.userId === requestedStaffId) ? requestedStaffId : undefined;
  const byStaff = <T extends { staffUserId: string | null }>(rows: T[]) =>
    staffFilterId ? rows.filter((r) => r.staffUserId === staffFilterId) : rows;
  // シフト希望（出勤・休み）はチームで絞り込んでいる時はそのチームのスタッフの分だけ。
  // チームのマネージャー・リーダーには、もともと見られるスタッフ（自分のチームのスタッフ）の分だけを出す
  const requestStaffIds: Set<string> | null = teamId
    ? new Set(teams.find((t) => t.id === teamId)?.memberships.map((m) => m.userId) ?? [])
    : restrictToTeamIds
      ? new Set(staff.map((s) => s.userId))
      : null;
  const visibleShiftRequests = byStaff(shiftRequests).filter((r) => !requestStaffIds || requestStaffIds.has(r.staffUserId));

  // 互いに関係ない読み込みは同時に行う（データベースへの往復を減らして表示を速くする）
  const [affordable, clients, agencies, assignableAgencyStaff, placementRates] = await Promise.all([
    affordableMaxEntries(membership.companyId),
    company.agencyEnabled ? listClients(membership.companyId, restrictToTeamIds) : Promise.resolve([]),
    company.dispatchEnabled ? listAgencies(membership.companyId, restrictToTeamIds) : Promise.resolve([]),
    company.dispatchEnabled ? listAssignableAgencyStaff(membership.companyId) : Promise.resolve([]),
    // 自社(社内)勤務のシフトでも業務内容を選べるようにしたため、依頼主連携の
    // 有無に関わらず常に取得する（companyRelationshipId=nullの登録もここに含む）。
    listPlacementRates(membership.companyId),
  ]);
  // 絞り込みの一覧で「今月動いている順」に並べるための、依頼主・派遣会社ごとの今月のシフト数
  const agencyRelationshipIds = [...new Set(assignableAgencyStaff.map((s) => s.companyRelationshipId))];
  // source=INHOUSEのシフトに立っているスタッフが、自社の名簿メンバーなのか
  // 配属記録のある派遣スタッフなのか公開募集経由なのかをまとめて解決する。
  const inhouseStaffIds = shifts.filter((s) => s.source !== "CLIENT").map((s) => s.staffUserId);
  const [monthlyShiftCounts, agencyTaskNameEntries, staffOrigins] = await Promise.all([
    countMonthlyShiftsByRelationship(
      membership.companyId,
      [...clients.map((c) => c.id), ...agencies.filter((a) => a.agencyCompany).map((a) => a.id)],
      agencies.filter((a) => !a.agencyCompany).map((a) => a.id),
    ),
    Promise.all(agencyRelationshipIds.map(async (id) => [id, await listPastTaskNamesForRelationship(id)] as const)),
    resolveStaffOrigins({ companyId: membership.companyId, staffUserIds: inhouseStaffIds }),
  ]);
  const agencyTaskNamesByRelationship = Object.fromEntries(agencyTaskNameEntries);
  const originLabel = (origin: ReturnType<typeof staffOrigins.get>) => {
    if (!origin) return undefined;
    if (origin.kind === "SELF") return "自社";
    if (origin.kind === "PLACEMENT") return `配属：${origin.agencyCompanyName}`;
    return "公開募集";
  };

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col bg-white px-1 pb-24 pt-2 sm:block sm:bg-transparent sm:px-8 sm:py-10 xl:max-w-7xl 2xl:max-w-[1600px]">
      <CalendarView
        year={year}
        month={month}
        selectedTeamId={teamId}
        shifts={byStaff(shifts).map((s) => ({
          id: s.id,
          date: s.date.toISOString().slice(0, 10),
          staffUserId: s.staffUserId,
          staffName: s.staff.name,
          startTime: s.startTime,
          endTime: s.endTime,
          isAllDay: s.isAllDay,
          isUndecided: s.isUndecided,
          source: s.source,
          clientName: s.companyRelationship?.clientCompany?.name ?? s.companyRelationship?.proxyName ?? undefined,
          companyRelationshipId: s.companyRelationshipId,
          note: s.note,
          createdVia: s.createdVia,
          publicRecruitmentId: s.publicRecruitmentId,
          originLabel: s.source === "CLIENT" ? undefined : originLabel(staffOrigins.get(s.staffUserId)),
          // 業務報告が提出されたら、その内容（実績時間・業務内容・欠勤/キャンセル）
          // をカレンダーに反映する。勤務先はシフトのまま（報告では変えられない）。
          ...(() => {
            const report = reportDisplay(s.workReport);
            return {
              approvalStatus: report.approvalStatus,
              outcome: report.outcome,
              reportedTimeLabel: report.reportedTimeLabel,
              cancelFeeAmount: s.cancellation?.feeAmount ?? 0,
              taskName: report.reportedTaskName ?? s.taskName ?? s.workReport?.taskName ?? null,
            };
          })(),
          status: s.status,
          ownShift: s.companyId === membership.companyId,
          // 派遣会社が自社（依頼主）の現場に入れたシフト（派遣会社名義）
          agencyName:
            s.companyId !== membership.companyId ? (s.companyRelationship?.agencyCompany?.name ?? "派遣会社") : undefined,
          enteredByAgency: s.companyId !== membership.companyId && s.createdByCompanyId === s.companyId,
          // 自社（派遣会社）のシフトのうち、依頼主が入れたもの（依頼主の直接アサイン・依頼主のオーダーから決まったもの）
          enteredByClient:
            s.companyId === membership.companyId &&
            Boolean(s.companyRelationship?.clientCompanyId) &&
            s.createdByCompanyId === s.companyRelationship?.clientCompanyId,
        }))}
        shiftHistory={byStaff(shiftHistory).map((s) => ({
          id: s.id,
          date: s.date.toISOString().slice(0, 10),
          staffUserId: s.staffUserId,
          staffName: s.staff.name,
          publicRecruitmentId: s.publicRecruitmentId,
          status: s.status as string,
          // 依頼主に取り消されたもの（月表示・日別詳細に「取消」として残す）
          clientCancelled: Boolean(s.cancellation && s.cancellation.source !== "AGENCY_OWN"),
          workplaceLabel: historyWorkplaceLabel(s, membership.companyId),
          taskName: s.taskName,
          // 「別の枠に変更」は移動先を「→ 勤務先・業務内容」で添える。時間は、勤務先・業務内容が同じで
          // 時間だけ変えた時だけ出す（それ以外は、どこに移ったかが分かれば足りる）。取り消しでは出さない。
          ...supersededLabels(s, membership.companyId),
          reasonLabel: historyReasonLabel(s.cancellation),
          // キャンセルのメモ（変更履歴から書ける。請求書・給料明細の「この月のキャンセル」に出る）。
          // 派遣会社が入れたシフトのメモは派遣会社のものなので、依頼主には渡さない
          cancellationNote: s.cancellation && s.companyId === membership.companyId ? (s.cancellation.note ?? "") : null,
        })).concat(
          // ［削除する］で消したシフト（依頼主で絞り込み中は出さない。チームで絞り込み中・チームの人はそのチームのスタッフの分だけ）
          relationshipId
            ? []
            : byStaff(deletionLogs)
                .filter((l) => !requestStaffIds || (l.staffUserId !== null && requestStaffIds.has(l.staffUserId)))
                .map((l) => ({
                  id: `deleted-${l.id}`,
                  date: l.shiftDate.toISOString().slice(0, 10),
                  staffUserId: l.staffUserId ?? "",
                  staffName: l.staffName,
                  publicRecruitmentId: null,
                  status: "DELETED",
                  clientCancelled: false,
                  workplaceLabel: l.summary,
                  taskName: null,
                  timeLabel: null,
                  movedToLabel: null,
                  changeLabel: null,
                  reasonLabel: `削除：${l.deletedByName ?? "不明"}（${l.createdAt.toISOString().slice(5, 10).replace("-", "/")}）${l.hadReport ? "・業務報告も削除" : ""}`,
                  cancellationNote: null,
                })),
        )}
        staffOptions={staff.map((s) => ({ id: s.userId, name: s.name, viaAgencyRelationshipName: s.viaAgencyRelationshipName }))}
        teams={teams
          .filter((t) => isAdmin || myTeamIds.includes(t.id))
          .map((t) => ({
            id: t.id,
            name: t.name,
            clientIds: t.clientLinks.map((l) => l.companyRelationshipId),
            staffIds: t.memberships.map((m) => m.userId),
          }))}
        shiftRequests={visibleShiftRequests.map((r) => ({
          id: r.id,
          staffUserId: r.staffUserId,
          staffName: r.staff.name,
          desire: r.desire,
          dates: r.dates.map((d) => d.toISOString().slice(0, 10)),
          note: r.note,
          // 休み希望を「休みで確定」した（スタッフで絞り込んだカレンダーでは「休み」の札で出す）
          acknowledged: Boolean(r.acknowledgedAt),
          // 有給休暇で取る休み希望
          usePaidLeave: r.usePaidLeave,
        }))}
        // 絞り込み中は関係のある募集だけ：依頼主で絞っているときは、その依頼主の代わりに出したオーダーだけ
        // （自社の募集は依頼主に結びついていないため出さない）、チームで絞っているときはそのチームの募集だけ
        recruitments={recruitments
          .filter((r) => !staffFilterId && (relationshipId ? r.companyRelationshipId === relationshipId : true) && (!teamId || r.teamId === teamId))
          .map((r) => ({
          id: r.id,
          title: r.title,
          note: r.note,
          date: r.date.toISOString().slice(0, 10),
          startTime: r.startTime,
          endTime: r.endTime,
          isUndecided: r.isUndecided,
          maxEntries: r.maxEntries,
          filled: r.entries.filter((e) => e.status !== "REJECTED").length,
          lockedTee: r.lockedTee,
          status: r.status,
          visibility: r.visibility,
          hourlyWage: r.hourlyWage,
          wageType: r.wageType,
          extraItems: r.extraItems as { label: string; value: string }[],
          clientName: r.companyRelationship?.clientCompany?.name ?? r.companyRelationship?.proxyName ?? null,
          teamId: r.teamId,
          announcements: r.announcements.map((a) => ({
            id: a.id,
            body: a.body,
            notified: a.notified,
            createdAt: a.createdAt.toISOString(),
          })),
        }))}
        // 依頼主のオーダーは、依頼主で絞っているときはその依頼主の分だけ
        clientRecruitments={clientRecruitments
          .filter((r) => {
            if (staffFilterId) return false;
            if (!relationshipId) return true;
            const rel = clients.find((c) => c.id === relationshipId);
            return Boolean(rel?.clientCompanyId && r.companyId === rel.clientCompanyId);
          })
          .map((r) => ({
          id: r.id,
          clientCompanyName: r.company.name,
          title: r.title,
          date: r.date.toISOString().slice(0, 10),
          startTime: r.startTime,
          endTime: r.endTime,
          maxEntries: r.maxEntries,
          filled: r.entries.filter((e) => e.status !== "REJECTED").length,
          note: r.note,
          extraItems: (r.extraItems as { label: string; value: string }[] | null) ?? [],
          announcements: r.announcements.map((a) => ({
            id: a.id,
            body: a.body,
            notified: a.notified,
            createdAt: a.createdAt.toISOString(),
          })),
        }))}
        // 削除されたオーダー（日別詳細に履歴として出す）。依頼主で絞っているときはその依頼主の分だけ
        deletedOrders={deletedOrders
          .filter((r) => {
            if (staffFilterId) return false;
            if (!relationshipId) return true;
            const rel = clients.find((c) => c.id === relationshipId);
            return Boolean(rel?.clientCompanyId && r.companyId === rel.clientCompanyId);
          })
          .map((r) => ({
            id: r.id,
            date: r.date.toISOString().slice(0, 10),
            title: r.title,
            clientCompanyName: r.companyId === membership.companyId ? null : r.company.name,
            timeLabel: r.isUndecided ? "時間未定" : r.startTime ? `${r.startTime}〜${r.endTime ?? ""}` : "",
            maxEntries: r.maxEntries,
            deletedAt: r.updatedAt.toISOString(),
          }))}
        teeBalance={company.teeBalance}
        affordableMaxEntries={affordable}
        clients={clients.map((c) => ({
          id: c.id,
          name: c.clientCompany?.name ?? c.proxyName ?? "",
          monthlyShiftCount: monthlyShiftCounts.get(c.id) ?? 0,
        }))}
        placementRates={placementRates.map((r) => ({
          id: r.id,
          companyRelationshipId: r.companyRelationshipId,
          taskName: r.taskName,
        }))}
        agencies={agencies.map((a) => ({
          id: a.id,
          name: a.agencyCompany?.name ?? a.proxyName ?? "",
          monthlyShiftCount: monthlyShiftCounts.get(a.id) ?? 0,
        }))}
        agencyStaffOptions={assignableAgencyStaff}
        agencyTaskNamesByRelationship={agencyTaskNamesByRelationship}
        selectedRelationshipId={relationshipId}
        selectedStaffId={staffFilterId}
        companyName={company.name}
        initialSelectedDate={dateParam}
        initialCreate={initialCreate}
        initialAssignRequestId={initialAssignRequestId}
        historyCutoff={historyCutoff}
      />
    </main>
  );
}

// 変更履歴の勤務先。依頼主の現場は依頼主名、他社の募集に入った枠はその会社名、
// それ以外は自社。
function historyWorkplaceLabel(
  s: {
    companyId: string;
    companyRelationship: {
      clientCompany: { name: string } | null;
      agencyCompany: { name: string } | null;
      proxyName: string | null;
    } | null;
    publicRecruitment: { companyId: string; company: { name: string } } | null;
  },
  myCompanyId: string,
) {
  // 派遣会社が自社（依頼主）の現場に入れていたシフト — どの派遣会社のスタッフか
  if (s.companyId !== myCompanyId) return `派遣：${s.companyRelationship?.agencyCompany?.name ?? "派遣会社"}`;
  if (s.companyRelationship) return s.companyRelationship.clientCompany?.name ?? s.companyRelationship.proxyName ?? "依頼主";
  if (s.publicRecruitment && s.publicRecruitment.companyId !== myCompanyId) return s.publicRecruitment.company.name;
  return "自社";
}

function shiftTimeLabel(s: { isUndecided: boolean; isAllDay: boolean; startTime: string | null; endTime: string | null }) {
  return s.isUndecided ? "時間未定" : s.isAllDay ? "終日" : `${s.startTime}〜${s.endTime}`;
}

// 「別の枠に変更」で何が変わったか。バッジ（時間変更／業務内容の変更／勤務先の変更）と移動先の行。
// 移動先の記録が無い（古い）もの・何も変わっていない入れ替えは「別の枠に変更」のまま時間だけ出す。
function supersededLabels(
  s: Parameters<typeof historyWorkplaceLabel>[0] &
    Parameters<typeof shiftTimeLabel>[0] & {
      status: string;
      taskName: string | null;
      supersededBy: { newShift: Parameters<typeof historyWorkplaceLabel>[0] & Parameters<typeof shiftTimeLabel>[0] & { taskName: string | null } } | null;
    },
  myCompanyId: string,
): { timeLabel: string | null; movedToLabel: string | null; changeLabel: string | null } {
  if (s.status !== "SUPERSEDED") return { timeLabel: null, movedToLabel: null, changeLabel: null };
  const to = s.supersededBy?.newShift;
  const fromTime = shiftTimeLabel(s);
  if (!to) return { timeLabel: fromTime, movedToLabel: null, changeLabel: null };
  const fromPlace = historyWorkplaceLabel(s, myCompanyId);
  const toPlace = historyWorkplaceLabel(to, myCompanyId);
  if (fromPlace !== toPlace) {
    return { timeLabel: null, movedToLabel: `${toPlace}${to.taskName ? `・${to.taskName}` : ""}`, changeLabel: "勤務先の変更" };
  }
  if ((s.taskName ?? "") !== (to.taskName ?? "")) {
    return { timeLabel: null, movedToLabel: to.taskName ?? "業務内容なし", changeLabel: "業務内容の変更" };
  }
  const toTime = shiftTimeLabel(to);
  if (fromTime !== toTime) return { timeLabel: fromTime, movedToLabel: toTime, changeLabel: "時間変更" };
  return { timeLabel: fromTime, movedToLabel: null, changeLabel: null };
}

// 取り消しの理由とキャンセル料。記録の無い（この機能より前の）取り消しは空。
function historyReasonLabel(
  c: { source: string; feeAmount: number; ruleBlocked: boolean; transferredByStaff?: boolean; feeReviewPending?: boolean } | null,
) {
  if (!c) return null;
  const reason = c.transferredByStaff
    ? "振替（スタッフが別の現場に変更）"
    : c.source === "CLIENT_APP"
      ? "依頼主取消（アプリ）"
      : c.source === "CLIENT_REPORTED"
        ? "依頼主取消（電話等）"
        : c.source === "STAFF_REPORTED"
          ? "勤務先キャンセル（スタッフ報告）"
          : "自社都合";
  // 請求のメモ：キャンセル料（請求書に入れたもの、まだなら規定の目安）、または規定では「キャンセル不可」だったこと
  if (c.feeAmount > 0) return `${reason}・キャンセル料 ${c.feeAmount.toLocaleString()}円${c.feeReviewPending ? "（目安・請求書を作る時に決める）" : ""}`;
  if (c.ruleBlocked) return `${reason}・規定ではキャンセル不可`;
  return reason;
}
