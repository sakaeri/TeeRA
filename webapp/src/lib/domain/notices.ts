import "server-only";
import { prisma } from "@/lib/prisma";
import { noteAttachmentView } from "@/lib/noteAttachments";
import { classifyStaffNotice, shiftDayHref, type StaffNoticeKind, type StaffNoticeLink } from "@/lib/staffNoticeKind";
import { syncPastAnnouncementsForStaff } from "@/lib/domain/companyAnnouncements";

// スタッフ向けの一方向のお知らせ（例：個別単価の変更・終了）。同意は求めず、
// 既読管理のみ。給与計算はこれとは無関係に、シフト日付時点で有効な単価で
// 常に進む — お知らせは「伝えた」という記録を残すためのもの。
export async function createStaffNotice(params: { companyId: string; staffUserId: string; message: string }) {
  return prisma.staffNotice.create({ data: params });
}

// スタッフのお知らせ（所属している会社・派遣先の会社すべて）。新しい順に溜まっていく。
// 会社からのお知らせ（ダッシュボードで出したもの）はタイトル・本文・添付を、それ以外
// （単価の変更・募集の追加のお知らせなど）は本文の1行目をタイトルとして返す。
export async function listAllStaffNotices(staffUserId: string, options: { take?: number; unreadOnly?: boolean } = {}) {
  await syncPastAnnouncementsForStaff(staffUserId);
  const memberships = await prisma.companyMembership.findMany({ where: { userId: staffUserId }, select: { companyId: true } });
  const myCompanyIds = new Set(memberships.map((m) => m.companyId));
  const rows = await prisma.staffNotice.findMany({
    where: { staffUserId, ...(options.unreadOnly ? { readAt: null } : {}) },
    include: {
      company: { select: { id: true, name: true } },
      recruitmentAnnouncement: { select: { publicRecruitment: { select: { date: true } } } },
      companyAnnouncement: { include: { attachments: { orderBy: { createdAt: "asc" } } } },
    },
    orderBy: { createdAt: "desc" },
    take: options.take ?? 200,
  });
  return rows.map((n) => {
    const a = n.companyAnnouncement;
    // 「【見出し】本文」（募集の追加のお知らせ）は見出しをタイトルに、それ以外は1行目をタイトルに
    const lines = n.message.split("\n");
    const heading = lines[0].match(/^【([^】]*)】(.*)$/);
    const plainTitle = heading ? heading[1] : lines[0];
    const plainBody = [heading?.[2] ?? "", ...lines.slice(1)].filter((x) => x)
      .join("\n")
      // 前に送ったお知らせの「メニューの…から」は、ボタンで開けるので出さない
      .replace("（メニューの「給料明細」から見られます）", "")
      .replace("メニューの「請求書」から内容を", "内容を");
    return {
      id: n.id,
      companyId: n.company.id,
      companyName: n.company.name,
      ...noticeKind(n, n.recruitmentAnnouncement?.publicRecruitment.date, myCompanyIds.has(n.companyId)),
      title: a ? a.title : plainTitle,
      body: a ? a.body : plainBody,
      attachments: a ? a.attachments.map((x) => noteAttachmentView(x)) : [],
      edited: Boolean(a?.editedAt),
      pinned: Boolean(a?.pinned),
      createdAt: n.createdAt.toISOString(),
      read: Boolean(n.readAt),
    };
  });
}

// 種類（印）と、押すと開く画面。やめた会社の契約・明細などは開けないので、ボタンを出さない
function noticeKind(
  n: { message: string; companyId: string; createdAt: Date; recruitmentAnnouncementId: string | null; companyAnnouncementId: string | null },
  recruitmentDate: Date | undefined,
  isMember: boolean,
): { kind: StaffNoticeKind; link: StaffNoticeLink | null } {
  if (n.companyAnnouncementId) return { kind: "announcement", link: null };
  const { kind, link } = n.recruitmentAnnouncementId
    ? {
        kind: "recruitment" as const,
        link: recruitmentDate ? { href: shiftDayHref(recruitmentDate.toISOString().slice(0, 10)), label: "カレンダーで見る" } : null,
      }
    : classifyStaffNotice(n);
  return { kind, link: isMember ? link : null };
}

export async function countUnreadStaffNotices(staffUserId: string) {
  await syncPastAnnouncementsForStaff(staffUserId);
  return prisma.staffNotice.count({ where: { staffUserId, readAt: null } });
}

// 「すべて既読にする」（会社で絞り込んでいるときはその会社の分だけ）
export async function markAllStaffNoticesRead(staffUserId: string, companyId?: string | null) {
  return prisma.staffNotice.updateMany({
    where: { staffUserId, readAt: null, ...(companyId ? { companyId } : {}) },
    data: { readAt: new Date() },
  });
}

export async function markStaffNoticeRead(id: string, staffUserId: string) {
  return prisma.staffNotice.updateMany({
    where: { id, staffUserId },
    data: { readAt: new Date() },
  });
}
