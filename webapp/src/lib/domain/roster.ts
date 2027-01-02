import { paidLeaveSuggestion } from "@/lib/domain/paidLeaveStatutory";
import "server-only";
import { overtimeRuleFrom } from "@/lib/overtime";
import { deleteNoteAttachmentFiles, claimNoteAttachments } from "@/lib/domain/noteAttachments";
import { normalizeNoteTitle, noteAttachmentView, type NoteAttachmentInput } from "@/lib/noteAttachments";
import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { reportDisplay, isReportSubmitted } from "@/lib/workReportDisplay";
import { createInvite } from "@/lib/domain/invites";
import { todayJst, todayJstParts } from "@/lib/date";
import { resolveRateVersion, resolveContractWageVersion, excludeBaselineVersion, isRateEndedAt, firstPricedEffectiveFrom } from "@/lib/domain/contracts";
import { suggestClientTaskName } from "@/lib/domain/taskNameMerge";
import { getTotals } from "@/lib/domain/payroll";
import { getPaidLeaveInfo } from "@/lib/domain/paidLeave";
import { lastUsableDay, lotExpiry } from "@/lib/paidLeaveLots";
import type { TeamRole } from "@/generated/prisma/enums";

// role=STAFFの人に加え、兼務でcanWorkShifts=trueの管理者/編集者も含む —
// シフト割当の選択肢に出す・稼働実績を記録する対象という意味では両者は
// 同じ扱いになる。restrictToTeamIdsを渡すと、いずれかのチームに所属する
// スタッフだけに絞る（チームマネージャー/リーダーが自チーム外の無関係な
// スタッフまで見えてしまわないようにするため）。
export async function listStaff(companyId: string, restrictToTeamIds?: string[]) {
  let restrictToUserIds: string[] | undefined;
  if (restrictToTeamIds) {
    const teamMembers = await prisma.teamMembership.findMany({
      where: { teamId: { in: restrictToTeamIds } },
      select: { userId: true },
    });
    restrictToUserIds = teamMembers.map((tm) => tm.userId);
  }

  const memberships = await prisma.companyMembership.findMany({
    where: {
      companyId,
      OR: [{ role: "STAFF" }, { canWorkShifts: true }],
      ...(restrictToUserIds ? { userId: { in: restrictToUserIds } } : {}),
    },
    include: { user: true, viaAgencyRelationship: true },
    orderBy: { createdAt: "asc" },
  });

  const userIds = memberships.map((m) => m.userId);
  const teamMemberships = await prisma.teamMembership.findMany({
    where: { userId: { in: userIds }, team: { companyId } },
    include: { team: true },
  });

  return memberships.map((m) => ({
    membershipId: m.id,
    userId: m.userId,
    name: m.user.name,
    email: m.user.email,
    isProxy: m.user.isProxy,
    createdAt: m.createdAt,
    viaAgencyRelationshipName: m.viaAgencyRelationship?.proxyName ?? null,
    teams: teamMemberships
      .filter((tm) => tm.userId === m.userId)
      .map((tm) => ({ teamId: tm.teamId, teamName: tm.team.name, role: tm.role })),
  }));
}

function isNonWorkedReport(report: Parameters<typeof isReportSubmitted>[0]) {
  return isReportSubmitted(report) && report.outcome !== "WORKED";
}

function formatJstTime(date: Date) {
  return new Intl.DateTimeFormat("ja-JP", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Tokyo",
  }).format(date);
}

const WAGE_TYPE_LABEL: Record<string, string> = { HOURLY: "時給", DAILY: "日給", MONTHLY: "月給" };
const EMPLOYMENT_TYPE_LABEL: Record<string, string> = {
  PART_TIME: "アルバイト",
  FIXED_TERM_EMPLOYEE: "契約社員",
  FULL_TIME: "正社員",
  CONTRACTOR: "業務委託",
  DISPATCH_STAFF: "派遣社員",
};

// 契約の見出し表示は、管理用のテンプレート名（雛形A等）ではなく「雇用形態・
// 業務内容」から機械的に生成する — どのテンプレートから生成したかに関わらず
// 内容が一目でわかるようにするため（テンプレート名自体は雛形選択・管理画面
// でのみ引き続き使う）。
function contractDisplayTitle(employmentType: string, jobDescription: string) {
  const label = EMPLOYMENT_TYPE_LABEL[employmentType] ?? employmentType;
  return jobDescription ? `${label}・${jobDescription}` : label;
}

