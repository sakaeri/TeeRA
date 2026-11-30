import "server-only";
import { approvalPeriodMonth, isMonthlyApproval, isMonthlyApprovalDeferred } from "@/lib/reportApprovalTiming";
import { prisma } from "@/lib/prisma";
import { listPendingReportsForCompany } from "@/lib/domain/workReports";
import { listStaffWithSummary } from "@/lib/domain/roster";
import { listDuePaidLeaveGrants } from "@/lib/domain/paidLeave";
import { todayJst } from "@/lib/date";
import { listStaffMissingDocuments } from "@/lib/domain/requiredDocuments";

// 仮アカウント（isProxy）は本人ログインができず自己サービスの同意フローに
// 乗れない一時的なプレースホルダーなので、本アカウント連携されるまで
// 契約書未確認からは除外する。
export async function listPendingContractStaff(companyId: string) {
  const staff = await listStaffWithSummary(companyId);
  return staff
    .filter((s) => s.contractStatus === "未送付" && !s.isProxy)
    .map((s) => ({ userId: s.userId, name: s.name }));
}

// 契約書を送ったが、本人がまだ署名（同意）していないスタッフ（署名待ち）。
// 署名するまでスタッフはアプリを使えない（契約書の画面以外では閉じられない案内が出る）ので、ダッシュボードで気づけるようにする
export async function listAwaitingConsentStaff(companyId: string) {
  const contracts = await prisma.staffContract.findMany({
    where: { status: "PENDING_CONSENT", template: { companyId }, staff: { isProxy: false } },
    include: { staff: { select: { id: true, name: true } }, template: { select: { title: true } } },
    orderBy: { createdAt: "asc" },
  });
  const seen = new Set<string>();
  const rows: { userId: string; name: string; contractTitle: string }[] = [];
  for (const c of contracts) {
    if (seen.has(c.staffUserId)) continue;
    seen.add(c.staffUserId);
    rows.push({ userId: c.staffUserId, name: c.staff.name, contractTitle: c.template.title });
  }
  return rows;
}

// 契約満了間近: 終了していない契約のうち、契約終了日が「今日〜10日後」の
// 範囲に入っているもの（=まだ間に合ううちに気づけるようにするアラート）。
// 終了日を過ぎたものは対象から外れる（満了したらこの一覧からは消える —
// 実際に終了させる操作はスタッフ詳細の「終了する」で別途行う）。期間の定め
// が無い契約（終了日null）は対象外。
const EXPIRING_CONTRACT_WINDOW_DAYS = 10;

export async function listExpiringContractStaff(companyId: string) {
  const today = new Date(`${todayJst()}T00:00:00.000Z`);
  const horizon = new Date(today);
  horizon.setUTCDate(horizon.getUTCDate() + EXPIRING_CONTRACT_WINDOW_DAYS);

  const contracts = await prisma.staffContract.findMany({
    where: { status: { not: "ENDED" }, template: { companyId } },
    include: { template: true, staff: true },
  });

  return contracts
    .map((c) => ({ c, endDate: c.contractEndDate ?? c.template.contractEndDate }))
    .filter((x): x is { c: (typeof contracts)[number]; endDate: Date } => x.endDate !== null)
    .filter((x) => x.endDate >= today && x.endDate <= horizon)
    .sort((a, b) => a.endDate.getTime() - b.endDate.getTime())
    .map(({ c, endDate }) => ({
      staffContractId: c.id,
      staffUserId: c.staffUserId,
      staffName: c.staff.name,
      contractTitle: c.template.title,
      contractEndDate: endDate.toISOString().slice(0, 10),
    }));
}

