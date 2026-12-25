import "server-only";
import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { stringIds } from "@/lib/allowanceScope";
import type { InviteKind, CompanyRole, TeamRole } from "@/generated/prisma/enums";

const INVITE_TTL_DAYS = 14;

export function generateInviteTokenString() {
  return randomBytes(24).toString("base64url");
}

export async function createInvite(params: {
  kind: InviteKind;
  companyId: string;
  createdByUserId: string;
  teamId?: string;
  companyRelationshipId?: string;
  contractTemplateId?: string;
  contractStartDate?: Date;
  targetRole?: CompanyRole;
  targetTeamRole?: TeamRole;
}) {
  const token = generateInviteTokenString();
  const expiresAt = new Date(Date.now() + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000);

  return prisma.inviteToken.create({
    data: {
      token,
      kind: params.kind,
      companyId: params.companyId,
      teamId: params.teamId,
      companyRelationshipId: params.companyRelationshipId,
      contractTemplateId: params.contractTemplateId,
      contractStartDate: params.contractStartDate,
      targetRole: params.targetRole,
      targetTeamRole: params.targetTeamRole,
      createdByUserId: params.createdByUserId,
      expiresAt,
    },
  });
}

export type InviteLookup = Awaited<ReturnType<typeof lookupInvite>>;

export async function lookupInvite(token: string) {
  const invite = await prisma.inviteToken.findUnique({
    where: { token },
    include: { company: true, team: true, companyRelationship: true },
  });
  if (!invite) return { status: "not_found" as const };
  if (invite.usedAt) return { status: "used" as const, invite };
  if (invite.expiresAt < new Date()) return { status: "expired" as const, invite };
  return { status: "valid" as const, invite };
}

// 招待URLから登録・ログインしたのに「参加する」を押さずに閉じた人の、まだ使える招待。
// どこの会社にも入っていない人を、その招待の画面へ戻すために使う
export async function findUnansweredInvite(userId: string) {
  const logins = await prisma.accountActionToken.findMany({
    where: { userId, usedAt: { not: null }, OR: [{ inviteToken: { not: null } }, { redirectTo: { startsWith: "/invite/" } }] },
    orderBy: { createdAt: "desc" },
    take: 5,
    select: { inviteToken: true, redirectTo: true },
  });
  for (const login of logins) {
    const token = login.inviteToken ?? login.redirectTo?.match(/^\/invite\/([A-Za-z0-9_-]+)$/)?.[1];
    if (token && (await lookupInvite(token)).status === "valid") return token;
  }
  return null;
}

