import { redirect } from "next/navigation";
import { requireCompanyAdminOrEditor } from "@/lib/auth/session";
import { isCompanyScopeAdmin, isLeaderOnly, myManagedOrLedTeamIds } from "@/lib/auth/permissions";
import {
  loadDashboardData,
  scopeDashboardDataToTeams,
  computeKpis,
  computeAutoTodoItems,
  computeShortageEntries,
  computeUnconfirmedShiftEntries,
  computePendingReportEntries,
  listManualTodos,
  listDashboardAudience,
} from "@/lib/domain/dashboard";
import { listPromoItems, listRedemptionsForCompany } from "@/lib/domain/promo";
import { listTemplates, listUploadOnlyTemplates, sortTemplatesByUsage } from "@/lib/domain/contracts";
import { listClients } from "@/lib/domain/relationships";
import { prisma } from "@/lib/prisma";
import { StartGuide } from "@/components/company/StartGuide";
import { DashboardView } from "@/components/company/DashboardView";
import { promoImageUrls } from "@/lib/promoImages";
import { CompanyAnnouncementsCard } from "@/components/company/CompanyAnnouncementsCard";
import { listCompanyAnnouncements, listAnnouncementCandidates } from "@/lib/domain/companyAnnouncements";
import { canUseManagerNotes, listManagerNotes } from "@/lib/domain/managerNotes";
import { ManagerNotesPanel } from "@/components/company/ManagerNotesPanel";

const EMPLOYMENT_TYPE_LABEL: Record<string, string> = {
  PART_TIME: "アルバイト",
  FIXED_TERM_EMPLOYEE: "契約社員",
  FULL_TIME: "正社員",
  CONTRACTOR: "業務委託",
  DISPATCH_STAFF: "派遣社員",
};
const WAGE_TYPE_LABEL: Record<string, string> = { HOURLY: "時給", DAILY: "日給", MONTHLY: "月給" };

// 登録から30日以内で、まだ業務報告を1件も承認していない会社にだけ「はじめに」（次にやること）を出す。✕で消せる
// （派遣を受けるだけの会社は、自社でシフトを作らないので出さない）
async function getStartGuide(company: { id: string; createdAt: Date; startGuideHiddenAt: Date | null }) {
  if (company.startGuideHiddenAt || isOlderThanDays(company.createdAt, 30)) return null;
  const [staff, shift, approved, asClient] = await Promise.all([
    prisma.companyMembership.findFirst({ where: { companyId: company.id, role: "STAFF" }, select: { id: true } }),
    prisma.shift.findFirst({ where: { companyId: company.id }, select: { id: true } }),
    prisma.workReport.findFirst({ where: { approvalStatus: "APPROVED", shift: { companyId: company.id } }, select: { id: true } }),
    prisma.companyRelationship.findFirst({ where: { clientCompanyId: company.id, agencyCompanyId: { not: company.id } }, select: { id: true } }),
  ]);
  if (approved || (asClient && !staff)) return null;
  return { hasStaff: Boolean(staff), hasShift: Boolean(shift) };
}

function isOlderThanDays(date: Date, days: number) {
  return Date.now() - date.getTime() > days * 24 * 3600e3;
}

