import "server-only";
import { prisma } from "@/lib/prisma";
import { sendPushToUsers } from "@/lib/push";
import { claimNoteAttachments, deleteNoteAttachmentFiles } from "@/lib/domain/noteAttachments";
import { noteAttachmentView, type NoteAttachmentInput } from "@/lib/noteAttachments";

// 会社からスタッフへのお知らせ。宛先は出した時点で決め、1人ずつStaffNoticeを作る
// （スタッフの「お知らせ」に溜まり、既読もそこで管理する）。出すと必ずプッシュ通知する。
//
// 宛先（audience）：
// ・ALL        全スタッフ＝自社スタッフ＋派遣スタッフ
// ・OWN        自社スタッフのみ（派遣会社から来ている人を除く）
// ・TEAMS      選んだチームのメンバー
// ・INDIVIDUAL 個別に選んだスタッフ
// ・MANAGERS   管理者だけ＝本部の管理者・編集者とチームのマネージャー（管理職のルールなど）。
//              スタッフのお知らせには入れず、ダッシュボードのお知らせで読む（プッシュ通知は届く）
// 固定（pinned）にすると、会社側の一覧とスタッフのお知らせのいちばん上に出し続ける（資料として残す）。
// 自社スタッフ＝スタッフ・兼務の管理者（仮アカウントは除く）。派遣スタッフ＝派遣会社から
// 自社に配属されているスタッフと、所属タグ（TeeRAを使っていない派遣会社）の付いたスタッフ。
export type AnnouncementAudience = "ALL" | "OWN" | "TEAMS" | "INDIVIDUAL" | "MANAGERS";
export const ANNOUNCEMENT_AUDIENCES: AnnouncementAudience[] = ["ALL", "OWN", "TEAMS", "INDIVIDUAL", "MANAGERS"];

// 「管理者だけ」の宛先：本部の管理者・編集者と、どこかのチームのマネージャー
export async function listManagerRecipientIds(companyId: string) {
  const [admins, managers] = await Promise.all([
    prisma.companyMembership.findMany({
      where: { companyId, role: { in: ["COMPANY_ADMIN", "COMPANY_EDITOR"] }, user: { isProxy: false } },
      select: { userId: true },
    }),
    prisma.teamMembership.findMany({
      where: { role: "TEAM_MANAGER", team: { companyId } },
      select: { userId: true },
    }),
  ]);
  return [...new Set([...admins, ...managers].map((m) => m.userId))];
}

// 宛先の候補（個別に選ぶとき・宛先の判定に使う）
export async function listAnnouncementCandidates(companyId: string) {
  const [memberships, placements] = await Promise.all([
    prisma.companyMembership.findMany({
      where: { companyId, OR: [{ role: "STAFF" }, { canWorkShifts: true }], user: { isProxy: false } },
      select: { userId: true, viaAgencyRelationshipId: true, user: { select: { name: true } } },
    }),
    prisma.staffPlacement.findMany({
      where: {
        active: true,
        companyRelationship: { clientCompanyId: companyId, status: "ACTIVE" },
        staff: { isProxy: false },
      },
      select: { staffUserId: true, staff: { select: { name: true } } },
    }),
  ]);
  const byId = new Map<string, { userId: string; name: string; isAgency: boolean }>();
  for (const m of memberships) {
    byId.set(m.userId, { userId: m.userId, name: m.user.name, isAgency: Boolean(m.viaAgencyRelationshipId) });
  }
  for (const p of placements) {
    if (!byId.has(p.staffUserId)) byId.set(p.staffUserId, { userId: p.staffUserId, name: p.staff.name, isAgency: true });
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, "ja"));
}

export async function listAnnouncementRecipientIds(params: {
  companyId: string;
  audience: AnnouncementAudience;
  teamIds: string[];
  staffUserIds: string[];
}) {
  const candidates = await listAnnouncementCandidates(params.companyId);
  if (params.audience === "ALL") return candidates.map((c) => c.userId);
  if (params.audience === "OWN") return candidates.filter((c) => !c.isAgency).map((c) => c.userId);
  if (params.audience === "INDIVIDUAL") {
    const wanted = new Set(params.staffUserIds);
    return candidates.filter((c) => wanted.has(c.userId)).map((c) => c.userId);
  }
  const teamMembers = await prisma.teamMembership.findMany({
    where: { teamId: { in: params.teamIds }, team: { companyId: params.companyId } },
    select: { userId: true },
  });
  const inTeams = new Set(teamMembers.map((m) => m.userId));
  return candidates.filter((c) => inTeams.has(c.userId)).map((c) => c.userId);
}

function noticeMessage(title: string, body: string) {
  return body ? `【${title}】\n${body}` : `【${title}】`;
}

