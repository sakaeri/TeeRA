import "server-only";
import { prisma } from "@/lib/prisma";
import { todayJst } from "@/lib/date";
import type { ActiveMembership } from "@/lib/auth/session";
import { canManageShifts } from "@/lib/auth/permissions";
import { cancelShift } from "@/lib/domain/shifts";
import { notifyStaffShiftsReleased } from "@/lib/domain/emailNotifications";

// 契約の終了・配属解除をした時に残る、明日からの予定。
type FutureShiftScope = {
  membership: ActiveMembership;
  staffUserId: string;
  // 配属解除：この依頼主の現場の予定だけ
  companyRelationshipId?: string;
  // 契約の終了：同じ会社の別の契約がまだ続く日の予定は含めない（契約の切り替え）
  endingContractId?: string;
};

// own＝自社で取り消せる予定、others＝相手の派遣会社の予定の件数（依頼主の側から配属解除する時）
export async function listFutureShifts({ membership, staffUserId, companyRelationshipId, endingContractId }: FutureShiftScope) {
  const { companyId } = membership;
  const where = {
    staffUserId,
    status: { in: ["CONFIRMED" as const, "ON_HOLD" as const] },
    date: { gt: new Date(`${todayJst()}T00:00:00.000Z`) },
    ...(companyRelationshipId ? { companyRelationshipId } : {}),
  };
  const [shifts, others, contracts] = await Promise.all([
    prisma.shift.findMany({ where: { ...where, companyId }, select: { id: true, date: true, teamId: true }, orderBy: { date: "asc" } }),
    companyRelationshipId ? prisma.shift.count({ where: { ...where, companyId: { not: companyId } } }) : 0,
    endingContractId
      ? prisma.staffContract.findMany({
          where: { staffUserId, id: { not: endingContractId }, status: { in: ["ACTIVE", "PENDING_CONSENT"] }, template: { companyId } },
          include: { template: { select: { contractStartDate: true, contractEndDate: true } } },
        })
      : [],
  ]);
  const covered = (date: Date) =>
    contracts.some((c) => {
      const end = c.contractEndDate ?? c.template.contractEndDate;
      return (c.contractStartDate ?? c.template.contractStartDate) <= date && (!end || end >= date);
    });
  return { own: shifts.filter((s) => canManageShifts(membership, s.teamId) && !covered(s.date)), others };
}

// 上の予定をまとめて取り消す（自社都合・キャンセル料なし）。スタッフには1通にまとめて知らせる
export async function cancelFutureShiftsOf({ actorUserId, ...scope }: FutureShiftScope & { actorUserId: string }) {
  const { own } = await listFutureShifts(scope);
  const cancelled: Date[] = [];
  for (const s of own) {
    try {
      await cancelShift({ shiftId: s.id, actorCompanyId: scope.membership.companyId, actorUserId, reasonGiven: true });
      cancelled.push(s.date);
    } catch (err) {
      // 取り消せないもの（ほぼ同時に解除されたなど）があっても、残りは続ける
      console.error("[future-shifts] cancel failed", err);
    }
  }
  await notifyStaffShiftsReleased({ staffUserId: scope.staffUserId, companyId: scope.membership.companyId, dates: cancelled }).catch((err) =>
    console.error("[notify] shifts released failed", err),
  );
  return cancelled.length;
}
