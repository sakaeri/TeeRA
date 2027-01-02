import "server-only";
import { normalizeRounding } from "@/lib/timeRounding";
import { overtimeRuleFrom } from "@/lib/overtime";
import { normalizeClosingDay } from "@/lib/closingPeriod";
import { deleteNoteAttachmentFiles, claimNoteAttachments } from "@/lib/domain/noteAttachments";
import { normalizeNoteTitle, noteAttachmentView, type NoteAttachmentInput } from "@/lib/noteAttachments";
import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { reportDisplay } from "@/lib/workReportDisplay";
import { resolveRateVersion } from "@/lib/domain/contracts";
import { computeInvoiceTotals } from "@/lib/domain/invoicing";
import { describeCancelRule, type CancelRule } from "@/lib/domain/cancellation";
import { todayJst, todayJstParts } from "@/lib/date";

function serializeCancelRule(r: CancelRule) {
  return {
    cancelPolicy: r.cancelPolicy,
    cancelDeadlineDaysBefore: r.cancelDeadlineDaysBefore,
    cancelDeadlineTime: r.cancelDeadlineTime,
    cancelFeeAmount: r.cancelFeeAmount,
    cancelStaffHandling: r.cancelStaffHandling,
    label: describeCancelRule(r),
  };
}

// 依頼主一覧 (from this company's perspective as the sending/agency side):
// companies this company sends staff to. ownerCompanyIdでは絞らない —
// 関係を作った側でなくても、自分がagencyCompanyId側として紐づいて
// いれば見える（本アカウント連携の意味を持たせるための双方向可視化）。
// restrictToTeamIdsを渡すと、いずれかのチームに紐付く依頼主だけに絞る
// （チームマネージャー/リーダーが自チーム外の無関係な依頼主まで見えて
// しまわないようにするため）。
export async function listClients(companyId: string, restrictToTeamIds?: string[]) {
  return prisma.companyRelationship.findMany({
    where: {
      agencyCompanyId: companyId,
      ...(restrictToTeamIds ? { teamLinks: { some: { teamId: { in: restrictToTeamIds } } } } : {}),
    },
    include: {
      clientCompany: true,
      _count: { select: { staffPlacements: { where: { active: true } } } },
      teamLinks: { where: { team: { companyId } }, include: { team: true } },
    },
    orderBy: { createdAt: "asc" },
  });
}

// 派遣会社一覧 (from this company's perspective as the receiving/client side):
// companies that send staff to this company. 同上、ownerCompanyIdでは絞らない。
// プロキシ（TeeRAを使っていない、実体の無い）派遣会社はシフト作成で
// StaffPlacementが作られることが構造上無い（シフトは常に自社扱いで
// 作られるため）ので、人数はmembershipsViaAgency（所属タグ付けされた
// スタッフ）側で数える。実体のある派遣会社はこれまで通り配属実績
// （staffPlacements）で数える。
// restrictToTeamIdsを渡すと、いずれかのチームに紐付く派遣会社だけに絞る
// （listClients参照）。
export async function listAgencies(companyId: string, restrictToTeamIds?: string[]) {
  return prisma.companyRelationship.findMany({
    where: {
      clientCompanyId: companyId,
      ...(restrictToTeamIds ? { teamLinks: { some: { teamId: { in: restrictToTeamIds } } } } : {}),
    },
    include: {
      agencyCompany: true,
      _count: { select: { staffPlacements: { where: { active: true } }, membershipsViaAgency: true } },
      teamLinks: { where: { team: { companyId } }, include: { team: true } },
    },
    orderBy: { createdAt: "asc" },
  });
}

// 名簿の「今月のシフト」列：依頼主・派遣会社ごとの今月の確定シフト件数。
// 依頼主・実体のある派遣会社はシフトのcompanyRelationshipIdで数える（派遣会社の
// シフトは派遣会社側が持つので会社では絞らない）。プロキシの派遣会社は
// シフトが自社扱いで作られるため、所属タグ付けされたスタッフの自社シフトで数える。
export async function countMonthlyShiftsByRelationship(
  companyId: string,
  relationshipIds: string[],
  proxyAgencyIds: string[],
): Promise<Map<string, number>> {
  const today = todayJstParts();
  const date = { gte: new Date(Date.UTC(today.year, today.month - 1, 1)), lt: new Date(Date.UTC(today.year, today.month, 1)) };
  const counts = new Map<string, number>();
  if (relationshipIds.length > 0) {
    const grouped = await prisma.shift.groupBy({
      by: ["companyRelationshipId"],
      where: { companyRelationshipId: { in: relationshipIds }, status: "CONFIRMED", date },
      _count: { _all: true },
    });
    for (const g of grouped) if (g.companyRelationshipId) counts.set(g.companyRelationshipId, g._count._all);
  }
  if (proxyAgencyIds.length > 0) {
    const memberships = await prisma.companyMembership.findMany({
      where: { companyId, viaAgencyRelationshipId: { in: proxyAgencyIds } },
      select: { userId: true, viaAgencyRelationshipId: true },
    });
    if (memberships.length > 0) {
      const grouped = await prisma.shift.groupBy({
        by: ["staffUserId"],
        where: { companyId, staffUserId: { in: memberships.map((m) => m.userId) }, status: "CONFIRMED", date },
        _count: { _all: true },
      });
      const byUser = new Map(grouped.map((g) => [g.staffUserId, g._count._all]));
      for (const m of memberships) {
        const id = m.viaAgencyRelationshipId!;
        counts.set(id, (counts.get(id) ?? 0) + (byUser.get(m.userId) ?? 0));
      }
    }
  }
  return counts;
}