// Roster table summary: 今月稼働 (hours worked this month from approved WORKED
// reports), 契約内容 (from the staff's active contract), 契約書 status pill.
export async function listStaffWithSummary(companyId: string, restrictToTeamIds?: string[]) {
  const staff = await listStaff(companyId, restrictToTeamIds);
  const userIds = staff.map((s) => s.userId);
  if (userIds.length === 0) return staff.map((s) => ({ ...s, monthlyHours: 0, contractLabel: "—", contractStatus: "未送付" as const }));

  const today = todayJstParts();
  const start = new Date(Date.UTC(today.year, today.month - 1, 1));
  const end = new Date(Date.UTC(today.year, today.month, 1));

  const [reports, contracts] = await Promise.all([
    prisma.workReport.findMany({
      where: {
        staffUserId: { in: userIds },
        outcome: "WORKED",
        approvalStatus: "APPROVED",
        // 掛け持ちの人の、他社の稼働・契約は出さない
        shift: { companyId, date: { gte: start, lt: end } },
      },
    }),
    prisma.staffContract.findMany({
      where: { staffUserId: { in: userIds }, template: { companyId }, status: { in: ["ACTIVE", "PENDING_CONSENT"] } },
      include: { template: true },
      orderBy: { createdAt: "desc" },
    }),
  ]);

  return staff.map((s) => {
    const hours = reports
      .filter((r) => r.staffUserId === s.userId)
      .reduce((sum, r) => sum + r.computedMinutes / 60, 0);

    const contract = contracts.find((c) => c.staffUserId === s.userId);
    // template.titleは「雇用形態・業務内容」（例：業務委託・キャディ業務）が
    // 自動で入る内部向けタイトル。単価ではなく契約の中身が分かる方が名簿では
    // 有用なため、こちらをそのまま契約内容として表示する。
    const contractLabel = contract ? contract.template.title : "—";
    const contractStatus = contract
      ? contract.status === "ACTIVE"
        ? ("確認済み" as const)
        : ("確認待ち" as const)
      : ("未送付" as const);

    return { ...s, monthlyHours: Math.round(hours * 10) / 10, contractLabel, contractStatus };
  });
}

export async function inviteStaff(params: {
  companyId: string;
  createdByUserId: string;
  teamId?: string;
  contractTemplateId?: string;
  contractStartDate?: Date;
  // TeeRAを使っていない（実体のない）派遣会社の詳細パネルから招待した
  // 場合のみセットされる。redeemInvite側でCompanyMembership作成時に
  // そのままviaAgencyRelationshipIdとして引き継がれる。
  viaAgencyRelationshipId?: string;
}) {
  return createInvite({
    kind: "STAFF",
    companyId: params.companyId,
    createdByUserId: params.createdByUserId,
    teamId: params.teamId,
    contractTemplateId: params.contractTemplateId,
    contractStartDate: params.contractStartDate,
    companyRelationshipId: params.viaAgencyRelationshipId,
    targetRole: "STAFF",
  });
}

// チームマネージャー/リーダーとして新規に招待する（設定＞チーム管理の
// 「＋招待」専用）。通常のinviteStaffと違い、参加した時点でチームの
// 役職を持つ状態になる。
export async function inviteTeamManager(params: {
  companyId: string;
  createdByUserId: string;
  teamId: string;
  teamRole: TeamRole;
}) {
  return createInvite({
    kind: "STAFF",
    companyId: params.companyId,
    createdByUserId: params.createdByUserId,
    teamId: params.teamId,
    targetRole: "STAFF",
    targetTeamRole: params.teamRole,
  });
}

// 仮アカウントを作成: a name-only placeholder staff member with no real
// login yet. Tagged isProxy so it can later be linked to a real account via
// a "本アカウントと連携する" invite (see inviteProxyUpgrade below).
export async function createProxyStaff(params: {
  companyId: string;
  createdByUserId: string;
  name: string;
  teamId?: string;
}) {
  const placeholderEmail = `proxy-${randomBytes(8).toString("hex")}@proxy.teera.internal`;
  const unusablePasswordHash = await bcrypt.hash(randomBytes(24).toString("hex"), 12);

  return prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        name: params.name,
        email: placeholderEmail,
        passwordHash: unusablePasswordHash,
        isProxy: true,
      },
    });
    await tx.companyMembership.create({
      data: { userId: user.id, companyId: params.companyId, role: "STAFF" },
    });
    if (params.teamId) {
      await tx.teamMembership.create({
        data: { userId: user.id, teamId: params.teamId, role: "TEAM_MEMBER" },
      });
    }
    return user;
  });
}

// スタッフ情報の削除 — 間違えて仮アカウントを二重作成してしまった場合の
// 取り消し用。本アカウント（実際にログインする本人のアカウント）と、
// 稼働実績（シフト・配属）が一件でもある仮アカウントは対象外 — 給与・請求の
// 実績データを巻き込んで消してしまわないようにする。所属チームや契約・
// 単価テーブル自体は単なる設定情報なのでブロックせずcascadeで一緒に消える
// （Userに対する全リレーションがonDelete: Cascade — schema.prisma参照）。
export async function deleteStaff(params: { companyId: string; staffUserId: string }) {
  const membership = await prisma.companyMembership.findFirstOrThrow({
    where: { userId: params.staffUserId, companyId: params.companyId, role: "STAFF" },
    include: { user: true },
  });
  if (!membership.user.isProxy) throw new Error("not_proxy");

  const [shiftCount, placementCount, slipCount] = await Promise.all([
    prisma.shift.count({ where: { staffUserId: params.staffUserId } }),
    prisma.staffPlacement.count({ where: { staffUserId: params.staffUserId } }),
    // 月給の人はシフトが無くても給料明細がある（消すと明細ごと無くなる）
    prisma.salarySlip.count({ where: { staffUserId: params.staffUserId, issues: { some: {} } } }),
  ]);
  if (shiftCount > 0 || placementCount > 0 || slipCount > 0) throw new Error("has_shifts");

  await prisma.user.delete({ where: { id: params.staffUserId } });
}