// The dashboard needs the same underlying queues (shortage recruitments,
// shift requests, pending reports, pending contracts) for several different
// views (KPI counts, the auto-generated to-do rows, and each KPI card's own
// popup list). Fetching them once here and deriving every view from the
// same in-memory result — instead of each view independently re-querying —
// is what keeps the dashboard's page load to a handful of round trips
// instead of the same handful of queries repeated 3-4x over.
export async function loadDashboardData(companyId: string) {
  const today = new Date(`${todayJst()}T00:00:00.000Z`);
  const [
    shortageRecruitments,
    allShiftRequests,
    allPendingReports,
    pendingContractStaff,
    expiringContractStaff,
    duePaidLeaveGrants,
    heldShifts,
    missingDocumentStaff,
    transferFeeReviews,
    awaitingConsentStaff,
    submittedStaffInvoices,
  ] = await Promise.all([
      // 日付が過ぎた募集はもう応募のしようがないので、埋まらないまま残って
      // いても欠員件数・やることリストからは対象外にする（過去日は消えて
      // いい、というのが期待挙動）。
      // 依頼主（仮アカウント）の代わりに出したオーダーは依頼主の人集めで、自社の欠員ではないので
      // 欠員件数・欠員シフト・やることには出さない（カレンダーの募集一覧にだけ出る）。
      prisma.publicRecruitment.findMany({
        where: { companyId, status: "PUBLISHED", date: { gte: today }, companyRelationshipId: null },
        include: { entries: true },
        orderBy: { date: "asc" },
      }),
      prisma.shiftRequest.findMany({
        where: { companyId, status: "PENDING" },
        include: { staff: true, team: { select: { name: true } } },
        orderBy: { createdAt: "asc" },
      }),
      listPendingReportsForCompany(companyId),
      listPendingContractStaff(companyId),
      listExpiringContractStaff(companyId),
      listDuePaidLeaveGrants(companyId),
      // 依頼主の取り消しで調整中になったシフト（振り替えるか休みにするかを決める）
      prisma.shift.findMany({
        where: { companyId, status: "ON_HOLD", date: { gte: today } },
        include: { staff: true, companyRelationship: { include: { clientCompany: true } } },
        orderBy: { date: "asc" },
      }),
      // 会社が必須にしている身分証・振込先をまだ出していないスタッフ
      listStaffMissingDocuments(companyId),
      // スタッフが業務報告で別の勤務先に振り替えた（元の依頼主へのキャンセル料を確認する）
      prisma.shiftCancellation.findMany({
        where: { feeReviewPending: true, shift: { companyId } },
        include: { shift: { include: { staff: true, companyRelationship: { include: { clientCompany: true } } } } },
        orderBy: { createdAt: "asc" },
      }),
      // 契約書を送ったが、本人がまだ署名していないスタッフ
      listAwaitingConsentStaff(companyId),
      // 業務委託のスタッフから届いて、まだ承認・差し戻ししていない請求書
      listSubmittedStaffInvoices(companyId),
    ]);

  // 希望日が複数（datesは配列）あり得るため、1件でも今日以降の希望日が
  // 残っていれば表示対象とする（全ての希望日が過ぎたものだけを除外）。
  // scalarリストなのでPrisma側の範囲フィルタでは絞り込めず、取得後にJSで
  // 判定する。
  const shiftRequests = allShiftRequests.filter((sr) => sr.dates.some((d) => d >= today));
  // 未確定シフトのカードに「シフト作成済み」の日を薄い緑で出すため、希望を出しているスタッフのこれからのシフト
  const requestStaffIds = [...new Set(shiftRequests.map((r) => r.staffUserId))];
  const requestStaffShifts = requestStaffIds.length
    ? await prisma.shift.findMany({
        where: {
          companyId,
          staffUserId: { in: requestStaffIds },
          date: { gte: today },
          status: { notIn: ["SUPERSEDED", "CANCELLED"] },
        },
        select: { staffUserId: true, date: true },
      })
    : [];
  // 承認を「月末にまとめて」にしている仮の依頼主の分は、月の途中は出さない（件数・やること・アイコンの数字）
  const todayStr = todayJst();
  const pendingReports = allPendingReports.filter(
    (r) => !isMonthlyApprovalDeferred(r.shift.companyRelationship, r.shift.date, todayStr),
  );

  return {
    shortageRecruitments,
    shiftRequests,
    requestStaffShifts,
    pendingReports,
    pendingContractStaff,
    expiringContractStaff,
    duePaidLeaveGrants,
    heldShifts,
    missingDocumentStaff,
    transferFeeReviews,
    awaitingConsentStaff,
    submittedStaffInvoices,
  };
}

export type DashboardData = Awaited<ReturnType<typeof loadDashboardData>>;