// Fixes the prototype's known gap (開発指示書 §4): opening a staff/team invite
// link now auto-joins the inviting company/team instead of always routing to
// "本部を作成する". Company-relationship invites (CLIENT_UPGRADE/AGENCY_UPGRADE)
// still require the redeeming user to have or create their own company, since
// the invite links two companies together, not a person to one.
//
// ダブルワーク・兼務対応のため、1ユーザーが複数社のCompanyMembershipを
// 持てるようにした（元は「どこか1社にでも所属していたら拒否」だったが、
// 「この招待先の会社に既に所属していないか」だけを見るように緩和 —
// permission-plan参照）。
export async function redeemInvite(token: string, userId: string) {
  const redeemedInvite = await prisma.$transaction(async (tx) => {
    const invite = await tx.inviteToken.findUnique({ where: { token } });
    if (!invite) throw new Error("invite_not_found");
    if (invite.usedAt) throw new Error("invite_already_used");
    if (invite.expiresAt < new Date()) throw new Error("invite_expired");

    const existing = await tx.companyMembership.findFirst({ where: { userId, companyId: invite.companyId } });
    if (existing) throw new Error("already_member_of_this_company");

    // 同じ招待を2人がほぼ同時に開いても、1人だけが使えるように先に「使用済み」にする
    const claimed = await tx.inviteToken.updateMany({
      where: { id: invite.id, usedAt: null },
      data: { usedAt: new Date(), usedByUserId: userId },
    });
    if (claimed.count === 0) throw new Error("invite_already_used");

    if (invite.kind === "STAFF" || invite.kind === "COMPANY_ADMIN_TRANSFER") {
      if (invite.upgradeProxyUserId) {
        // 本アカウントと連携する: move the proxy's memberships onto the real
        // account, then remove the now-unused placeholder user.
        //
        // Userへの全リレーションはonDelete: Cascadeなので（deleteStaffが
        // 稼働実績のある仮アカウントの削除を拒否しているのと同じ理由 —
        // roster.ts参照）、CompanyMembership/TeamMembership以外の
        // staffUserId参照（シフト・業務報告・契約・配属・タスク単価・
        // 給与明細・ポイント履歴等）も実アカウントへ付け替えてからでないと、
        // 仮アカウントUser削除時にそれらの実績データごと消えてしまう。
        const proxyUserId = invite.upgradeProxyUserId;
        // 引き継げるのは、この会社の仮アカウントだけ（本アカウントは引き継がせない）
        const proxy = await tx.companyMembership.findFirst({
          where: { userId: proxyUserId, companyId: invite.companyId, user: { isProxy: true } },
          select: { id: true },
        });
        if (!proxy) throw new Error("invite_not_found");
        await tx.companyMembership.updateMany({
          where: { userId: proxyUserId, companyId: invite.companyId },
          data: { userId },
        });
        await tx.teamMembership.updateMany({
          where: { userId: proxyUserId, team: { companyId: invite.companyId } },
          data: { userId },
        });
        await tx.shift.updateMany({ where: { staffUserId: proxyUserId }, data: { staffUserId: userId } });
        await tx.workReport.updateMany({ where: { staffUserId: proxyUserId }, data: { staffUserId: userId } });
        await tx.staffContract.updateMany({ where: { staffUserId: proxyUserId }, data: { staffUserId: userId } });
        await tx.staffPlacement.updateMany({ where: { staffUserId: proxyUserId }, data: { staffUserId: userId } });
        await tx.staffTaskRate.updateMany({ where: { staffUserId: proxyUserId }, data: { staffUserId: userId } });
        await tx.staffNotice.updateMany({ where: { staffUserId: proxyUserId }, data: { staffUserId: userId } });
        await tx.shiftRequest.updateMany({ where: { staffUserId: proxyUserId }, data: { staffUserId: userId } });
        await tx.recruitmentEntry.updateMany({ where: { staffUserId: proxyUserId }, data: { staffUserId: userId } });
        await tx.salarySlip.updateMany({ where: { staffUserId: proxyUserId }, data: { staffUserId: userId } });
        await tx.staffPointsLedgerEntry.updateMany({
          where: { staffUserId: proxyUserId },
          data: { staffUserId: userId },
        });
        await tx.promoRedemption.updateMany({ where: { staffUserId: proxyUserId }, data: { staffUserId: userId } });
        await tx.privateFile.updateMany({ where: { subjectUserId: proxyUserId }, data: { subjectUserId: userId } });
        await tx.staffInvoice.updateMany({ where: { staffUserId: proxyUserId }, data: { staffUserId: userId } });
        // Userとつながっていない「IDだけ」の記録も付け替える（残すと、対象を絞った手当が選べなくなり、収支のチームも外れる）
        await tx.staffFinanceTeam.updateMany({ where: { staffUserId: proxyUserId, companyId: invite.companyId }, data: { staffUserId: userId } });
        await tx.shiftDeletionLog.updateMany({ where: { staffUserId: proxyUserId }, data: { staffUserId: userId } });
        const scoped = await tx.allowance.findMany({ where: { companyId: invite.companyId }, select: { id: true, staffUserIds: true } });
        for (const a of scoped) {
          const ids = stringIds(a.staffUserIds);
          if (!ids.includes(proxyUserId)) continue;
          await tx.allowance.update({ where: { id: a.id }, data: { staffUserIds: ids.map((id) => (id === proxyUserId ? userId : id)) } });
        }
        await tx.user.delete({ where: { id: proxyUserId } });
      } else {
        const role = invite.targetRole ?? "STAFF";
        await tx.companyMembership.create({
          data: {
            userId,
            companyId: invite.companyId,
            role,
            // STAFF招待でのみ「実体のない派遣会社」タグ付けの意味を持つ
            // （companyRelationshipIdはCLIENT_UPGRADE/AGENCY_UPGRADEでも
            // 使われるフィールドだが、それらは別のkindなのでここには来ない）。
            viaAgencyRelationshipId: invite.kind === "STAFF" ? invite.companyRelationshipId : null,
          },
        });
        if (invite.teamId) {
          await tx.teamMembership.create({
            data: { userId, teamId: invite.teamId, role: invite.targetTeamRole ?? "TEAM_MEMBER" },
          });
        }
        if (invite.contractTemplateId) {
          const template = await tx.contractTemplate.findUniqueOrThrow({ where: { id: invite.contractTemplateId } });
          await tx.staffContract.create({
            data: {
              templateId: template.id,
              staffUserId: userId,
              wageAmountSnapshot: template.wageAmount,
              contractStartDate: invite.contractStartDate ?? template.contractStartDate,
              contractEndDate: template.contractEndDate,
              // 招待から参加しただけでは同意にしない。本人が契約書の画面で
              // 必須の書類を出し、内容を確認して同意するまでは確認待ち
              // （それまでは他の画面に行けない — StaffShell参照）
              status: "PENDING_CONSENT",
              wageVersions: {
                create: {
                  wageAmount: template.wageAmount,
                  effectiveFrom: invite.contractStartDate ?? template.contractStartDate,
                },
              },
            },
          });
        }
      }
    } else {
      // CLIENT_UPGRADE / AGENCY_UPGRADE: caller must create/select their own
      // company first (see redeemCompanyRelationshipInvite below).
      throw new Error("requires_company_relationship_redemption");
    }

    return invite;
  });

  if (redeemedInvite.contractTemplateId) {
    const { recomputeTemplateLock } = await import("@/lib/domain/contracts");
    await recomputeTemplateLock(redeemedInvite.contractTemplateId);
  }

  return redeemedInvite;
}