export async function inviteProxyUpgrade(params: {
  proxyUserId: string;
  companyId: string;
  createdByUserId: string;
}) {
  const membership = await prisma.companyMembership.findFirst({
    // 本人がログインできる本アカウントは対象外（別の人に引き継がれると乗っ取りになる）
    where: { userId: params.proxyUserId, companyId: params.companyId, user: { isProxy: true } },
  });
  if (!membership) throw new Error("proxy_membership_not_found");

  const token = randomBytes(24).toString("base64url");
  const expiresAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);

  return prisma.inviteToken.create({
    data: {
      token,
      kind: "STAFF",
      companyId: params.companyId,
      targetRole: "STAFF",
      upgradeProxyUserId: params.proxyUserId,
      createdByUserId: params.createdByUserId,
      expiresAt,
    },
  });
}

// スタッフ詳細パネルの稼働履歴タブ: 対象月のシフト×業務報告を日付ごとにまとめる。
export async function getStaffMonthDetail(params: {
  companyId: string;
  userId: string;
  year: number;
  month: number;
}) {
  const membership = await prisma.companyMembership.findFirstOrThrow({
    where: { userId: params.userId, companyId: params.companyId, OR: [{ role: "STAFF" }, { canWorkShifts: true }] },
    include: { user: true, viaAgencyRelationship: true },
  });
  const teamMemberships = await prisma.teamMembership.findMany({
    where: { userId: params.userId, team: { companyId: params.companyId } },
    include: { team: true },
  });

  const start = new Date(Date.UTC(params.year, params.month - 1, 1));
  const end = new Date(Date.UTC(params.year, params.month, 1));

  const shifts = await prisma.shift.findMany({
    where: {
      companyId: params.companyId,
      staffUserId: params.userId,
      date: { gte: start, lt: end },
      status: { notIn: ["SUPERSEDED", "CANCELLED"] },
    },
    include: { workReport: true, companyRelationship: { include: { clientCompany: true } } },
    orderBy: { date: "asc" },
  });

  // 承認済みの実績のみを集計する（スタッフ名簿の「今月稼働」列・実際の給料
  // 計算と同じ基準）。未承認・差戻しの申告分をここで合算してしまうと、
  // 承認前の自己申告がそのまま数字として確定しているように見えてしまう。
  const approvedReports = shifts.filter((s) => s.workReport?.approvalStatus === "APPROVED");
  const hours = approvedReports.reduce((sum, s) => sum + (s.workReport?.computedMinutes ?? 0) / 60, 0);
  // 出勤日数は実際に働いた日だけ（承認済みでも、欠勤・勤務先からのキャンセルの日は数えない）
  const daysWorked = new Set(
    approvedReports.filter((s) => s.workReport?.outcome === "WORKED").map((s) => s.date.toISOString().slice(0, 10)),
  ).size;

  const contracts = await prisma.staffContract.findMany({
    where: { staffUserId: params.userId, template: { companyId: params.companyId } },
    include: {
      template: { include: { companyRelationship: { include: { clientCompany: true } } } },
      wageVersions: { orderBy: { effectiveFrom: "desc" } },
    },
    orderBy: { createdAt: "desc" },
  });

  const taskRates = await prisma.staffTaskRate.findMany({
    where: { companyId: params.companyId, staffUserId: params.userId },
    include: {
      versions: { orderBy: { effectiveFrom: "desc" } },
      companyRelationship: { include: { clientCompany: true } },
    },
    orderBy: { createdAt: "asc" },
  });
  // 取引先ごとの業務内容（スタッフの単価の名前がずれていないかを見る）
  const relIds = [...new Set(taskRates.map((r) => r.companyRelationshipId).filter((id): id is string => Boolean(id)))];
  const clientTaskNamesByRel = new Map<string, string[]>();
  if (relIds.length > 0) {
    for (const p of await prisma.companyPlacementRate.findMany({
      where: { companyId: params.companyId, companyRelationshipId: { in: relIds } },
      select: { companyRelationshipId: true, taskName: true },
    })) {
      if (!p.companyRelationshipId) continue;
      clientTaskNamesByRel.set(p.companyRelationshipId, [...(clientTaskNamesByRel.get(p.companyRelationshipId) ?? []), p.taskName]);
    }
  }
  // 単価の開始日より前にある承認済みの勤務（その分は単価が使われず基本給で計算されている）。
  // 「単価を変更」で知らせて、開始日を最初の勤務日に直せるようにする
  const workedForRates =
    taskRates.length > 0
      ? await prisma.workReport.findMany({
          where: {
            staffUserId: params.userId,
            outcome: "WORKED",
            approvalStatus: "APPROVED",
            shift: { companyId: params.companyId },
          },
          select: { taskName: true, shift: { select: { taskName: true, companyRelationshipId: true, date: true } } },
        })
      : [];
  function workedBeforeStart(rate: (typeof taskRates)[number]) {
    const first = firstPricedEffectiveFrom(rate.versions);
    if (!first) return { count: 0, earliest: null as string | null };
    // その単価の勤務先（社内はnull）の勤務だけ
    const dates = workedForRates
      .filter((w) => (w.taskName ?? w.shift.taskName) === rate.taskName)
      .filter((w) => (w.shift.companyRelationshipId ?? null) === (rate.companyRelationshipId ?? null))
      .map((w) => w.shift.date)
      .filter((d) => d < first)
      .sort((a, b) => a.getTime() - b.getTime());
    return { count: dates.length, earliest: dates[0]?.toISOString().slice(0, 10) ?? null };
  }
  // effectiveFromはJST日付を"YYYY-MM-DDT00:00:00.000Z"として保存している
  // ため、比較対象の「今日」もJST日付の終わり(23:59:59.999Z)にしないと、
  // サーバーのUTC時刻がまだ前日のうちは「今日」から始まる単価が未来日
  // 扱いになり、設定した直後でも反映されない（JST 00:00〜09:00に発生）。
  const today = new Date(`${todayJst()}T23:59:59.999Z`);

  // 全期間で実際にシフト実績のある依頼主 — 業務内容単価タブの「勤務先」
  // 選択肢を、よく使う依頼主が上に来るよう並び替えるためだけに使う
  // （絞り込みはしない。まだ一度も働いていない依頼主向けに先回りで単価を
  // 登録しておきたい場面もあるため）。
  const workedRelationships = await prisma.shift.findMany({
    where: { companyId: params.companyId, staffUserId: params.userId, companyRelationshipId: { not: null } },
    select: { companyRelationshipId: true },
    distinct: ["companyRelationshipId"],
  });
  const workedClientIds = workedRelationships
    .map((s) => s.companyRelationshipId)
    .filter((id): id is string => id !== null);

  const staffNotes = await listStaffNotes(membership.id);
  // この人あてに個別に送ったお知らせ（ダッシュボードで「個別に選ぶ」で送ったものも含む）。全員・チームあては長くなるので出さない
  const sentNotices = await prisma.staffNotice.findMany({
    where: { companyId: params.companyId, staffUserId: params.userId, companyAnnouncement: { audience: "INDIVIDUAL" } },
    select: { id: true, readAt: true, createdAt: true, companyAnnouncement: {
        select: { id: true, title: true, body: true, editedAt: true, attachments: true, _count: { select: { notices: true } } },
      },
    },
    orderBy: { createdAt: "desc" },
    take: 50,
  });

  // スタッフ詳細の「計算する」ボタン用 — その月の給与明細が既に作成されて
  // いれば（下書きでも）差引支給額を表示し、まだ無ければnull（未計算）の
  // ままボタンのラベルで案内する。
  const targetMonth = `${params.year}-${String(params.month).padStart(2, "0")}`;
  // 週払いで何枚もある月は合計
  const salarySlips = await prisma.salarySlip.findMany({
    where: { companyId: params.companyId, staffUserId: params.userId, targetMonth },
    include: { lines: true },
  });
  const salarySlipNet = salarySlips.length ? salarySlips.reduce((sum, s) => sum + getTotals(s).net, 0) : null;

  const paidLeave = await getPaidLeaveInfo(membership.id);
  const paidLeaveHint = await paidLeaveSuggestion({
    companyId: params.companyId,
    staffUserId: params.userId,
    hireDate: paidLeave.hireDate,
    scheduledDate: paidLeave.nextGrantDate,
  });
  const idDocumentHistory = await listIdDocumentUploadHistory(membership.id);
  const canEditName = await canCompanyEditStaffName(params.userId, params.companyId);

  return {
    membershipId: membership.id,
    name: membership.user.name,
    isProxy: membership.user.isProxy,
    allowedRequestDesire: membership.allowedRequestDesire,
    viaAgencyRelationshipId: membership.viaAgencyRelationshipId,
    viaAgencyRelationshipName: membership.viaAgencyRelationship?.proxyName ?? null,
    canEditName,
    currentAddress: membership.address,
    currentPhoneNumber: membership.phoneNumber,
    staffNotes: staffNotes.map((n) => ({
      id: n.id,
      title: n.title,
      content: n.content,
      authorName: n.author.name,
      createdAt: n.createdAt.toISOString().slice(0, 10),
      sortAt: n.createdAt.toISOString(),
      attachments: n.attachments.map(noteAttachmentView),
    })),
    sentNotices: sentNotices.map((n) => ({
      id: n.id,
      title: n.companyAnnouncement?.title ?? "",
      body: n.companyAnnouncement?.body ?? "",
      sentOn: n.createdAt.toISOString().slice(0, 10),
      sentAt: n.createdAt.toISOString(),
      read: Boolean(n.readAt),
      attachments: (n.companyAnnouncement?.attachments ?? []).map(noteAttachmentView),
      // 直す・削除する時に使う（直す画面で今の添付をそのまま残せるよう、保存用の形も渡す。見るのは本部・編集者だけ）
      announcementId: n.companyAnnouncement?.id ?? null,
      attachmentInputs: (n.companyAnnouncement?.attachments ?? []).map(({ url, fileName, contentType, size }) => ({ url, fileName, contentType, size })),
      recipientCount: n.companyAnnouncement?._count.notices ?? 1,
      edited: Boolean(n.companyAnnouncement?.editedAt),
    })),
    teams: teamMemberships.map((tm) => ({ teamId: tm.teamId, teamName: tm.team.name, role: tm.role })),
    monthlyHours: Math.round(hours * 10) / 10,
    daysWorked,
    salarySlipNet,
    workedClientIds,
    paidLeave: {
      hireDate: paidLeave.hireDate?.toISOString().slice(0, 10) ?? null,
      hireDateProvisional: paidLeave.hireDateProvisional,
      balance: paidLeave.balance,
      nextGrantDate: paidLeave.nextGrantDate?.toISOString().slice(0, 10) ?? null,
      // 次の付与日が30日以内（過ぎている時も）。スタッフ詳細の有給休暇の欄を開いておく
      grantSoon: paidLeave.nextGrantDate ? paidLeave.nextGrantDate.getTime() - today.getTime() < 30 * 86400_000 : false,
      // 法定の目安（入社日から計算した付与日・付与日数）。入社日が無ければ null
      suggestion: paidLeaveHint,
      expiring: paidLeave.expiring,
      events: paidLeave.events.map((e) => ({
        id: e.id,
        type: e.type,
        days: e.days,
        balanceAfter: e.balanceAfter,
        note: e.note,
        // 期限切れは自動なので名前なし
        createdByName: e.createdBy?.name ?? "自動",
        lastDay: e.type === "GRANT" || (e.type === "ADJUST" && e.days > 0) ? lastUsableDay(lotExpiry(e)) : null,
        createdAt: e.createdAt.toISOString().slice(0, 10),
      })),
    },
    idDocumentFrontUrl: membership.idDocumentFrontUrl,
    idDocumentBackUrl: membership.idDocumentBackUrl,
    idDocumentHistory: idDocumentHistory.map((h) => ({
      id: h.id,
      side: h.side,
      url: h.url,
      createdAt: h.createdAt.toISOString(),
    })),
    bankInfo: {
      bankName: membership.bankName ?? "",
      branchName: membership.branchName ?? "",
      accountType: membership.accountType ?? "",
      accountNumber: membership.accountNumber ?? "",
      accountHolderName: membership.accountHolderName ?? "",
    },
    contracts: contracts.map((c) => {
      const currentWage = resolveContractWageVersion(c.wageVersions, today) ?? {
        wageAmount: c.wageAmountSnapshot,
        effectiveFrom: c.contractStartDate ?? c.template.contractStartDate,
      };
      return {
        id: c.id,
        title: contractDisplayTitle(c.template.employmentType, c.template.jobDescription),
        status: c.status,
        wageType: c.template.wageType,
        wageAmount: currentWage.wageAmount,
        wageLabel: `${WAGE_TYPE_LABEL[c.template.wageType]}${currentWage.wageAmount}円`,
        employmentTypeLabel: EMPLOYMENT_TYPE_LABEL[c.template.employmentType] ?? c.template.employmentType,
        isContractor: c.template.employmentType === "CONTRACTOR",
        jobDescription: c.template.jobDescription,
        workplaceName:
          c.template.workplaceType === "CLIENT"
            ? c.template.workplaceNote ??
              c.template.companyRelationship?.clientCompany?.name ??
              c.template.companyRelationship?.proxyName ??
              "配属先"
            : "自社",
        contractStartDate: (c.contractStartDate ?? c.template.contractStartDate).toISOString().slice(0, 10),
        contractEndDate: (c.contractEndDate ?? c.template.contractEndDate)?.toISOString().slice(0, 10) ?? null,
        noticeGivenAt: c.noticeGivenAt?.toISOString().slice(0, 10) ?? null,
        uploadedDocumentUrl: c.uploadedDocumentUrl,
        isUploadOnly: c.template.isUploadOnly,
        consentedAt: c.consentedAt?.toISOString() ?? null,
        partyName: c.partyName,
        partyAddress: c.partyAddress,
        partyPhoneNumber: c.partyPhoneNumber,
        // 同意の記録（この機能より前に同意した契約・同意前の契約はnull）
        consentRecord: c.consentSnapshot
          ? {
              email: c.consentEmail,
              emailVerified: c.consentEmailVerified,
              ip: c.consentIp,
              userAgent: c.consentUserAgent,
              hash: c.consentHash,
              copySentAt: c.consentCopySentAt?.toISOString() ?? null,
            }
          : null,
        wageVersions: excludeBaselineVersion(c.wageVersions).map((v) => ({
          id: v.id,
          label: `${WAGE_TYPE_LABEL[c.template.wageType]}${v.wageAmount}円`,
          effectiveFrom: v.effectiveFrom.toISOString().slice(0, 10),
        })),
        // 「詳細確認」ポップアップ用 — ContractsView.tsxのTemplateModalを
        // readOnlyで開くための、Template型と同じ形。
        templateDetail: {
          id: c.template.id,
          title: c.template.title,
          employmentType: c.template.employmentType,
          workplaceType: c.template.workplaceType,
          workplaceNote: c.template.workplaceNote,
          clientName: c.template.companyRelationship?.clientCompany?.name ?? c.template.companyRelationship?.proxyName ?? null,
          jobDescription: c.template.jobDescription,
          scheduleType: c.template.scheduleType,
          workStartTime: c.template.workStartTime,
          workEndTime: c.template.workEndTime,
          actualWorkMinutes: c.template.actualWorkMinutes,
          breakMinutes: c.template.breakMinutes,
          hasOvertime: c.template.hasOvertime,
          requireIdDocument: c.template.requireIdDocument,
          requireBankInfo: c.template.requireBankInfo,
          overtimeNote: c.template.overtimeNote,
          fixedWeekdays: c.template.fixedWeekdays,
          shiftPatternNote: c.template.shiftPatternNote,
          restNote: c.template.restNote,
          wageType: c.template.wageType,
          wageAmount: c.template.wageAmount,
          paymentClosingDay: c.template.paymentClosingDay,
          paymentDay: c.template.paymentDay,
          paymentMethod: c.template.paymentMethod,
          contractPeriodType: c.template.contractPeriodType,
          contractStartDate: c.template.contractStartDate.toISOString().slice(0, 10),
          contractEndDate: c.template.contractEndDate?.toISOString().slice(0, 10) ?? null,
          extraItems: c.template.extraItems as { label: string; value: string }[],
          status: c.template.status,
          contractedStaffNames: [] as string[],
        },
      };
    }),
    taskRates: taskRates.map((r) => {
      // 「基本給と同じ」の行に出す、今の基本給（今有効な雇用契約）
      const activeContract = contracts.find((c) => c.status === "ACTIVE") ?? contracts[0];
      const activeWage = activeContract ? resolveContractWageVersion(activeContract.wageVersions, today) : null;
      const baseWageNow =
        activeContract && activeContract.template.wageType !== "MONTHLY"
          ? { wageType: activeContract.template.wageType, amount: activeWage?.wageAmount ?? activeContract.wageAmountSnapshot }
          : null;
      const current = resolveRateVersion(r.versions, today);
      return {
        id: r.id,
        taskName: r.taskName,
        companyRelationshipId: r.companyRelationshipId,
        workplaceLabel: r.companyRelationshipId
          ? (r.companyRelationship?.clientCompany?.name ?? r.companyRelationship?.proxyName ?? "取引先")
          : "社内",
        // 単価が一度も入っていない行（シフトから自動で作られた名前だけの行）
        unpriced: !r.followsBaseWage && !r.versions.some((v) => v.wageType !== null && v.amount !== null),
        // 基本給と同じ（雇用契約の基本給で計算する）
        followsBaseWage: r.followsBaseWage,
        // 取引先の業務内容に無い名前の時、そろえる先（似た名前が1つだけある時）
        alignTo:
          r.companyRelationshipId && !(clientTaskNamesByRel.get(r.companyRelationshipId) ?? []).includes(r.taskName)
            ? suggestClientTaskName(r.taskName, clientTaskNamesByRel.get(r.companyRelationshipId) ?? [])
            : null,
        currentLabel: r.followsBaseWage
          ? `基本給と同じ${baseWageNow ? `（${WAGE_TYPE_LABEL[baseWageNow.wageType]}${baseWageNow.amount}円）` : ""}`
          : current
          ? `${WAGE_TYPE_LABEL[current.wageType]}${current.amount}円${current.holidayAmount != null ? `／土日祝${current.holidayAmount}円` : ""}`
          : isRateEndedAt(r.versions, today)
            ? "終了（基本給で計算）"
            : "単価未設定",
        // 今日時点で終了している、または終了日を先に入れてある（＝もう終了の操作は要らない）
        ended: r.versions.length > 0 && r.versions[0].wageType === null,
        // 今の単価の種類（「単価を変更」を開いた時に最初から選んでおく）
        currentWageType: r.followsBaseWage ? (baseWageNow?.wageType ?? null) : (current?.wageType ?? null),
        // 「基本給と同じ」の行は金額を入れない（入れた時だけ、この単価で計算するようになる）
        currentAmount: r.followsBaseWage ? null : (current?.amount ?? null),
        currentHolidayAmount: r.followsBaseWage ? null : (current?.holidayAmount ?? null),
        // 時給の時間の丸め（COMPANY＝会社の基本設定と同じ／CLIENT＝依頼主の同じ業務内容と同じ／CUSTOM）
        rounding: { source: r.roundingSource, minutes: r.roundingMinutes, mode: r.roundingMode },
        // 残業（null＝残業なし）
        overtime: overtimeRuleFrom(r),
        // 単価の開始日より前の勤務（基本給で計算されている分）
        workedBeforeStart: workedBeforeStart(r),
        // 取引先の業務内容（名前がずれている時に、そろえる先を選べるように）
        clientTaskNames: r.companyRelationshipId ? (clientTaskNamesByRel.get(r.companyRelationshipId) ?? []) : [],
        // 最初に登録した単価も含めて全部出す（隠すと、いつから・どの種類で計算されているか分からなくなる）
        versions: r.versions.map((v) => ({
          id: v.id,
          label:
            v.wageType && v.amount != null
              ? `${WAGE_TYPE_LABEL[v.wageType]}${v.amount}円${v.holidayAmount != null ? `／土日祝${v.holidayAmount}円` : ""}`
              : "単価未設定（終了）",
          effectiveFrom: v.effectiveFrom.toISOString().slice(0, 10),
        })),
      };
    }),
    days: shifts.map((s) => ({
      shiftId: s.id,
      date: s.date.toISOString().slice(0, 10),
      startTime: s.startTime,
      endTime: s.endTime,
      isAllDay: s.isAllDay,
      isUndecided: s.isUndecided,
      // 打刻しただけで未提出のものは「未承認」ではなく未提出（null）として出す。
      // 欠勤・キャンセルで報告されたものは、残っている打刻時刻を出さない。
      approvalStatus: reportDisplay(s.workReport).approvalStatus,
      outcome: reportDisplay(s.workReport).outcome,
      actualStartTime:
        s.workReport?.clockIn && !isNonWorkedReport(s.workReport) ? formatJstTime(s.workReport.clockIn) : null,
      actualEndTime:
        s.workReport?.clockOut && !isNonWorkedReport(s.workReport) ? formatJstTime(s.workReport.clockOut) : null,
      comment: s.workReport?.comment ?? null,
      taskName: s.workReport?.taskName ?? s.taskName,
      workplaceLabel:
        s.source === "INHOUSE"
          ? "自社"
          : (s.companyRelationship?.clientCompany?.name ?? s.companyRelationship?.proxyName ?? "取引先"),
    })),
  };
}