// チームのマネージャー/リーダーには、自分のチームの分だけを見せる（本部の
// 管理者/編集者は会社全体）。チームの判定は、シフト・募集に付いたチーム、
// またはそのスタッフがチームのメンバーかどうかで行う。シフト希望は、出した時点の
// チームではなく今のチームで判定する（チームを移ったスタッフの分が前のチームに残らないように）。
export async function scopeDashboardDataToTeams(data: DashboardData, teamIds: string[]): Promise<DashboardData> {
  const teams = new Set(teamIds);
  const members = new Set(
    (
      await prisma.teamMembership.findMany({ where: { teamId: { in: teamIds } }, select: { userId: true } })
    ).map((m) => m.userId),
  );
  const inTeam = (teamId: string | null | undefined) => Boolean(teamId && teams.has(teamId));
  return {
    ...data,
    shortageRecruitments: data.shortageRecruitments.filter((r) => inTeam(r.teamId)),
    shiftRequests: data.shiftRequests.filter((r) => members.has(r.staffUserId)),
    pendingReports: data.pendingReports.filter((r) => inTeam(r.shift.teamId) || members.has(r.staffUserId)),
    pendingContractStaff: data.pendingContractStaff.filter((s) => members.has(s.userId)),
    expiringContractStaff: data.expiringContractStaff.filter((s) => members.has(s.staffUserId)),
    duePaidLeaveGrants: data.duePaidLeaveGrants.filter((g) => members.has(g.staffUserId)),
    heldShifts: data.heldShifts.filter((s) => inTeam(s.teamId) || members.has(s.staffUserId)),
    transferFeeReviews: data.transferFeeReviews.filter((c) => inTeam(c.shift.teamId) || members.has(c.shift.staffUserId)),
    missingDocumentStaff: data.missingDocumentStaff.filter((s) => members.has(s.userId)),
    awaitingConsentStaff: data.awaitingConsentStaff.filter((s) => members.has(s.userId)),
    submittedStaffInvoices: data.submittedStaffInvoices.filter((inv) => members.has(inv.staffUserId)),
  };
}

// アプリのアイコンに出す数字のうち、ダッシュボードの「対応が必要な件数」の合計
// （欠員・未確定シフト・業務報告未承認・契約書未確認・契約満了間近・有給付与予定・書類未提出）。
// やることリストや販促品は含めない。
// アプリのアイコンの数字（管理者・マネージャーの分）。すぐ対応が要る「未確定シフト」と
// 「業務報告の未承認」だけを数える（契約書の未確認などは長く残って数字が下がらないため、
// ダッシュボードには出すがアイコンの数字には入れない）。
export function countDashboardAttention(data: DashboardData) {
  const kpis = computeKpis(data, 0, 0);
  return kpis.unconfirmedShiftCount + kpis.pendingReportCount;
}
type PendingShipment = { id: string; promoItem: { name: string }; staff: { name: string } };

export function computeKpis(
  data: DashboardData,
  promoItemCount: number,
  pendingShipmentCount: number,
) {
  const shortageCount = data.shortageRecruitments.filter(
    (r) => r.entries.filter((e) => e.status !== "REJECTED").length < r.maxEntries,
  ).length;

  return {
    shortageCount,
    // 出勤希望と、まだ「休みで確定」していない休み希望（これからの日があるもの）を数える
    // 未確定シフトのカードの数（出勤希望はスタッフ×備考、休み希望はスタッフごと）
    unconfirmedShiftCount: new Set(data.shiftRequests.filter(isUnconfirmedRequest).map(requestGroupKey)).size,
    pendingReportCount: data.pendingReports.length,
    // 未送付と署名待ち（どちらも「契約書未確認」のカードに出す）
    pendingContractCount: data.pendingContractStaff.length + data.awaitingConsentStaff.length,
    expiringContractCount: data.expiringContractStaff.length,
    duePaidLeaveGrantCount: data.duePaidLeaveGrants.length,
    // 「契約書未確認」のカードに合算するため、契約書の同意待ちと重なるスタッフは数えない
    // （同じ人を2回数えないように）
    missingDocumentCount: data.missingDocumentStaff.filter(
      (s) =>
        !data.pendingContractStaff.some((p) => p.userId === s.userId) &&
        !data.awaitingConsentStaff.some((p) => p.userId === s.userId),
    ).length,
    promoItemCount,
    pendingShipmentCount,
  };
}