// Links the redeeming user's own company into the CompanyRelationship the
// invite points at. Used for CLIENT_UPGRADE (redeemer becomes clientCompany)
// and AGENCY_UPGRADE (redeemer becomes agencyCompany) invites.
//
// invite.companyRelationshipIdがnullの場合（「本アカウントを招待」で最初から
// 招待のみ発行したケース）は、この受諾のタイミングで初めて関係を作る —
// 招待を出しただけの段階では招待元の名簿には何も表示されない、という仕様
// (chat: 相手が承認するまでリストに載るのはおかしい)を成立させるため。
export async function redeemCompanyRelationshipInvite(
  token: string,
  redeemingCompanyId: string,
) {
  return prisma.$transaction(async (tx) => {
    const invite = await tx.inviteToken.findUnique({ where: { token } });
    if (!invite) throw new Error("invite_not_found");
    if (invite.usedAt) throw new Error("invite_already_used");
    if (invite.expiresAt < new Date()) throw new Error("invite_expired");
    if (invite.kind !== "CLIENT_UPGRADE" && invite.kind !== "AGENCY_UPGRADE") {
      throw new Error("wrong_invite_kind");
    }
    // 自分の会社が出した招待を自分で受けると、自社が自社の依頼主になってしまう
    if (invite.companyId === redeemingCompanyId) throw new Error("own_company_invite");

    if (invite.companyRelationshipId) {
      // 古い（本来は無効化されているはずの）招待URLが後から使われて、既に
      // 別の会社とリンク済みの関係を横取り・上書きしてしまわないよう、
      // 現在値を確認してから書き込む。
      const relationship = await tx.companyRelationship.findUniqueOrThrow({
        where: { id: invite.companyRelationshipId },
      });
      const currentCounterpartId =
        invite.kind === "CLIENT_UPGRADE" ? relationship.clientCompanyId : relationship.agencyCompanyId;
      if (currentCounterpartId && currentCounterpartId !== redeemingCompanyId) {
        throw new Error("relationship_already_linked");
      }
      // 同じ会社ともう別の行でつながっている時は、2件に分かれてしまうのでつながない
      const duplicate = await tx.companyRelationship.findFirst({
        where: {
          id: { not: relationship.id },
          ...(invite.kind === "CLIENT_UPGRADE"
            ? { agencyCompanyId: relationship.agencyCompanyId ?? invite.companyId, clientCompanyId: redeemingCompanyId }
            : { agencyCompanyId: redeemingCompanyId, clientCompanyId: relationship.clientCompanyId ?? invite.companyId }),
        },
        select: { id: true },
      });
      if (duplicate) throw new Error("already_linked_to_this_company");

      const data =
        invite.kind === "CLIENT_UPGRADE"
          ? { clientCompanyId: redeemingCompanyId }
          : { agencyCompanyId: redeemingCompanyId };
      await tx.companyRelationship.update({
        where: { id: invite.companyRelationshipId },
        data,
      });
    } else {
      // 「本アカウントを招待」を同じ相手に複数回発行してしまった等で、既に
      // 同じ向きの関係が出来ている場合は重複行を作らない。
      const existing = await tx.companyRelationship.findFirst({
        where:
          invite.kind === "CLIENT_UPGRADE"
            ? { agencyCompanyId: invite.companyId, clientCompanyId: redeemingCompanyId }
            : { agencyCompanyId: redeemingCompanyId, clientCompanyId: invite.companyId },
      });
      if (existing) throw new Error("already_linked_to_this_company");

      if (invite.kind === "CLIENT_UPGRADE") {
        await tx.company.update({ where: { id: invite.companyId }, data: { agencyEnabled: true } });
      } else {
        await tx.company.update({ where: { id: invite.companyId }, data: { dispatchEnabled: true } });
      }
      await tx.companyRelationship.create({
        data: {
          ownerCompanyId: invite.companyId,
          agencyCompanyId: invite.kind === "CLIENT_UPGRADE" ? invite.companyId : redeemingCompanyId,
          clientCompanyId: invite.kind === "CLIENT_UPGRADE" ? redeemingCompanyId : invite.companyId,
          status: "ACTIVE",
        },
      });
    }

    // 招待元側のフラグは上（既存のプロキシ作成時 or 上のnew-relationship分岐）
    // で立つが、受諾する側（redeemingCompanyId）は今まさに初めてこの方向の
    // 当事者になるので、その場でも同様に立てる。どちらが招待したかで
    // シフト作成の依頼主ピッカー等が使えたり使えなかったりするのはおかしい
    // — 繋がった時点で両方とも自分の役割としてすぐ機能すべき。
    await tx.company.update({
      where: { id: redeemingCompanyId },
      data: invite.kind === "CLIENT_UPGRADE" ? { dispatchEnabled: true } : { agencyEnabled: true },
    });

    await tx.inviteToken.update({
      where: { id: invite.id },
      data: { usedAt: new Date() },
    });

    return invite;
  });
}