export async function createCompanyAnnouncement(params: {
  companyId: string;
  audience: AnnouncementAudience;
  teamIds: string[];
  staffUserIds: string[];
  title: string;
  body: string;
  attachments: NoteAttachmentInput[];
  createdByUserId: string;
  pinned?: boolean;
}) {
  const title = params.title.trim();
  const body = params.body.trim();
  if (!title) throw new Error("title_required");
  const attachments = await claimNoteAttachments(params.attachments, { userId: params.createdByUserId, companyId: params.companyId });

  const forManagers = params.audience === "MANAGERS";
  const recipientIds = forManagers ? await listManagerRecipientIds(params.companyId) : await listAnnouncementRecipientIds(params);
  if (recipientIds.length === 0) throw new Error("no_recipients");
  const announcement = await prisma.$transaction(async (tx) => {
    const created = await tx.companyAnnouncement.create({
      data: {
        companyId: params.companyId,
        audience: params.audience,
        teamIds: params.audience === "TEAMS" ? params.teamIds : [],
        staffUserIds: params.audience === "INDIVIDUAL" ? recipientIds : [],
        title,
        body,
        pushed: true,
        pinned: Boolean(params.pinned),
        createdByUserId: params.createdByUserId,
        attachments: { create: attachments },
      },
    });
    if (forManagers) return created;
    await tx.staffNotice.createMany({
      data: recipientIds.map((staffUserId) => ({
        companyId: params.companyId,
        staffUserId,
        message: noticeMessage(title, body),
        companyAnnouncementId: created.id,
      })),
    });
    return created;
  });

  const company = await prisma.company.findUniqueOrThrow({ where: { id: params.companyId }, select: { name: true } });
  // 管理者だけのお知らせは、出した本人には通知しない
  const pushIds = forManagers ? recipientIds.filter((id) => id !== params.createdByUserId) : recipientIds;
  await sendPushToUsers(pushIds, {
    title: `${company.name}からのお知らせ`,
    body: title,
    url: forManagers ? "/company?announce=list" : "/staff/notices",
  });
  return { announcement, recipientCount: recipientIds.length };
}

// タイトル・本文・添付を直す。受け取ったスタッフのお知らせにもそのまま反映する
// （通知は送り直さず、既読もそのまま）。宛先は変えない。
export async function updateCompanyAnnouncement(params: {
  userId: string;
  companyId: string;
  announcementId: string;
  title: string;
  body: string;
  attachments: NoteAttachmentInput[];
  pinned?: boolean;
}) {
  const title = params.title.trim();
  const body = params.body.trim();
  if (!title) throw new Error("title_required");
  const current = await prisma.companyAnnouncement.findFirstOrThrow({
    where: { id: params.announcementId, companyId: params.companyId },
    include: { attachments: true },
  });
  const attachments = await claimNoteAttachments(params.attachments, {
    userId: params.userId,
    companyId: params.companyId,
    keep: current.attachments,
  });
  const keepUrls = new Set(attachments.map((a) => a.url));
  const removed = current.attachments.filter((a) => !keepUrls.has(a.url));
  const existingUrls = new Set(current.attachments.map((a) => a.url));
  const added = attachments.filter((a) => !existingUrls.has(a.url));

  await prisma.$transaction([
    prisma.companyAnnouncement.update({
      where: { id: current.id },
      data: { title, body, editedAt: new Date(), ...(params.pinned === undefined ? {} : { pinned: params.pinned }) },
    }),
    prisma.staffNotice.updateMany({
      where: { companyAnnouncementId: current.id },
      data: { message: noticeMessage(title, body) },
    }),
    prisma.noteAttachment.deleteMany({ where: { id: { in: removed.map((a) => a.id) } } }),
    prisma.noteAttachment.createMany({ data: added.map((a) => ({ ...a, companyAnnouncementId: current.id })) }),
  ]);
  await deleteNoteAttachmentFiles(removed.map((a) => a.url));
}

const AUDIENCE_LABEL: Record<string, string> = {
  ALL: "全スタッフ",
  OWN: "自社スタッフのみ",
  TEAMS: "チーム",
  INDIVIDUAL: "個別",
  MANAGERS: "管理者だけ",
};

// 会社側の一覧（固定を先に、あとは新しい順）。restrictToTeamIdsは見る人がマネージャーのとき、
// そのチーム宛ての分と「管理者だけ」の分だけに絞る（管理者だけの分はマネージャーは読むだけ）
export async function listCompanyAnnouncements(companyId: string, restrictToTeamIds?: string[] | null) {
  const [rows, teams] = await Promise.all([
    prisma.companyAnnouncement.findMany({
      where: { companyId },
      include: { attachments: { orderBy: { createdAt: "asc" } }, notices: { select: { staffUserId: true, staff: { select: { name: true } } } } },
      orderBy: [{ pinned: "desc" }, { createdAt: "desc" }],
      take: 50,
    }),
    prisma.team.findMany({ where: { companyId }, select: { id: true, name: true } }),
  ]);
  const teamName = new Map(teams.map((t) => [t.id, t.name]));
  return rows
    .filter((r) => {
      if (!restrictToTeamIds) return true;
      if (r.audience === "MANAGERS") return true;
      const ids = (r.teamIds as string[]) ?? [];
      return r.audience === "TEAMS" && ids.length > 0 && ids.every((id) => restrictToTeamIds.includes(id));
    })
    .map((r) => {
      const ids = (r.teamIds as string[]) ?? [];
      const audienceLabel =
        r.audience === "TEAMS"
          ? ids.map((id) => teamName.get(id) ?? "削除したチーム").join("・")
          : r.audience === "INDIVIDUAL"
            ? `個別（${r.notices.length}人）`
            : r.audience === "MANAGERS"
              ? "管理者だけ（本部・マネージャー）"
            : (AUDIENCE_LABEL[r.audience] ?? "全スタッフ");
      return {
        id: r.id,
        title: r.title,
        body: r.body,
        audienceLabel,
        // 個別に送った分は、誰に送ったか開いた時に見られるようにする
        recipientNames:
          r.audience === "INDIVIDUAL" ? r.notices.map((n) => n.staff.name?.trim() || "名前未設定").sort((a, b) => a.localeCompare(b, "ja")) : [],
        createdAt: r.createdAt.toISOString(),
        edited: Boolean(r.editedAt),
        pinned: r.pinned,
        // マネージャーが直せるのは自分のチーム宛ての分だけ
        canEdit: !restrictToTeamIds || r.audience === "TEAMS",
        attachments: r.attachments.map((a) => ({
          url: a.url,
          fileName: a.fileName,
          contentType: a.contentType,
          size: a.size,
          view: noteAttachmentView(a),
        })),
      };
    });
}