export function computeShortageEntries(data: DashboardData) {
  return data.shortageRecruitments
    .map((r) => ({
      id: r.id,
      title: r.title,
      date: r.date.toISOString().slice(0, 10),
      startTime: r.startTime,
      endTime: r.endTime,
      filled: r.entries.filter((e) => e.status !== "REJECTED").length,
      maxEntries: r.maxEntries,
    }))
    .filter((r) => r.filled < r.maxEntries);
}

// 未確定シフトのまとめ方：出勤希望はスタッフ×備考（同じ備考の申請だけまとめてシフトを作れるように）、
// 休み希望はスタッフごと
function requestGroupKey(r: { staffUserId: string; desire: string; note: string | null }) {
  return r.desire === "WORK" ? `${r.staffUserId}:WORK:${r.note?.trim() ?? ""}` : `${r.staffUserId}:OFF`;
}

// ダッシュボードの「未確定シフト」に出すもの：出勤希望（シフトを作るか見送るまで）と、
// 会社がまだ「休みで確定」していない休み希望（これからの日があるもの）
function isUnconfirmedRequest(r: { desire: string; acknowledgedAt: Date | null; dates: Date[] }) {
  if (r.desire === "WORK") return true;
  const today = new Date(`${todayJst()}T00:00:00.000Z`);
  return r.acknowledgedAt === null && r.dates.some((d) => d >= today);
}

export function computeUnconfirmedShiftEntries(data: DashboardData) {
  const todayStr = todayJst();
  // スタッフごとの休み希望の日（確認済みも含む。出勤希望のカードのカレンダーにも薄い赤で出す）
  const offDatesByStaff = new Map<string, string[]>();
  for (const r of data.shiftRequests) {
    if (r.desire !== "OFF") continue;
    const ds = r.dates.map((d) => d.toISOString().slice(0, 10)).filter((d) => d >= todayStr);
    offDatesByStaff.set(r.staffUserId, [...(offDatesByStaff.get(r.staffUserId) ?? []), ...ds]);
  }
  const shiftDatesByStaff = new Map<string, string[]>();
  for (const sh of data.requestStaffShifts) {
    if (!sh.staffUserId) continue;
    shiftDatesByStaff.set(sh.staffUserId, [...(shiftDatesByStaff.get(sh.staffUserId) ?? []), sh.date.toISOString().slice(0, 10)]);
  }
  // 出勤希望はスタッフ×備考ごと、休み希望はスタッフごとに1枚のカードにまとめる（1日ずつ申請する人がいても見やすいように）
  const groups = new Map<
    string,
    {
      id: string;
      teamKey: string;
      staffName: string;
      desire: string;
      requests: { id: string; dates: string[]; note: string | null }[];
      offDates: string[];
      shiftDates: string[];
    }
  >();
  for (const r of data.shiftRequests.filter(isUnconfirmedRequest)) {
    const key = requestGroupKey(r);
    const g = groups.get(key) ?? {
      id: r.id,
      teamKey: r.teamId ?? "none",
      staffName: r.staff.name,
      desire: r.desire,
      requests: [],
      offDates: r.desire === "WORK" ? (offDatesByStaff.get(r.staffUserId) ?? []) : [],
      shiftDates: shiftDatesByStaff.get(r.staffUserId) ?? [],
    };
    g.requests.push({ id: r.id, dates: r.dates.map((d) => d.toISOString().slice(0, 10)), note: r.note });
    groups.set(key, g);
  }
  // 同じスタッフのカード（備考ごと・休み希望）は並べて出す
  const staffOrder: string[] = [];
  for (const k of groups.keys()) {
    const staffId = k.split(":")[0];
    if (!staffOrder.includes(staffId)) staffOrder.push(staffId);
  }
  const sorted = [...groups.entries()]
    .sort(([a], [b]) => staffOrder.indexOf(a.split(":")[0]) - staffOrder.indexOf(b.split(":")[0]))
    .map(([, g]) => g);
  return sorted.map((g) => ({
    ...g,
    requestIds: g.requests.map((r) => r.id),
    dates: [...new Set(g.requests.flatMap((r) => r.dates))].sort(),
    notes: [...new Set(g.requests.map((r) => r.note?.trim()).filter((n): n is string => Boolean(n)))],
  }));
}