// 依頼主が「＋シフトを作成」で、実体のある（プロキシではない）連携済み
// 派遣会社の配属済みスタッフを直接選べるようにするための候補一覧。作成
// されるシフトの実体はagencyCompanyId側（派遣会社）の通常のCLIENT-source
// シフトと全く同じもの（companyId=派遣会社）になるため、プロキシ派遣会社
// （agencyCompanyIdが無い＝実際のスタッフ名簿が存在しない）は対象外。
export async function listAssignableAgencyStaff(clientCompanyId: string) {
  const relationships = await prisma.companyRelationship.findMany({
    where: { clientCompanyId, agencyCompanyId: { not: null }, status: "ACTIVE" },
    include: {
      agencyCompany: true,
      staffPlacements: { where: { active: true }, include: { staff: true } },
    },
  });
  return relationships.flatMap((rel) =>
    rel.staffPlacements.map((p) => ({
      staffUserId: p.staffUserId,
      staffName: p.staff.name,
      companyRelationshipId: rel.id,
      agencyName: rel.agencyCompany?.name ?? "",
    })),
  );
}

// TeeRAを使っていない（実体のない）派遣会社にタグ付けされている自社
// スタッフの、指定月における承認済みシフト一覧。実績PDF出力用 — シフト
// 自体はこれまで通り自社(INHOUSE)のままなので、既存のCLIENT-source向け
// 集計とは別に、このタグ(CompanyMembership.viaAgencyRelationshipId)
// だけを頼りに集計する。
export async function listApprovedShiftsForTaggedAgencyStaff(params: {
  companyId: string;
  viaAgencyRelationshipId: string;
  year: number;
  month: number;
}) {
  const taggedMemberships = await prisma.companyMembership.findMany({
    where: { companyId: params.companyId, viaAgencyRelationshipId: params.viaAgencyRelationshipId },
    select: { userId: true },
  });
  const staffUserIds = taggedMemberships.map((m) => m.userId);
  if (staffUserIds.length === 0) return [];

  const start = new Date(Date.UTC(params.year, params.month - 1, 1));
  const end = new Date(Date.UTC(params.year, params.month, 1));
  return prisma.shift.findMany({
    where: {
      companyId: params.companyId,
      staffUserId: { in: staffUserIds },
      date: { gte: start, lt: end },
      workReport: { approvalStatus: "APPROVED" },
    },
    include: { staff: true },
    orderBy: { date: "asc" },
  });
}

// "+ 取引先名簿を追加" -> 依頼主名簿: activates companyModules.agency and
// creates a proxy client relationship in one step (chat29's one-click flow)。
// teamIdを指定すると、作成と同時にそのチームと紐付ける（あとから
// 「チームとの紐付けを編集」で手動設定する手間を省くための任意項目）。
export async function activateAgencyModuleWithProxyClient(params: {
  companyId: string;
  proxyName: string;
  teamId?: string;
  reportApprovalTiming?: "EACH" | "MONTHLY";
}) {
  return prisma.$transaction(async (tx) => {
    await tx.company.update({
      where: { id: params.companyId },
      data: { agencyEnabled: true },
    });
    const relationship = await tx.companyRelationship.create({
      data: {
        ownerCompanyId: params.companyId,
        agencyCompanyId: params.companyId,
        clientCompanyId: null,
        proxyName: params.proxyName,
        reportApprovalTiming: params.reportApprovalTiming ?? "EACH",
      },
    });
    if (params.teamId) {
      await tx.teamClientRelationship.create({
        data: { teamId: params.teamId, companyRelationshipId: relationship.id },
      });
    }
    return relationship;
  });
}

// "+ 取引先名簿を追加" -> 派遣会社名簿: activates companyModules.dispatch and
// creates a proxy agency relationship in one step.
export async function activateDispatchModuleWithProxyAgency(params: {
  companyId: string;
  proxyName: string;
  teamId?: string;
}) {
  return prisma.$transaction(async (tx) => {
    await tx.company.update({
      where: { id: params.companyId },
      data: { dispatchEnabled: true },
    });
    const relationship = await tx.companyRelationship.create({
      data: {
        ownerCompanyId: params.companyId,
        clientCompanyId: params.companyId,
        agencyCompanyId: null,
        proxyName: params.proxyName,
      },
    });
    if (params.teamId) {
      await tx.teamClientRelationship.create({
        data: { teamId: params.teamId, companyRelationshipId: relationship.id },
      });
    }
    return relationship;
  });
}