export async function deleteCompanyAnnouncement(companyId: string, announcementId: string) {
  const current = await prisma.companyAnnouncement.findFirst({
    where: { id: announcementId, companyId },
    include: { attachments: true },
  });
  if (!current) return;
  await prisma.companyAnnouncement.delete({ where: { id: current.id } });
  await deleteNoteAttachmentFiles(current.attachments.map((a) => a.url));
}

// あとから入ったスタッフにも、宛先に当てはまる過去のお知らせを届ける。お知らせは出した時点の
// 宛先に1件ずつ作るので、その後に入社・配属・チーム加入した人には無い。スタッフのお知らせを
// 開く（数える）たびに、まだ持っていない分だけ足す（プッシュ通知はしない・未読・日付は元のまま）。
// 対象は宛先が全スタッフ／自社スタッフのみ／チーム指定のもの（個別指定は対象外）で、掲載期限を
// 過ぎたものは足さない。宛先の判定は出したときと同じ（自社スタッフのみ＝派遣スタッフを除く）。
export async function syncPastAnnouncementsForStaff(staffUserId: string) {
  const [memberships, placements, teamMemberships] = await Promise.all([
    prisma.companyMembership.findMany({
      where: { userId: staffUserId, OR: [{ role: "STAFF" }, { canWorkShifts: true }], user: { isProxy: false } },
      select: { companyId: true, viaAgencyRelationshipId: true },
    }),
    prisma.staffPlacement.findMany({
      where: { staffUserId, active: true, companyRelationship: { status: "ACTIVE", clientCompanyId: { not: null } }, staff: { isProxy: false } },
      select: { companyRelationship: { select: { clientCompanyId: true } } },
    }),
    prisma.teamMembership.findMany({ where: { userId: staffUserId }, select: { teamId: true } }),
  ]);
  // 会社ごとに「派遣スタッフとして入っているか」
  const isAgencyIn = new Map<string, boolean>();
  for (const m of memberships) isAgencyIn.set(m.companyId, Boolean(m.viaAgencyRelationshipId));
  for (const p of placements) {
    const companyId = p.companyRelationship.clientCompanyId;
    if (companyId && !isAgencyIn.has(companyId)) isAgencyIn.set(companyId, true);
  }
  if (isAgencyIn.size === 0) return 0;
  const myTeams = new Set(teamMemberships.map((t) => t.teamId));

  const today = new Date(new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10)); // 日本時間の今日
  const missing = await prisma.companyAnnouncement.findMany({
    where: {
      companyId: { in: [...isAgencyIn.keys()] },
      audience: { in: ["ALL", "OWN", "TEAMS"] },
      OR: [{ expiresOn: null }, { expiresOn: { gte: today } }],
      notices: { none: { staffUserId } },
    },
    select: { id: true, companyId: true, audience: true, teamIds: true, teamId: true, includeAgencyStaff: true, title: true, body: true, createdAt: true },
  });
  const deliver = missing.filter((a) => {
    const agency = isAgencyIn.get(a.companyId) ?? false;
    // 以前の版のお知らせ（チーム1つ・派遣スタッフを含めない）も同じ考え方で判定する
    if (a.teamId && !myTeams.has(a.teamId)) return false;
    if (agency && !a.includeAgencyStaff) return false;
    if (a.audience === "OWN") return !agency;
    if (a.audience === "TEAMS") {
      const teamIds = Array.isArray(a.teamIds) ? (a.teamIds as string[]) : [];
      return teamIds.some((id) => myTeams.has(id));
    }
    return true;
  });
  if (deliver.length === 0) return 0;
  const result = await prisma.staffNotice.createMany({
    data: deliver.map((a) => ({
      companyId: a.companyId,
      staffUserId,
      message: noticeMessage(a.title, a.body),
      companyAnnouncementId: a.id,
      createdAt: a.createdAt,
    })),
    skipDuplicates: true,
  });
  return result.count;
}