const REPORT_OUTCOME_LABEL: Record<string, string> = {
  WORKED: "出勤した",
  ABSENT: "欠勤",
  CANCELLED_BY_EMPLOYER: "勤務先からのキャンセル",
};

function formatJstTime(date: Date) {
  return new Intl.DateTimeFormat("ja-JP", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Tokyo",
  }).format(date);
}

export function computePendingReportEntries(data: DashboardData, companyId?: string) {
  return data.pendingReports.map((r) => ({
    id: r.id,
    teamKey: r.shift.teamId ?? "none",
    // 「月末にまとめて」の依頼主の分は、依頼主×月でまとめて開く・承認する
    monthlyKey: isMonthlyApproval(r.shift.companyRelationship)
      ? `${r.shift.companyRelationshipId}:${approvalPeriodMonth(r.shift.companyRelationship, r.shift.date.toISOString().slice(0, 10))}`
      : null,
    staffName: r.staff.name,
    teamName: r.shift.team?.name ?? null,
    date: r.shift.date.toISOString().slice(0, 10),
    startTime: r.shift.startTime,
    endTime: r.shift.endTime,
    outcome: REPORT_OUTCOME_LABEL[r.outcome] ?? r.outcome,
    clockIn: r.clockIn ? formatJstTime(r.clockIn) : null,
    clockOut: r.clockOut ? formatJstTime(r.clockOut) : null,
    breakMinutes: r.breakMinutes,
    computedHours: (r.computedMinutes / 60).toFixed(1),
    comment: r.comment,
    taskName: r.taskName ?? r.shift.taskName,
    isUnscheduled: r.shift.createdVia === "STAFF_REPORT",
    workplaceName: r.shift.companyRelationship
      ? (r.shift.companyRelationship.clientCompany?.name ?? r.shift.companyRelationship.proxyName ?? "依頼主")
      : "社内",
    companyRelationshipId: r.shift.companyRelationshipId,
    // スタッフが業務報告で勤務先を変えた（振替）時の、変更前の勤務先
    workplaceChangedByStaffFrom: r.workplaceChangedByStaff ? r.workplaceChangedFrom : null,
    // 依頼主のオーダーから入ったシフトや、派遣会社と共有しているシフトは勤務先を変えられない
    workplaceLocked: Boolean(r.shift.publicRecruitmentId) || (companyId !== undefined && r.shift.companyId !== companyId),
  }));
}

export type AutoTodoItem = {
  id: string;
  kind: "業務報告" | "欠員" | "シフト" | "調整中" | "振替" | "契約書" | "契約満了" | "有給付与" | "販促品" | "請求書" | "キャンセル";
  text: string;
  actionLabel: string;
  actionHref: string;
  // 振替：その場で「キャンセル料の確認」を開くための、取り消しになったシフト
  transferShiftId?: string;
};

// Auto-generated to-do rows are derived live from the same queues shown
// elsewhere (work-report approvals, shift requests, recruitment shortfall,
// pending shipments) rather than materialized by a background job — see
// loadDashboardData for why they're fetched once and shared. Contract items
// here are staff with NO StaffContract at all yet (see listPendingContractStaff)
// — i.e. "an admin still needs to generate something for this person". A
// staff who already has a PENDING_CONSENT contract (generated, awaiting their
// own consent) is a different kind of to-do — waiting on the staff, not the
// admin — and is intentionally not surfaced here; see the roster's 確認待ち
// label (listStaffWithSummary) for that state instead.
// 欠員を「やること」に出すのは、勤務日の何日前から
const SHORTAGE_TODO_DAYS_BEFORE = 3;