// 社内メモ: 誰がいつ書いたか分かるよう追記式の一覧で持つ。更新はなく、
// 削除のみ（誤記は削除して書き直す）。
export async function listStaffNotes(membershipId: string) {
  return prisma.staffNote.findMany({
    where: { membershipId },
    include: { author: true, attachments: { orderBy: { createdAt: "asc" } } },
    orderBy: { createdAt: "desc" },
  });
}

// 画像・PDFを付けられる（5件まで）。添付があれば本文は空でもよい
export async function addStaffNote(params: {
  membershipId: string;
  authorUserId: string;
  content: string;
  title?: string | null;
  attachments?: NoteAttachmentInput[];
}) {
  const content = params.content.trim();
  if (!content && !params.attachments?.length) throw new Error("empty_content");
  const { companyId } = await prisma.companyMembership.findUniqueOrThrow({ where: { id: params.membershipId }, select: { companyId: true } });
  const attachments = await claimNoteAttachments(params.attachments, { userId: params.authorUserId, companyId });
  return prisma.staffNote.create({
    data: {
      membershipId: params.membershipId,
      authorUserId: params.authorUserId,
      title: normalizeNoteTitle(params.title),
      content,
      attachments: { create: attachments },
    },
  });
}

// メモのタイトルだけを付け直す（本文は変えない）。空にするとタイトルなしに戻る
export async function setStaffNoteTitle(id: string, title: string | null) {
  return prisma.staffNote.update({ where: { id }, data: { title: normalizeNoteTitle(title) } });
}