export async function addRealClient(params: { companyId: string; proxyName: string; teamId?: string; reportApprovalTiming?: "EACH" | "MONTHLY" }) {
  return prisma.$transaction(async (tx) => {
    const relationship = await tx.companyRelationship.create({
      data: {
        ownerCompanyId: params.companyId,
        agencyCompanyId: params.companyId,
        clientCompanyId: null,
        proxyName: params.proxyName,
        reportApprovalTiming: params.reportApprovalTiming ?? "EACH",
      },
    });
    if (params.teamId) {
      await tx.teamClientRelationship.create({
        data: { teamId: params.teamId, companyRelationshipId: relationship.id },
      });
    }
    return relationship;
  });
}

export async function addRealAgency(params: { companyId: string; proxyName: string; teamId?: string }) {
  return prisma.$transaction(async (tx) => {
    const relationship = await tx.companyRelationship.create({
      data: {
        ownerCompanyId: params.companyId,
        clientCompanyId: params.companyId,
        agencyCompanyId: null,
        proxyName: params.proxyName,
      },
    });
    if (params.teamId) {
      await tx.teamClientRelationship.create({
        data: { teamId: params.teamId, companyRelationshipId: relationship.id },
      });
    }
    return relationship;
  });
}

// 招待する: invite the proxy counterpart to link their own real company
// account to this relationship (CLIENT_UPGRADE / AGENCY_UPGRADE).
// companyRelationshipIdを省略した場合は「本アカウントを招待」で新規に関係を
// 作る場合 — まだ関係(CompanyRelationship)自体は存在せず、招待が実際に
// 相手に受諾された時点(redeemCompanyRelationshipInvite)で初めて作成される。
// 招待を発行しただけでは名簿には何も現れない。
export async function inviteRelationshipUpgrade(params: {
  companyRelationshipId?: string;
  companyId: string; // owner company issuing the invite
  createdByUserId: string;
  kind: "CLIENT_UPGRADE" | "AGENCY_UPGRADE";
}) {
  const token = randomBytes(24).toString("base64url");
  // スタッフ/本部メンバー招待と統一（旧30日）。14日以内にリンクされなければ
  // 再発行してもらう運用。
  const expiresAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);

  return prisma.$transaction(async (tx) => {
    // 特定の関係（既存の仮アカウント）向けに発行し直す場合、古い（まだ
    // 使われていない）招待は無効化する — 後から古いリンクを誰かが誤って
    // 使ってしまい、既にリンク済みの相手が別の会社に上書きされる事故を
    // 防ぐため。「本アカウントを招待」で関係がまだ無い新規招待は、複数の
    // 別々の相手に同時進行で送ることがあり得るので対象外（相手が実際に
    // リンクする段階でredeemCompanyRelationshipInvite側の重複チェックが
    // 効く）。
    if (params.companyRelationshipId) {
      await tx.inviteToken.deleteMany({
        where: { companyRelationshipId: params.companyRelationshipId, usedAt: null },
      });
    }

    return tx.inviteToken.create({
      data: {
        token,
        kind: params.kind,
        companyId: params.companyId,
        companyRelationshipId: params.companyRelationshipId,
        createdByUserId: params.createdByUserId,
        expiresAt,
      },
    });
  });
}

export async function setRelationshipStatus(params: {
  companyRelationshipId: string;
  status: "ACTIVE" | "INACTIVE";
}) {
  return prisma.companyRelationship.update({
    where: { id: params.companyRelationshipId },
    data: { status: params.status },
  });
}