function addDaysToDateStr(dateStr: string, days: number) {
  const d = new Date(`${dateStr}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function computeAutoTodoItems(data: DashboardData, pendingShipments: PendingShipment[]): AutoTodoItem[] {
  const { shortageRecruitments, shiftRequests, pendingReports, pendingContractStaff, expiringContractStaff, duePaidLeaveGrants } =
    data;
  const items: AutoTodoItem[] = [];

  // 欠員は、スタッフ側の募集に出ていてスタッフが自分で応募するので、出したばかりのうちは
  // 会社がやることは無い。勤務日の3日前になっても足りない時だけ「やること」に出す。
  const shortageDeadline = addDaysToDateStr(todayJst(), SHORTAGE_TODO_DAYS_BEFORE);
  for (const r of shortageRecruitments) {
    const filled = r.entries.filter((e) => e.status !== "REJECTED").length;
    const dateStr = r.date.toISOString().slice(0, 10);
    if (filled < r.maxEntries && dateStr <= shortageDeadline) {
      items.push({
        id: `shortage-${r.id}`,
        kind: "欠員",
        text: `${r.title}（${dateStr}）が${r.maxEntries - filled}名不足しています`,
        actionLabel: "カレンダーで確認",
        actionHref: `/company/calendar?date=${dateStr}`,
      });
    }
  }

  // 出勤希望と、まだ確認していない休み希望。1件ずつ並べると長くなるので、チームごとに「◯件あります」の1行にまとめ、
  // タップするとそのチームの分だけの一覧（未確定シフトのポップアップ）が開く。
  const today = new Date(`${todayJst()}T00:00:00.000Z`);
  const workRequests = shiftRequests
    .filter((r) => r.dates.some((d) => d >= today) && (r.desire === "WORK" || r.acknowledgedAt === null))
    // カードの単位（出勤希望はスタッフ×備考、休み希望はスタッフ）で1件と数える
    .filter((r, i, arr) => arr.findIndex((x) => requestGroupKey(x) === requestGroupKey(r)) === i);
  for (const group of groupByTeam(workRequests.map((r) => ({ teamId: r.teamId, teamName: r.team?.name ?? null })))) {
    items.push({
      id: `shift-team-${group.key}`,
      kind: "シフト",
      text: `未確定のシフト希望が${group.count}件あります${group.label}`,
      actionLabel: "一覧を見る",
      actionHref: `/company?open=unconfirmed&team=${group.key}`,
    });
  }

  for (const shift of data.heldShifts) {
    const dateStr = shift.date.toISOString().slice(0, 10);
    const clientName = shift.companyRelationship?.clientCompany?.name ?? shift.companyRelationship?.proxyName ?? "依頼主";
    items.push({
      id: `held-${shift.id}`,
      kind: "調整中",
      text: `${shift.staff.name}さんの${dateStr}のシフトが${clientName}の取り消しで調整中です（振り替えるか休みにしてください）`,
      actionLabel: "カレンダーで確認",
      actionHref: `/company/calendar?date=${dateStr}`,
    });
  }

  for (const c of data.transferFeeReviews) {
    const dateStr = c.shift.date.toISOString().slice(0, 10);
    const clientName = c.shift.companyRelationship?.clientCompany?.name ?? c.shift.companyRelationship?.proxyName ?? "依頼主";
    items.push({
      id: `transfer-fee-${c.id}`,
      kind: c.transferredByStaff ? "振替" : "キャンセル",
      text: c.transferredByStaff
        ? `${c.shift.staff.name}さんが${dateStr}に${clientName}から別の現場に振り替えました（${clientName}へのキャンセル料を確認してください）`
        : c.source === "STAFF_REPORTED"
          ? `${c.shift.staff.name}さんの${dateStr}の${clientName}は勤務先キャンセルでした（${clientName}へのキャンセル料を確認してください）`
          : `${clientName}が${dateStr}のオーダーを取り消しました（${c.shift.staff.name}さんの分のキャンセル料を確認してください）`,
      actionLabel: "キャンセル料を決める",
      actionHref: `/company/calendar?date=${dateStr}`,
      transferShiftId: c.shiftId,
    });
  }

  // 「月末にまとめて」の依頼主の分（月が終わったもの）は、依頼主×月ごとに1行
  const monthlyGroups = new Map<string, { name: string; month: string; count: number }>();
  for (const r of pendingReports.filter((x) => isMonthlyApproval(x.shift.companyRelationship))) {
    const month = approvalPeriodMonth(r.shift.companyRelationship, r.shift.date.toISOString().slice(0, 10));
    const key = `${r.shift.companyRelationshipId}:${month}`;
    const g = monthlyGroups.get(key) ?? { name: r.shift.companyRelationship?.proxyName ?? "依頼主", month, count: 0 };
    g.count += 1;
    monthlyGroups.set(key, g);
  }
  for (const [key, g] of [...monthlyGroups.entries()].sort((a, b) => a[1].month.localeCompare(b[1].month))) {
    items.push({
      id: `report-monthly-${key}`,
      kind: "業務報告",
      text: `${g.name}の${Number(g.month.slice(5))}月分の業務報告が${g.count}件、未承認です`,
      actionLabel: "一覧を見る",
      actionHref: `/company?open=reports&group=${encodeURIComponent(key)}`,
    });
  }

  // 業務報告の未承認も、チームごとに1行にまとめる（一覧から1件ずつ確認・承認できる）
  const eachReports = pendingReports.filter((x) => !isMonthlyApproval(x.shift.companyRelationship));
  for (const group of groupByTeam(eachReports.map((r) => ({ teamId: r.shift.teamId, teamName: r.shift.team?.name ?? null })))) {
    items.push({
      id: `report-team-${group.key}`,
      kind: "業務報告",
      text: `未承認の業務報告が${group.count}件あります${group.label}`,
      actionLabel: "一覧を見る",
      actionHref: `/company?open=reports&team=${group.key}`,
    });
  }

  // 業務委託のスタッフから届いた請求書（承認か差し戻しをすると消える）
  for (const inv of data.submittedStaffInvoices) {
    const [y, m] = inv.targetMonth.split("-").map(Number);
    // 差し戻した後に出し直したものは、通知と同じく「直した請求書」
    const resubmitted = inv.reviewedAt !== null;
    items.push({
      id: `staff-invoice-${inv.id}`,
      kind: "請求書",
      text: `${inv.staff.name}さんの${resubmitted ? "直した" : ""}請求書（${y}年${m}月分）が届いています`,
      actionLabel: "確認する",
      actionHref: `/company/payroll?month=${inv.targetMonth}`,
    });
  }

  for (const staff of pendingContractStaff) {
    items.push({
      id: `contract-${staff.userId}`,
      kind: "契約書",
      text: `${staff.name}さんの契約書が未送付です`,
      actionLabel: "確認する",
      actionHref: "/company?open=contracts",
    });
  }

  // 署名待ち（送ったがまだ署名していない）は、スタッフ本人の対応待ちなので やること には出さない
  // （「契約書未確認」のカードと一覧にだけ出す）

  for (const c of expiringContractStaff) {
    items.push({
      id: `expiring-${c.staffContractId}`,
      kind: "契約満了",
      text: `${c.staffName}さんの契約（${c.contractTitle}）が${c.contractEndDate}に満了します`,
      actionLabel: "確認する",
      actionHref: "/company?open=contracts",
    });
  }

  for (const g of duePaidLeaveGrants) {
    items.push({
      id: `paidleave-${g.membershipId}`,
      kind: "有給付与",
      text: `${g.staffName}さんの有給休暇の次回付与予定日（${g.nextGrantDate}）です`,
      actionLabel: "確認する",
      actionHref: "/company?open=paidLeave",
    });
  }

  for (const redemption of pendingShipments) {
    items.push({
      id: `promo-${redemption.id}`,
      kind: "販促品",
      text: `発送待ち：${redemption.promoItem.name}の注文があります（${redemption.staff.name}さん）`,
      actionLabel: "確認する",
      actionHref: "/company?open=promoOrders",
    });
  }

  return items;
}

// やることリストの「誰宛か」候補・「誰が出したか」の解決対象 — /company/*
// の入口ガード（requireCompanyAdminOrEditor内のhasAnyTeamManagementRole判定）
// で入場できる全員と一致させる。本部管理者/編集者だけでなく、チームの
// マネージャー/リーダー（会社レベルの役職はSTAFFのまま）も対象に含む。
export async function listDashboardAudience(companyId: string) {
  const [companyMembers, teamManagers] = await Promise.all([
    prisma.companyMembership.findMany({
      where: { companyId, role: { in: ["COMPANY_ADMIN", "COMPANY_EDITOR"] } },
      include: { user: true },
    }),
    prisma.teamMembership.findMany({
      where: { team: { companyId }, role: { in: ["TEAM_MANAGER", "TEAM_LEADER"] } },
      include: { user: true },
    }),
  ]);
  const byUserId = new Map<string, { userId: string; name: string }>();
  for (const m of companyMembers) byUserId.set(m.userId, { userId: m.userId, name: m.user.name });
  for (const m of teamManagers) byUserId.set(m.userId, { userId: m.userId, name: m.user.name });
  return [...byUserId.values()].sort((a, b) => a.name.localeCompare(b.name, "ja"));
}

export async function listManualTodos(companyId: string, status: "OPEN" | "RESOLVED") {
  return prisma.todoItem.findMany({
    where: { companyId, kind: "MANUAL", status },
    include: { recipient: true, createdBy: true, comments: { include: { author: true }, orderBy: { createdAt: "asc" } } },
    orderBy: status === "OPEN" ? { dueDate: "asc" } : { resolvedAt: "desc" },
  });
}

export async function createManualTodo(params: {
  companyId: string;
  teamId?: string;
  title: string;
  dueDate: Date;
  recipientUserId: string;
  createdByUserId: string;
  imageUrl?: string;
}) {
  // 誰宛か is restricted to same-company/same-team members — enforced by the
  // caller resolving recipientUserId from the company's own roster/team list.
  return prisma.todoItem.create({
    data: {
      companyId: params.companyId,
      teamId: params.teamId,
      kind: "MANUAL",
      title: params.title,
      dueDate: params.dueDate,
      recipientUserId: params.recipientUserId,
      createdByUserId: params.createdByUserId,
      imageUrl: params.imageUrl,
    },
  });
}

export async function resolveTodo(id: string) {
  return prisma.todoItem.update({ where: { id }, data: { status: "RESOLVED", resolvedAt: new Date() } });
}

export async function reopenTodo(id: string) {
  return prisma.todoItem.update({ where: { id }, data: { status: "OPEN", resolvedAt: null } });
}

export async function addTodoComment(params: { todoItemId: string; authorUserId: string; body: string }) {
  return prisma.todoComment.create({
    data: { todoItemId: params.todoItemId, authorUserId: params.authorUserId, body: params.body },
  });
}

// 誤投稿の訂正用 — 自分が書いたコメントだけ削除できる（他人の投稿は消せない）。
// 呼び出し元(actions-todo.ts)でauthorUserId一致を確認済みの前提。
export async function deleteTodoComment(id: string) {
  return prisma.todoComment.delete({ where: { id } });
}

// やることリストのチームごとのまとめ。チームに入っていない分は「チームなし」（チームを
// 使っていない会社では、チーム名を付けない）。チームの作成順ではなく件数の多い順。
function groupByTeam(rows: { teamId: string | null; teamName: string | null }[]) {
  const groups = new Map<string, { key: string; name: string | null; count: number }>();
  for (const r of rows) {
    const key = r.teamId ?? "none";
    const g = groups.get(key) ?? { key, name: r.teamId ? (r.teamName ?? "チーム") : null, count: 0 };
    g.count += 1;
    groups.set(key, g);
  }
  const anyTeam = [...groups.values()].some((g) => g.name !== null);
  return [...groups.values()]
    .sort((a, b) => b.count - a.count)
    .map((g) => ({ key: g.key, count: g.count, label: anyTeam ? `（${g.name ?? "チームなし"}）` : "" }));
}

// 業務委託のスタッフから届いて、まだ承認・差し戻ししていない請求書（やること・メニューの数字）
async function listSubmittedStaffInvoices(companyId: string) {
  return prisma.staffInvoice.findMany({
    where: { companyId, status: "SUBMITTED" },
    select: { id: true, staffUserId: true, targetMonth: true, reviewedAt: true, staff: { select: { name: true } } },
    orderBy: { submittedAt: "asc" },
  });
}

// メニューの「給与/請求」に出す数字。やることと同じ数え方（チームのマネージャーは自分のチームのスタッフの分だけ）
export async function countSubmittedStaffInvoices(companyId: string, teamIds: string[] | null) {
  const rows = await listSubmittedStaffInvoices(companyId);
  if (teamIds === null) return rows.length;
  const members = new Set(
    (await prisma.teamMembership.findMany({ where: { teamId: { in: teamIds } }, select: { userId: true } })).map((m) => m.userId),
  );
  return rows.filter((r) => members.has(r.staffUserId)).length;
}