export async function deleteStaffNote(id: string) {
  const attachments = await prisma.noteAttachment.findMany({ where: { staffNoteId: id } });
  const deleted = await prisma.staffNote.delete({ where: { id } });
  await deleteNoteAttachmentFiles(attachments.map((a) => a.url));
  return deleted;
}

// 社内メモ欄の先頭に出す「現在の」住所・電話番号。会社ごとに持つ
// （CompanyMembership.address/phoneNumber）。上書きすると変更前の値を忘れて
// しまうため、変わる時は変更前の値を普通のメモとして残してから更新する。
export async function updateStaffAddressPhone(params: {
  userId: string;
  membershipId: string;
  authorUserId: string;
  address: string;
  phoneNumber: string;
}) {
  const address = params.address.trim();
  const phoneNumber = params.phoneNumber.trim();
  const current = await prisma.companyMembership.findUniqueOrThrow({
    where: { id: params.membershipId },
    select: { address: true, phoneNumber: true },
  });

  const changed = (current.address ?? "") !== address || (current.phoneNumber ?? "") !== phoneNumber;
  if (changed && (current.address || current.phoneNumber)) {
    await prisma.staffNote.create({
      data: {
        membershipId: params.membershipId,
        authorUserId: params.authorUserId,
        content: `（変更前の住所・電話番号）住所：${current.address || "未設定"}／電話番号：${current.phoneNumber || "未設定"}`,
      },
    });
  }

  const data = { address: address || null, phoneNumber: phoneNumber || null };
  if (changed) await prisma.companyMembership.update({ where: { id: params.membershipId }, data });
  // 本人が入れた時は、次に別の会社や販促品の交換で入力する手間を省く控え（本人にしか見せない）も新しくする
  if (params.authorUserId === params.userId && (address || phoneNumber)) {
    await prisma.user.update({ where: { id: params.userId }, data });
  }
}