// 取引先/派遣会社情報の削除 — 間違えて仮アカウントを二重作成してしまった
// 場合の取り消し用（deleteStaffと同じ考え方）。本アカウントと連携済み
// （相手企業が紐づいている）関係、および稼働実績（シフト・請求書・配属）が
// 一件でもある関係は対象外。単価テーブルや契約書テンプレート、チームとの
// 紐付けは単なる設定情報なのでブロックせずcascadeで一緒に消える
// （schema.prisma参照）。
// 相手がまだ仮アカウントの誤作成取り消しだけでなく、招待の向きを間違えて
// 相手が本アカウントとして連携してしまった直後の取り消しにも使う —
// 稼働実績（シフト・請求書・配属）が一件も無ければ、相手が仮アカウントか
// 本アカウントかを問わず削除できる。実績が一件でもあれば、方向の間違いに
// 気づいた場合でも安全のため削除は拒否する（has_activity）。
// この依頼主のオーダーが募集中の時も拒否する（has_open_orders）。消すと依頼主なしの
// オーダーになり、配属していないスタッフにも出てしまうため。
export async function deleteCompanyRelationship(params: { companyId: string; companyRelationshipId: string }) {
  await prisma.companyRelationship.findFirstOrThrow({
    where: { id: params.companyRelationshipId, ownerCompanyId: params.companyId },
  });

  const [shiftCount, invoiceCount, placementCount] = await Promise.all([
    prisma.shift.count({ where: { companyRelationshipId: params.companyRelationshipId } }),
    prisma.invoice.count({ where: { companyRelationshipId: params.companyRelationshipId } }),
    prisma.staffPlacement.count({ where: { companyRelationshipId: params.companyRelationshipId } }),
  ]);
  if (shiftCount > 0 || invoiceCount > 0 || placementCount > 0) throw new Error("has_activity");

  const openOrders = await prisma.publicRecruitment.count({
    where: { companyRelationshipId: params.companyRelationshipId, status: "PUBLISHED", date: { gte: new Date(`${todayJst()}T00:00:00.000Z`) } },
  });
  if (openOrders > 0) throw new Error("has_open_orders");

  await prisma.companyRelationship.delete({ where: { id: params.companyRelationshipId } });
}

// 仮アカウントの名称変更 — 入力ミス・社名変更に対応するため。本アカウント
// として連携済み（相手に実Companyが紐づいた）後は、名称はその
// Company.nameを編集すべきものに変わるためここでは変更できない
// （name解決はgetClientMonthDetailのcounterpartCompany?.name ??
// relationship.proxyNameと同じ考え方）。
export async function updateProxyName(params: { companyId: string; companyRelationshipId: string; proxyName: string }) {
  const relationship = await prisma.companyRelationship.findFirstOrThrow({
    where: { id: params.companyRelationshipId, ownerCompanyId: params.companyId },
  });
  const isStillProxy =
    relationship.agencyCompanyId === params.companyId
      ? relationship.clientCompanyId === null
      : relationship.agencyCompanyId === null;
  if (!isStillProxy) throw new Error("not_a_proxy");

  return prisma.companyRelationship.update({
    where: { id: params.companyRelationshipId },
    data: { proxyName: params.proxyName.trim() },
  });
}

// 関係の当事者（オーナー or 本アカウント連携済みの相手）かどうかを確認する
// — 双方向可視化に伴い、オーナー限定にすべきでない操作（配属解除など）は
// こちらを使う。オーナー限定の操作（単価設定・チーム紐付け・関係の削除）は
// 引き続きownerCompanyIdでのチェックを使うこと。
export async function assertRelationshipParty(companyRelationshipId: string, companyId: string) {
  const relationship = await prisma.companyRelationship.findFirst({
    where: {
      id: companyRelationshipId,
      OR: [{ agencyCompanyId: companyId }, { clientCompanyId: companyId }],
    },
  });
  if (!relationship) throw new Error("forbidden");
  return relationship;
}

// 配属解除（出禁）— 行は消さずactive=false・endedAtを記録するだけ。オーダー
// への再エントリー不可はisStaffEligibleForRecruitment等の読み取り側が
// active=trueだけを見ることで自然に成立する。再配属（シフト作成/オーダー
// アサインでの自動配属）は同じ行をactive=trueに戻すので、説得して出禁を
// 解除する運用も特別な操作なしでそのまま成立する。
export async function unplaceStaff(params: { companyRelationshipId: string; staffUserId: string }) {
  await prisma.staffPlacement.updateMany({
    where: { companyRelationshipId: params.companyRelationshipId, staffUserId: params.staffUserId, active: true },
    data: { active: false, endedAt: new Date() },
  });
}

const WAGE_TYPE_LABEL: Record<string, string> = { HOURLY: "時給", DAILY: "日給", MONTHLY: "月給" };