export default async function CompanyDashboardPage({ searchParams }: PageProps<"/company">) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  if (isLeaderOnly(membership)) redirect("/company/calendar");
  const sp = await searchParams;
  const open = typeof sp.open === "string" ? sp.open : undefined;
  const reportId = typeof sp.reportId === "string" ? sp.reportId : undefined;
  // やることリストのチームごとのまとめから開いたとき、そのチームの分だけに絞る
  const teamFilter = typeof sp.team === "string" ? sp.team : undefined;
  // 「月末にまとめて」の依頼主の、その月の分（依頼主ID:YYYY-MM）
  const groupFilter = typeof sp.group === "string" ? sp.group : undefined;

  const [
    companyDashboardData,
    openTodos,
    resolvedTodos,
    audience,
    promoItems,
    redemptions,
    templates,
    uploadOnlyTemplates,
    company,
  ] = await Promise.all([
    loadDashboardData(membership.companyId),
    listManualTodos(membership.companyId, "OPEN"),
    listManualTodos(membership.companyId, "RESOLVED"),
    listDashboardAudience(membership.companyId),
    listPromoItems(membership.companyId),
    listRedemptionsForCompany(membership.companyId),
    listTemplates(membership.companyId),
    listUploadOnlyTemplates(membership.companyId),
    prisma.company.findUniqueOrThrow({ where: { id: membership.companyId } }),
  ]);

  const clients = company.agencyEnabled ? await listClients(membership.companyId) : [];
  // チームのマネージャーには自分のチームの分だけ（アプリのアイコンの数字と同じ数え方）
  const dashboardData = isCompanyScopeAdmin(membership)
    ? companyDashboardData
    : await scopeDashboardDataToTeams(companyDashboardData, myManagedOrLedTeamIds(membership));

  // derived from the redemptions/promoItems already fetched above instead of
  // running their own separate COUNT/findMany queries for the same rows
  const pendingShipments = redemptions.filter((r) => r.status === "PENDING_SHIPMENT");
  const kpis = computeKpis(dashboardData, promoItems.length, pendingShipments.length);
  const autoTodos = computeAutoTodoItems(dashboardData, pendingShipments);
  const shortageEntries = computeShortageEntries(dashboardData);
  const unconfirmedShiftEntries = computeUnconfirmedShiftEntries(dashboardData);
  const pendingReportEntries = computePendingReportEntries(dashboardData, membership.companyId);
  const pendingContractStaff = dashboardData.pendingContractStaff;
  const expiringContractStaff = dashboardData.expiringContractStaff;
  const duePaidLeaveGrants = dashboardData.duePaidLeaveGrants;

  const currentUserName = audience.find((a) => a.userId === userId)?.name ?? "";
  // 「お知らせを作成」（?announce=1）からはお知らせのタブ、以前の「管理者だけのお知らせ」の通知（?announce=list）と
  // ?open=managerNotes からは管理メモのタブを開く
  const initialTab =
    open === "promoOrders"
      ? ("promoOrders" as const)
      : sp.announce === "1"
        ? ("announcements" as const)
        : sp.announce === "list" || open === "managerNotes"
          ? ("managerNotes" as const)
          : undefined;
  // "expiring"は契約満了間近ポップアップが契約書未確認ポップアップに統合
  // される前の旧リンク（やることリストの履歴等）向けの後方互換。
  const initialOpenPopup =
    open === "contracts" || open === "expiring"
      ? ("contracts" as const)
      : open === "paidLeave"
        ? ("paidLeave" as const)
        : open === "unconfirmed"
          ? ("unconfirmed" as const)
          : open === "reports" && !reportId
            ? ("reports" as const)
            : undefined;
  const initialReportDetailId = open === "reports" ? reportId : undefined;

  sortTemplatesByUsage(templates);

  // スタッフへのお知らせ：本部は全部、チームのマネージャーは自分のチーム宛ての分だけ
  const canPostToAll = isCompanyScopeAdmin(membership);
  const managedTeamIds = membership.teamMemberships.filter((tm) => tm.role === "TEAM_MANAGER").map((tm) => tm.teamId);
  const [announcements, announcementTeams, announcementStaff] = await Promise.all([
    listCompanyAnnouncements(membership.companyId, canPostToAll ? null : managedTeamIds),
    prisma.team.findMany({
      where: { companyId: membership.companyId, ...(canPostToAll ? {} : { id: { in: managedTeamIds } }) },
      select: { id: true, name: true },
      orderBy: { createdAt: "asc" },
    }),
    canPostToAll ? listAnnouncementCandidates(membership.companyId) : Promise.resolve([]),
  ]);
  const startGuide = isCompanyScopeAdmin(membership) ? await getStartGuide(company) : null;
  // 管理メモ：本部の管理者・編集者とマネージャーだけ
  const managerNotes = canUseManagerNotes(membership) ? await listManagerNotes(membership.companyId) : null;

  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-8 sm:py-10">
      {startGuide ? <StartGuide companyId={membership.companyId} {...startGuide} /> : null}
      <DashboardView
        key={`${open ?? "default"}-${reportId ?? ""}-${teamFilter ?? ""}-${groupFilter ?? ""}-${sp.announce ?? ""}`}
        kpis={kpis}
        autoTodos={autoTodos}
        openTodos={openTodos.map((t) => ({
          id: t.id,
          title: t.title,
          dueDate: t.dueDate?.toISOString().slice(0, 10) ?? "",
          recipientName: t.recipient?.name ?? "",
          comments: t.comments.map((c) => ({ id: c.id, authorUserId: c.authorUserId, authorName: c.author.name, body: c.body })),
        }))}
        resolvedTodos={resolvedTodos.map((t) => ({
          id: t.id,
          title: t.title,
          dueDate: t.dueDate?.toISOString().slice(0, 10) ?? "",
          createdByName: t.createdBy?.name ?? "",
          recipientName: t.recipient?.name ?? "",
          resolvedAt: t.resolvedAt?.toISOString().slice(0, 10) ?? "",
          comments: t.comments.map((c) => ({ id: c.id, authorUserId: c.authorUserId, authorName: c.author.name, body: c.body })),
        }))}
        currentUserId={userId}
        currentUserName={currentUserName}
        recipientOptions={audience.map((a) => ({ id: a.userId, name: a.name }))}
        promoItems={promoItems.map((p) => ({
          id: p.id,
          imageUrl: p.imageUrl,
          imageUrls: promoImageUrls(p),
          name: p.name,
          pointsCost: p.pointsCost,
          stock: p.stock,
          description: p.description,
          visibility: p.visibility === "PUBLIC" ? ("PUBLIC" as const) : ("OWN_STAFF" as const),
        }))}
        promoOrders={redemptions.map((r) => ({
          external: r.external,
          id: r.id,
          itemName: r.promoItem.name,
          itemImageUrl: r.promoItem.imageUrl,
          staffName: r.staff.name,
          status: r.status,
          createdAt: r.createdAt.toISOString().slice(0, 10),
          shippingAddress: r.shippingAddress,
          shippingPhone: r.shippingPhone,
          shippingRecipientName: r.shippingRecipientName,
          shippingPostalCode: r.shippingPostalCode,
        }))}
        shortageEntries={shortageEntries}
        unconfirmedShiftEntries={unconfirmedShiftEntries}
        pendingReportEntries={pendingReportEntries}
        pendingContractStaff={pendingContractStaff}
        expiringContractStaff={expiringContractStaff}
        duePaidLeaveGrants={duePaidLeaveGrants}
        missingDocumentStaff={dashboardData.missingDocumentStaff}
        awaitingConsentStaff={dashboardData.awaitingConsentStaff}
        companyName={company.name}
        canCreateTemplate={isCompanyScopeAdmin(membership)}
        contractClients={clients.map((c) => ({
          id: c.id,
          name: c.clientCompany?.name ?? c.proxyName ?? "(名称未設定)",
        }))}
        contractTemplates={templates
          // LOCKED（既に誰か契約中）でも「そのまま契約する」で複数人に
          // 割り当てられるようにするため、ARCHIVED以外は選択肢に含める。
          // isUploadOnlyの軽量テンプレは通常の生成フローの選択肢には出さない。
          .filter((t) => t.status !== "ARCHIVED" && !t.isUploadOnly)
          .map((t) => ({
            id: t.id,
            title: t.title,
            employmentType: t.employmentType,
            workplaceType: t.workplaceType,
            workplaceNote: t.workplaceNote,
            clientName: t.workplaceNote ?? t.companyRelationship?.clientCompany?.name ?? t.companyRelationship?.proxyName ?? null,
            jobDescription: t.jobDescription,
            scheduleType: t.scheduleType,
            workStartTime: t.workStartTime,
            workEndTime: t.workEndTime,
            actualWorkMinutes: t.actualWorkMinutes,
            breakMinutes: t.breakMinutes,
            hasOvertime: t.hasOvertime,
            requireIdDocument: t.requireIdDocument,
            requireBankInfo: t.requireBankInfo,
            overtimeNote: t.overtimeNote,
            fixedWeekdays: t.fixedWeekdays,
            shiftPatternNote: t.shiftPatternNote,
            restNote: t.restNote,
            wageType: t.wageType,
            wageAmount: t.wageAmount,
            paymentClosingDay: t.paymentClosingDay,
            paymentDay: t.paymentDay,
            paymentMethod: t.paymentMethod,
            contractPeriodType: t.contractPeriodType,
            contractStartDate: t.contractStartDate.toISOString().slice(0, 10),
            contractEndDate: t.contractEndDate ? t.contractEndDate.toISOString().slice(0, 10) : null,
            extraItems: (t.extraItems as { label: string; value: string }[] | null) ?? [],
            status: t.status,
            contractedStaffNames: t.staffContracts.filter((sc) => sc.status !== "ENDED").map((sc) => sc.staff.name),
          }))}
        uploadOnlyTemplates={uploadOnlyTemplates.map((t) => ({
          id: t.id,
          title: t.title,
          employmentTypeLabel: EMPLOYMENT_TYPE_LABEL[t.employmentType] ?? t.employmentType,
          jobDescription: t.jobDescription,
          wageLabel: `${WAGE_TYPE_LABEL[t.wageType]}${t.wageAmount}円`,
          contractStartDate: t.contractStartDate.toISOString().slice(0, 10),
        }))}
        initialTab={initialTab}
        initialOpenPopup={initialOpenPopup}
        initialReportDetailId={initialReportDetailId}
        initialTeamFilter={teamFilter}
        initialGroupFilter={groupFilter}
        managerNotesPanel={managerNotes ? <ManagerNotesPanel notes={managerNotes} /> : undefined}
        announcementsPanel={
          canPostToAll || announcementTeams.length > 0 ? (
            <CompanyAnnouncementsCard
              key={sp.announce === "1" ? "announce" : "default"}
              announcements={announcements}
              teams={announcementTeams}
              staffOptions={announcementStaff}
              canPostToAll={canPostToAll}
              initialOpen={sp.announce === "1"}
              embedded
            />
          ) : undefined
        }
      />
    </main>
  );
}