// 氏名はUser単位（会社をまたいで共有）なので、会社が直せるのは、仮アカウントか、
// その会社にだけ所属している人に限る。掛け持ちの人は本人がアカウント設定で直す。
export async function canCompanyEditStaffName(userId: string, companyId: string) {
  const [user, others] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { isProxy: true } }),
    prisma.companyMembership.count({ where: { userId, companyId: { not: companyId } } }),
  ]);
  return user.isProxy || others === 0;
}

// 本人が名字だけ
// 入力してしまう等の誤入力を本部側で直せるようにするためのもの。
// 住所・電話番号はここでは扱わない — 契約書の甲乙欄にはStaffContract側の
// スナップショット（本人が契約同意時に入力、またはアップロードのみ等の
// 代理生成時に本部が入力）を使う。
export async function updateStaffProfile(params: { userId: string; name: string }) {
  return prisma.user.update({
    where: { id: params.userId },
    data: { name: params.name },
  });
}

// 本人確認書類（表面・裏面）。契約ごとではなく所属（会社との関係）単位で
// 1組だけ持つ。スタッフ本人・会社どちらのアクションからも呼ばれる。
// 差し替え前の値はIdDocumentUploadHistoryに退避してから上書きする —
// 退職間際に故意に無関係な画像へ差し替える、といった操作があっても
// 以前アップロードされた書類を追跡できるようにするため。
export async function updateMembershipIdDocument(params: {
  membershipId: string;
  side: "front" | "back";
  url: string;
}) {
  return prisma.$transaction(async (tx) => {
    const current = await tx.companyMembership.findUniqueOrThrow({ where: { id: params.membershipId } });
    const previousUrl = params.side === "front" ? current.idDocumentFrontUrl : current.idDocumentBackUrl;
    if (previousUrl) {
      await tx.idDocumentUploadHistory.create({
        data: { membershipId: params.membershipId, side: params.side, url: previousUrl },
      });
    }
    return tx.companyMembership.update({
      where: { id: params.membershipId },
      data: params.side === "front" ? { idDocumentFrontUrl: params.url } : { idDocumentBackUrl: params.url },
    });
  });
}