// 依頼主詳細パネルの稼働履歴タブ: 対象月のこの取引先向けシフト×業務報告を日付ごとにまとめる。
// companyIdは「自社」であればよく、関係を作った側(ownerCompanyId)である
// 必要はない — 本アカウント連携済みの相手側からも同じ関係が見える
// （listClients/listAgenciesの双方向可視化と対になる仕様）。
function jstClock(date: Date) {
  return new Intl.DateTimeFormat("ja-JP", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Tokyo" }).format(date);
}

export async function getClientMonthDetail(params: {
  companyId: string;
  companyRelationshipId: string;
  year: number;
  month: number;
}) {
  const relationship = await prisma.companyRelationship.findFirstOrThrow({
    where: {
      id: params.companyRelationshipId,
      OR: [{ agencyCompanyId: params.companyId }, { clientCompanyId: params.companyId }],
    },
    include: { clientCompany: true, agencyCompany: true },
  });
  // 依頼主一覧（自社がagencyCompanyId側）なら相手はclientCompany、派遣会社
  // 一覧（自社がclientCompanyId側）なら相手はagencyCompany — PDF絞り込み
  // ラベルの向き判定と同じ考え方。
  const isClientDirection = relationship.agencyCompanyId === params.companyId;
  const counterpartCompany = isClientDirection ? relationship.clientCompany : relationship.agencyCompany;
  // シフト・単価は常に派遣元（agencyCompanyId）が作成する — 依頼主側の
  // 本アカウントから見ている場合はparams.companyIdと一致しないので、
  // 関係自体が持つagencyCompanyIdで絞る（自社/相手を問わず正しく引ける）。
  const shiftOwnerCompanyId = relationship.agencyCompanyId;

  const start = new Date(Date.UTC(params.year, params.month - 1, 1));
  const end = new Date(Date.UTC(params.year, params.month, 1));

  const clientCancelRule = shiftOwnerCompanyId
    ? await prisma.clientCancelRule.findUnique({
        where: {
          companyId_companyRelationshipId: {
            companyId: shiftOwnerCompanyId,
            companyRelationshipId: params.companyRelationshipId,
          },
        },
      })
    : null;

  // shiftOwnerCompanyId未リンク（相手がまだ仮アカウントのまま）だと
  // シフト・単価はまだ一件も存在し得ないので、クエリせず空のまま返す。
  const [shifts, placementRates, placements] = await Promise.all([
    shiftOwnerCompanyId
      ? prisma.shift.findMany({
          where: {
            companyId: shiftOwnerCompanyId,
            companyRelationshipId: params.companyRelationshipId,
            date: { gte: start, lt: end },
            status: { notIn: ["SUPERSEDED", "CANCELLED"] },
          },
          include: { workReport: true, staff: true },
          orderBy: { date: "asc" },
        })
      : [],
    shiftOwnerCompanyId
      ? prisma.companyPlacementRate.findMany({
          where: { companyId: shiftOwnerCompanyId, companyRelationshipId: params.companyRelationshipId },
          include: { versions: { orderBy: { effectiveFrom: "desc" } } },
          orderBy: { createdAt: "asc" },
        })
      : [],
    prisma.staffPlacement.findMany({
      where: { companyRelationshipId: params.companyRelationshipId },
      include: { staff: true },
      orderBy: { createdAt: "desc" },
    }),
  ]);

  // 依頼主として、TeeRAを使っていない（実体のない）派遣会社にタグ付けした
  // 自社スタッフの一覧（実績PDFの対象になる）。
  const taggedStaff = !isClientDirection && !relationship.agencyCompanyId
    ? await prisma.companyMembership.findMany({
        where: { companyId: params.companyId, viaAgencyRelationshipId: params.companyRelationshipId },
        include: { user: true },
      })
    : [];

  const unapprovedCount = shifts.filter((s) => s.workReport && s.workReport.approvalStatus !== "APPROVED").length;
  // 「未承認数」からまとめて承認する対象（提出済みで承認待ちのもの）
  const pendingReports = shifts
    .filter((s) => s.workReport && s.workReport.submittedAt && s.workReport.approvalStatus === "PENDING")
    .map((s) => ({
      workReportId: s.workReport!.id,
      date: s.date.toISOString().slice(0, 10),
      staffName: s.staff.name,
      taskName: s.workReport!.taskName ?? s.taskName,
      computedMinutes: s.workReport!.computedMinutes,
      outcome: s.workReport!.outcome,
      clockIn: s.workReport!.clockIn ? jstClock(s.workReport!.clockIn) : null,
      clockOut: s.workReport!.clockOut ? jstClock(s.workReport!.clockOut) : null,
      comment: s.workReport!.comment,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
  // 稼働時間は日給・時給を問わず実際の実働分（WorkReport.computedMinutes）の
  // 単純合計 — 請求金額のプレビューではなく「今月どれだけ稼働があったか」
  // という活動量の目安。日給契約の請求は日数固定で計算されるため
  // （invoicing.ts参照）、ここでの時間とは別物として扱ってよい。
  const totalWorkedMinutes = shifts.reduce(
    (sum, s) => sum + (s.workReport && s.workReport.outcome === "WORKED" ? s.workReport.computedMinutes : 0),
    0,
  );
  const workedHours = Math.round((totalWorkedMinutes / 60) * 10) / 10;
  const today = new Date();
  const relationshipNotes = await listRelationshipNotes(params.companyRelationshipId, params.companyId);
  const teamLinks = await prisma.teamClientRelationship.findMany({
    where: { companyRelationshipId: params.companyRelationshipId, team: { companyId: params.companyId } },
    include: { team: true },
  });

  // 依頼主詳細の「作成する」ボタン用 — その月の請求書が既に作成されて
  // いれば（下書きでも）合計金額を表示する。請求書は常に派遣元
  // （agencyCompanyId）が発行するので、そちら基準で探す。
  const targetPeriodLabel = `${params.year}-${String(params.month).padStart(2, "0")}`;
  const invoice = shiftOwnerCompanyId
    ? await prisma.invoice.findFirst({
        where: {
          issuingCompanyId: shiftOwnerCompanyId,
          companyRelationshipId: params.companyRelationshipId,
          periodLabel: targetPeriodLabel,
        },
        include: { lines: true },
      })
    : null;
  const invoiceTotal = invoice
    ? computeInvoiceTotals({ lines: invoice.lines, registered: Boolean(invoice.invoiceRegistrationNumberSnapshot) }).total
    : null;

  return {
    relationshipId: relationship.id,
    name: counterpartCompany?.name ?? relationship.proxyName ?? "",
    isProxy: !counterpartCompany,
    reportApprovalTiming: relationship.reportApprovalTiming,
    invoiceClosingDay: relationship.invoiceClosingDay,
    // 請求書の時給の時間の丸め（null＝会社の給与と同じ）
    billingRounding:
      relationship.billingRoundingMinutes != null
        ? { minutes: relationship.billingRoundingMinutes, mode: relationship.billingRoundingMode ?? "DOWN" }
        : null,
    // 削除ボタンの表示判定用 — 関係を作った側（招待の向きを選んだ側）だけが
    // 削除できる。相手が本アカウント連携済みでも、稼働実績が無ければ
    // 削除できる（deleteCompanyRelationship参照。招待の向きを間違えた場合の
    // 取り消し導線）。
    isOwner: relationship.ownerCompanyId === params.companyId,
    // 連携の終了/再開ボタンの表示判定用 — こちらが仮アカウントのまま
    // （相手がまだ本アカウント連携していない）関係は「終了」の概念に
    // 意味が無いので出さない（削除だけで足りる）。
    canDeactivate: Boolean(relationship.clientCompanyId && relationship.agencyCompanyId),
    status: relationship.status,
    workLocation: relationship.workLocation,
    emergencyContact: relationship.emergencyContact,
    clientAddress: relationship.clientAddress,
    clientPhoneNumber: relationship.clientPhoneNumber,
    teams: teamLinks.map((l) => ({ teamId: l.teamId, teamName: l.team.name })),
    placements: placements.map((p) => ({
      staffUserId: p.staffUserId,
      staffName: p.staff.name,
      active: p.active,
      startedAt: p.createdAt.toISOString().slice(0, 10),
      endedAt: p.endedAt ? p.endedAt.toISOString().slice(0, 10) : null,
    })),
    taggedStaff: taggedStaff.map((m) => ({ membershipId: m.id, userId: m.userId, name: m.user.name })),
    relationshipNotes: relationshipNotes.map((n) => ({
      id: n.id,
      title: n.title,
      content: n.content,
      authorName: n.author.name,
      visibleToStaff: n.visibleToStaff,
      createdAt: n.createdAt.toISOString().slice(0, 10),
      attachments: n.attachments.map(noteAttachmentView),
    })),
    workedHours,
    unapprovedCount,
    pendingReports,
    invoiceTotal,
    // 依頼主共通のキャンセル規定（未設定ならnull＝キャンセル自由として扱う）
    clientCancelRule: clientCancelRule ? serializeCancelRule(clientCancelRule) : null,
    placementRates: placementRates.map((r) => {
      const current = resolveRateVersion(r.versions, today);
      return {
        id: r.id,
        taskName: r.taskName,
        currentLabel: current
          ? current.amount === 0
            ? "請求なし"
            : `${WAGE_TYPE_LABEL[current.wageType]}${current.amount}円${current.holidayAmount != null ? `／土日祝${current.holidayAmount}円` : ""}`
          : "単価未設定",
        unpriced: !current,
        // 今の単価が「請求なし」（研修など）。時間の丸め・残業は関係ないので出さない
        noCharge: current?.amount === 0,
        currentWageType: current?.wageType ?? null,
        currentAmount: current?.amount ?? null,
        currentHolidayAmount: current?.holidayAmount ?? null,
        // 時給の時間の丸め（null＝依頼主の設定と同じ）
        rounding: r.roundingMinutes != null ? { minutes: r.roundingMinutes, mode: r.roundingMode ?? "DOWN" } : null,
        // 残業（null＝残業なし）
        overtime: overtimeRuleFrom(r),
        // 業務内容のキャンセル規定（falseなら以前の依頼主共通の規定に従う）
        cancelRule: r.cancelRuleOverride ? serializeCancelRule(r) : null,
        // 最初に登録した単価も含めて全部出す
        versions: r.versions.map((v) => ({
          id: v.id,
          label:
            v.wageType && v.amount != null
              ? v.amount === 0
                ? "請求なし"
                : `${WAGE_TYPE_LABEL[v.wageType]}${v.amount}円${v.holidayAmount != null ? `／土日祝${v.holidayAmount}円` : ""}`
              : "単価未設定（終了）",
          effectiveFrom: v.effectiveFrom.toISOString().slice(0, 10),
        })),
      };
    }),
    days: shifts.map((s) => ({
      shiftId: s.id,
      date: s.date.toISOString().slice(0, 10),
      staffName: s.staff.name,
      startTime: s.startTime,
      endTime: s.endTime,
      isAllDay: s.isAllDay,
      isUndecided: s.isUndecided,
      // 提出済みの報告だけを反映（打刻しただけなら未提出）。出勤報告は実績時間、
      // 欠勤・キャンセルはその旨を時間欄に出す。
      ...(() => {
        const report = reportDisplay(s.workReport);
        return {
          approvalStatus: report.approvalStatus,
          outcome: report.outcome,
          reportedTimeLabel: report.reportedTimeLabel,
          taskName: report.reportedTaskName ?? s.taskName ?? s.workReport?.taskName ?? null,
        };
      })(),
    })),
  };
}

// 社内メモ: StaffNoteと同じく、誰がいつ書いたか分かるよう追記式の一覧で
// 持つ。更新はなく、削除のみ（誤記は削除して書き直す）。companyIdで書いた
// 側の会社（常に派遣元=agencyCompanyId）に絞り込む — 相手企業には一切
// 見えない（双方向可視化とは別軸）。visibleToStaff=trueの投稿だけ、配属
// されているスタッフ本人にも見える（listStaffVisibleRelationshipNotes参照）。
export async function listRelationshipNotes(companyRelationshipId: string, companyId: string) {
  return prisma.relationshipNote.findMany({
    where: { companyRelationshipId, companyId },
    include: { author: true, attachments: { orderBy: { createdAt: "asc" } } },
    orderBy: { createdAt: "desc" },
  });
}

export async function addRelationshipNote(params: {
  companyRelationshipId: string;
  companyId: string;
  authorUserId: string;
  content: string;
  visibleToStaff: boolean;
  title?: string | null;
  attachments?: NoteAttachmentInput[];
}) {
  const content = params.content.trim();
  if (!content && !params.attachments?.length) throw new Error("empty_content");
  const attachments = await claimNoteAttachments(params.attachments, { userId: params.authorUserId, companyId: params.companyId });
  return prisma.relationshipNote.create({
    data: {
      companyRelationshipId: params.companyRelationshipId,
      companyId: params.companyId,
      authorUserId: params.authorUserId,
      title: normalizeNoteTitle(params.title),
      content,
      visibleToStaff: params.visibleToStaff,
      attachments: { create: attachments },
    },
  });
}

// メモのタイトルだけを付け直す（本文は変えない）。自社のメモに限る
export async function setRelationshipNoteTitle(id: string, companyId: string, title: string | null) {
  const note = await prisma.relationshipNote.findFirstOrThrow({ where: { id, companyId } });
  return prisma.relationshipNote.update({ where: { id: note.id }, data: { title: normalizeNoteTitle(title) } });
}

export async function deleteRelationshipNote(id: string, companyId: string) {
  const note = await prisma.relationshipNote.findFirstOrThrow({ where: { id, companyId }, include: { attachments: true } });
  const deleted = await prisma.relationshipNote.delete({ where: { id: note.id } });
  await deleteNoteAttachmentFiles(note.attachments.map((a) => a.url));
  return deleted;
}

// スタッフ本人向け: 共有ONの投稿だけを内容と日付のみで返す（投稿者名は
// 出さない — 社内の誰が書いたかはスタッフの関知するところではないため）。
// companyIdはagencyCompanyId固定（社内メモは常に派遣元の会社に紐づく）。
export async function listStaffVisibleRelationshipNotes(companyRelationshipId: string, agencyCompanyId: string) {
  const notes = await prisma.relationshipNote.findMany({
    where: { companyRelationshipId, companyId: agencyCompanyId, visibleToStaff: true },
    include: { attachments: { orderBy: { createdAt: "asc" } } },
    orderBy: { createdAt: "desc" },
  });
  return notes.map((n) => ({
    id: n.id,
    content: n.content,
    createdAt: n.createdAt.toISOString().slice(0, 10),
    attachments: n.attachments.map(noteAttachmentView),
  }));
}

// スタッフ本人が投稿する: 他のスタッフとの共有が前提のため常にvisibleToStaff
// =true固定（会社への個別連絡は対象外 — チェック欄自体を出さない）。
// 投稿できるのは、その勤務先(companyRelationshipId)に有効な配属
// (StaffPlacement.active=true)を持つ本人だけ。
export async function addStaffRelationshipNote(params: {
  companyRelationshipId: string;
  staffUserId: string;
  content: string;
  attachments?: NoteAttachmentInput[];
}) {
  const content = params.content.trim();
  if (!content && !params.attachments?.length) throw new Error("empty_content");
  const relationship = await prisma.companyRelationship.findFirstOrThrow({
    where: { id: params.companyRelationshipId, agencyCompanyId: { not: null } },
  });
  const placement = await prisma.staffPlacement.findFirst({
    where: { companyRelationshipId: params.companyRelationshipId, staffUserId: params.staffUserId, active: true },
  });
  if (!placement) throw new Error("forbidden");
  const attachments = await claimNoteAttachments(params.attachments, {
    userId: params.staffUserId,
    companyId: relationship.agencyCompanyId!,
  });
  return prisma.relationshipNote.create({
    data: {
      companyRelationshipId: params.companyRelationshipId,
      companyId: relationship.agencyCompanyId!,
      authorUserId: params.staffUserId,
      content,
      visibleToStaff: true,
      attachments: { create: attachments },
    },
  });
}

// 配属先情報の固定フォーム（勤務地・緊急連絡先）の更新 — 会社側（派遣元）
// のみ編集可能、スタッフは閲覧のみ。旧updateRelationshipSharedNoteと同じ
// 権限（呼び出し側でassertRelationshipAgencySideを使う）。
export async function updateRelationshipWorkplaceInfo(params: {
  companyRelationshipId: string;
  workLocation: string;
  emergencyContact: string;
}) {
  return prisma.companyRelationship.update({
    where: { id: params.companyRelationshipId },
    data: {
      workLocation: params.workLocation.trim() || null,
      emergencyContact: params.emergencyContact.trim() || null,
    },
  });
}

// 社内メモ欄の先頭に出す「現在の」住所・電話番号（スタッフ側の
// updateStaffAddressPhoneと同じ考え方）。上書きすると変更前の値を普通の
// メモとして履歴に積んでから更新する。
export async function updateClientAddressPhone(params: {
  companyRelationshipId: string;
  companyId: string;
  authorUserId: string;
  address: string;
  phoneNumber: string;
}) {
  const address = params.address.trim();
  const phoneNumber = params.phoneNumber.trim();
  const relationship = await prisma.companyRelationship.findUniqueOrThrow({
    where: { id: params.companyRelationshipId },
  });

  const changed =
    (relationship.clientAddress ?? "") !== address || (relationship.clientPhoneNumber ?? "") !== phoneNumber;
  if (changed && (relationship.clientAddress || relationship.clientPhoneNumber)) {
    await prisma.relationshipNote.create({
      data: {
        companyRelationshipId: params.companyRelationshipId,
        companyId: params.companyId,
        authorUserId: params.authorUserId,
        content: `（変更前の住所・電話番号）住所：${relationship.clientAddress || "未設定"}／電話番号：${relationship.clientPhoneNumber || "未設定"}`,
        visibleToStaff: false,
      },
    });
  }

  if (changed) {
    await prisma.companyRelationship.update({
      where: { id: params.companyRelationshipId },
      data: { clientAddress: address || null, clientPhoneNumber: phoneNumber || null },
    });
  }
}

// この依頼主への請求書の締め日（1〜28日。nullは末日締め）。請求書を出す側（派遣会社）が決める。
export async function updateInvoiceClosingDay(params: { companyId: string; companyRelationshipId: string; closingDay: number | null }) {
  const relationship = await prisma.companyRelationship.findUniqueOrThrow({ where: { id: params.companyRelationshipId } });
  if (relationship.agencyCompanyId !== params.companyId) throw new Error("forbidden");
  return prisma.companyRelationship.update({
    where: { id: relationship.id },
    data: { invoiceClosingDay: normalizeClosingDay(params.closingDay) },
  });
}

// この依頼主への請求書の時給の時間の丸め（null＝会社の給与と同じ）
export async function updateBillingRounding(params: {
  companyId: string;
  companyRelationshipId: string;
  rounding: { minutes: number; mode: string } | null;
}) {
  const relationship = await prisma.companyRelationship.findUniqueOrThrow({ where: { id: params.companyRelationshipId } });
  if (relationship.agencyCompanyId !== params.companyId) throw new Error("forbidden");
  const r = params.rounding ? normalizeRounding(params.rounding.minutes, params.rounding.mode) : null;
  return prisma.companyRelationship.update({
    where: { id: relationship.id },
    data: { billingRoundingMinutes: r ? r.minutes : null, billingRoundingMode: r ? r.mode : null },
  });
}

// 業務報告の承認のタイミング（仮の依頼主の分を、その都度承認するか、月末にまとめて承認するか）。
// 派遣会社側（関係を作った側）が、依頼主との契約のときに決めて設定する。
export async function updateReportApprovalTiming(params: {
  companyId: string;
  companyRelationshipId: string;
  timing: "EACH" | "MONTHLY";
}) {
  const relationship = await prisma.companyRelationship.findUniqueOrThrow({ where: { id: params.companyRelationshipId } });
  if (relationship.agencyCompanyId !== params.companyId) throw new Error("forbidden");
  return prisma.companyRelationship.update({
    where: { id: relationship.id },
    data: { reportApprovalTiming: params.timing },
  });
}