export async function listIdDocumentUploadHistory(membershipId: string) {
  return prisma.idDocumentUploadHistory.findMany({
    where: { membershipId },
    orderBy: { createdAt: "desc" },
  });
}

// 振込先情報 — 上書き式（履歴は持たない）。会社側・スタッフ側どちらからも
// 更新できる。
export async function updateMembershipBankInfo(params: {
  membershipId: string;
  bankName: string;
  branchName: string;
  accountType: string;
  accountNumber: string;
  accountHolderName: string;
}) {
  return prisma.companyMembership.update({
    where: { id: params.membershipId },
    data: {
      bankName: params.bankName.trim() || null,
      branchName: params.branchName.trim() || null,
      accountType: params.accountType.trim() || null,
      accountNumber: params.accountNumber.trim() || null,
      accountHolderName: params.accountHolderName.trim() || null,
    },
  });
}

// TeeRAを使っていない（実体のない）派遣会社からこのスタッフが来ている、
// という表示用ラベルの設定/解除。シフトはこれまで通り自社(INHOUSE)の
// まま作られるため、給与・請求など既存のロジックには一切影響しない。
export async function updateStaffAgencyTag(params: {
  membershipId: string;
  viaAgencyRelationshipId: string | null;
}) {
  return prisma.companyMembership.update({
    where: { id: params.membershipId },
    data: { viaAgencyRelationshipId: params.viaAgencyRelationshipId },
  });
}
