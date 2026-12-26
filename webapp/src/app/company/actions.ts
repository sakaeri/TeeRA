"use server";

import { cancelFutureShiftsOf, listFutureShifts } from "@/lib/domain/futureShifts";
import { normalizeRounding } from "@/lib/timeRounding";

import { normalizeAllowedRequestDesire } from "@/lib/requestDesire";

import { normalizeClosingDay } from "@/lib/closingPeriod";
import { revalidatePath } from "next/cache";
import { listAllowances, listShiftAllowances } from "@/lib/domain/allowances";
import type { NoteAttachmentInput } from "@/lib/noteAttachments";
import { requireCompanyAdminOrEditor } from "@/lib/auth/session";
import {
  canManage,
  canManageAny,
  canManageCompanySettings,
  canManageShifts,
  canManageTeamRoles,
  isCompanyScopeAdmin,
} from "@/lib/auth/permissions";
import { isClientSiteShiftOf } from "@/lib/domain/shifts";
import {
  createCompanyAnnouncement,
  updateCompanyAnnouncement,
  deleteCompanyAnnouncement,
  ANNOUNCEMENT_AUDIENCES,
  type AnnouncementAudience,
} from "@/lib/domain/companyAnnouncements";
import { getWorkReportDetail } from "@/lib/domain/workReports";
import { listClients } from "@/lib/domain/relationships";
import { prisma } from "@/lib/prisma";
import { joinPersonName, type PersonNameInput } from "@/lib/personName";
import { attachPrivateFile } from "@/lib/domain/privateFiles";
import { assertTeamsOwnedByCompany, assertUserInCompany } from "@/lib/domain/ownership";
import {
  inviteStaff,
  inviteTeamManager,
  createProxyStaff,
  deleteStaff,
  inviteProxyUpgrade,
  getStaffMonthDetail,
  addStaffNote,
  deleteStaffNote,
  setStaffNoteTitle,
  updateMembershipIdDocument,
  updateMembershipBankInfo,
  updateStaffAgencyTag,
  canCompanyEditStaffName,
  updateStaffProfile,
  updateStaffAddressPhone,
} from "@/lib/domain/roster";
import { setHireDate, grantPaidLeave, adjustPaidLeaveBalance, skipPaidLeaveGrant } from "@/lib/domain/paidLeave";
import { earliestAllowedMonth, isBeforeCutoff } from "@/lib/date";
import { updateReportApprovalTiming, updateInvoiceClosingDay,
  updateBillingRounding,
  activateAgencyModuleWithProxyClient,
  activateDispatchModuleWithProxyAgency,
  addRealClient,
  addRealAgency,
  inviteRelationshipUpgrade,
  getClientMonthDetail,
  addRelationshipNote,
  deleteRelationshipNote,
  setRelationshipNoteTitle,
  deleteCompanyRelationship,
  assertRelationshipParty,
  unplaceStaff,
  updateRelationshipWorkplaceInfo,
  updateClientAddressPhone,
  setRelationshipStatus,
  updateProxyName,
} from "@/lib/domain/relationships";
import {
  createTeam,
  renameTeam,
  updateTeamNotificationEmail,
  setTeamMemberRole,
  setMemberCanWorkShifts,
  removeCompanyMemberRole,
  promoteStaffToCompanyAdmin,
  setStaffPlainTeamMemberships,
  setClientTeams,
  getStaffTeamIds,
  getClientTeamIds,
} from "@/lib/domain/teams";

function absoluteInviteUrl(token: string) {
  const base = process.env.NEXTAUTH_URL ?? "http://localhost:3000";
  return `${base}/invite/${token}`;
}

export async function inviteStaffAction(
  teamId?: string,
  contractTemplateId?: string,
  contractStartDate?: string,
) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  if (!canManage(membership, teamId)) throw new Error("forbidden");
  await assertTeamsOwnedByCompany(membership.companyId, [teamId]);
  if (contractTemplateId) {
    await prisma.contractTemplate.findFirstOrThrow({ where: { id: contractTemplateId, companyId: membership.companyId } });
  }

  const invite = await inviteStaff({
    companyId: membership.companyId,
    createdByUserId: userId,
    teamId,
    contractTemplateId,
    contractStartDate: contractStartDate ? new Date(`${contractStartDate}T00:00:00.000Z`) : undefined,
  });
  revalidatePath("/company/roster");
  return absoluteInviteUrl(invite.token);
}

// 派遣会社（プロキシ）詳細パネルの「＋スタッフを招待」専用。招待を受諾した
// 時点で、自社スタッフとしてではなくこの派遣会社タグ付き（表示用）として
// 登録される。
export async function inviteAgencyTaggedStaffAction(viaAgencyRelationshipId: string) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");

  const rel = await prisma.companyRelationship.findUnique({ where: { id: viaAgencyRelationshipId } });
  if (!rel || rel.clientCompanyId !== membership.companyId || rel.agencyCompanyId) {
    throw new Error("forbidden");
  }

  const invite = await inviteStaff({
    companyId: membership.companyId,
    createdByUserId: userId,
    viaAgencyRelationshipId,
  });
  revalidatePath("/company/roster");
  return absoluteInviteUrl(invite.token);
}

export async function createProxyStaffAction(input: PersonNameInput, teamId?: string) {
  const name = joinPersonName(input);
  if (!name) throw new Error("invalid_name");
  const { userId, membership } = await requireCompanyAdminOrEditor();
  if (!canManage(membership, teamId)) throw new Error("forbidden");
  await assertTeamsOwnedByCompany(membership.companyId, [teamId]);

  await createProxyStaff({
    companyId: membership.companyId,
    createdByUserId: userId,
    name,
    teamId,
  });
  revalidatePath("/company/roster");
}

// 仮アカウントの二重作成など、間違って作ってしまったスタッフ情報の削除。
// 本アカウント・稼働実績のある仮アカウントはdeleteStaff側で弾かれる。
export async function deleteStaffAction(staffUserId: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");

  try {
    await deleteStaff({ companyId: membership.companyId, staffUserId });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "unknown" };
  }
  revalidatePath("/company/roster");
  return { error: null };
}

// 仮アカウントを作れたチームマネージャーが、そのまま本登録にも進められる
// ように — createProxyStaffActionと同じ「その仮アカウントが所属する
// チームを管理しているか」で判定する（canManage(membership)だけだと
// teamId無し判定になり本部限定になってしまうため、チームIDを引いてから
// canManageAnyで判定する）。
export async function inviteProxyUpgradeAction(proxyUserId: string) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  const teamMemberships = await prisma.teamMembership.findMany({
    where: { userId: proxyUserId, team: { companyId: membership.companyId } },
  });
  if (!canManageAny(membership, teamMemberships.map((tm) => tm.teamId))) throw new Error("forbidden");

  const invite = await inviteProxyUpgrade({
    proxyUserId,
    companyId: membership.companyId,
    createdByUserId: userId,
  });
  return absoluteInviteUrl(invite.token);
}

export async function addClientAction(proxyName: string, teamId?: string, reportApprovalTiming: "EACH" | "MONTHLY" = "EACH") {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  if (teamId) await assertTeamOwnedByCompany(teamId, membership.companyId);

  const company = await prisma.company.findUniqueOrThrow({
    where: { id: membership.companyId },
  });
  if (!company.agencyEnabled) {
    await activateAgencyModuleWithProxyClient({
      companyId: membership.companyId,
      proxyName,
      teamId,
      reportApprovalTiming,
    });
  } else {
    await addRealClient({ companyId: membership.companyId, proxyName, teamId, reportApprovalTiming });
  }
  revalidatePath("/company/roster");
}

export async function addAgencyAction(proxyName: string, teamId?: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  if (teamId) await assertTeamOwnedByCompany(teamId, membership.companyId);

  const company = await prisma.company.findUniqueOrThrow({
    where: { id: membership.companyId },
  });
  if (!company.dispatchEnabled) {
    await activateDispatchModuleWithProxyAgency({
      companyId: membership.companyId,
      proxyName,
      teamId,
    });
  } else {
    await addRealAgency({ companyId: membership.companyId, proxyName, teamId });
  }
  revalidatePath("/company/roster");
}

export async function inviteClientUpgradeAction(companyRelationshipId: string) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  await assertRelationshipParty(companyRelationshipId, membership.companyId);

  const invite = await inviteRelationshipUpgrade({
    companyRelationshipId,
    companyId: membership.companyId,
    createdByUserId: userId,
    kind: "CLIENT_UPGRADE",
  });
  return absoluteInviteUrl(invite.token);
}

export async function inviteAgencyUpgradeAction(companyRelationshipId: string) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  await assertRelationshipParty(companyRelationshipId, membership.companyId);

  const invite = await inviteRelationshipUpgrade({
    companyRelationshipId,
    companyId: membership.companyId,
    createdByUserId: userId,
    kind: "AGENCY_UPGRADE",
  });
  return absoluteInviteUrl(invite.token);
}

export async function inviteNewClientAction() {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");

  const invite = await inviteRelationshipUpgrade({
    companyId: membership.companyId,
    createdByUserId: userId,
    kind: "CLIENT_UPGRADE",
  });
  return absoluteInviteUrl(invite.token);
}

export async function inviteNewAgencyAction() {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");

  const invite = await inviteRelationshipUpgrade({
    companyId: membership.companyId,
    createdByUserId: userId,
    kind: "AGENCY_UPGRADE",
  });
  return absoluteInviteUrl(invite.token);
}

export async function createTeamAction(
  name: string,
  assignment?: { userId: string; role: "TEAM_MANAGER" | "TEAM_LEADER" },
) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  if (assignment) await assertUserInCompany(membership.companyId, assignment.userId);

  await createTeam({ companyId: membership.companyId, name, assignment, createdByUserId: userId });
  revalidatePath("/company/settings");
}

export async function updateTeamNameAction(teamId: string, name: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  await assertTeamOwnedByCompany(teamId, membership.companyId);

  await renameTeam(teamId, name);
  revalidatePath("/company/settings");
}

export async function updateTeamNotificationEmailAction(teamId: string, notificationEmail: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  await assertTeamOwnedByCompany(teamId, membership.companyId);

  await updateTeamNotificationEmail(teamId, notificationEmail);
  revalidatePath("/company/settings");
}

export async function setTeamMemberRoleAction(
  teamId: string,
  userId: string,
  role: "TEAM_MANAGER" | "TEAM_LEADER" | "TEAM_MEMBER",
) {
  const { userId: actorUserId, membership } = await requireCompanyAdminOrEditor();
  await assertCanManageTeamRoles(membership, teamId, actorUserId, userId);

  await setTeamMemberRole({ teamId, userId, role });
  revalidatePath("/company/settings");
}

// 設定＞チーム管理の「＋招待」（新しく招待する）専用 — 参加した瞬間から
// 指定した役職（マネージャー/リーダー）を持つ招待URLを発行する。
export async function inviteTeamManagerAction(teamId: string, teamRole: "TEAM_MANAGER" | "TEAM_LEADER") {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  if (!canManageTeamRoles(membership, teamId)) throw new Error("forbidden");
  await assertTeamOwnedByCompany(teamId, membership.companyId);

  const invite = await inviteTeamManager({
    companyId: membership.companyId,
    createdByUserId: userId,
    teamId,
    teamRole,
  });
  return absoluteInviteUrl(invite.token);
}

// 設定＞チーム管理の「＋招待」（既存スタッフから選ぶ）専用 — 招待URLを
// 発行し直さず、既に名簿にいるスタッフへその場で役職を付与する。
// 中身はsetTeamMemberRoleActionと同じだが、役職をマネージャー/リーダーに
// 限定する（設定画面からの「メンバーに戻す」操作と混同しないよう分ける）。
export async function promoteExistingStaffToTeamRoleAction(
  teamId: string,
  targetUserId: string,
  teamRole: "TEAM_MANAGER" | "TEAM_LEADER",
) {
  const { userId: actorUserId, membership } = await requireCompanyAdminOrEditor();
  await assertCanManageTeamRoles(membership, teamId, actorUserId, targetUserId);

  await setTeamMemberRole({ teamId, userId: targetUserId, role: teamRole });
  revalidatePath("/company/settings");
}

// スタッフ詳細＞編集パネル専用 — 一般所属（TEAM_MEMBER）としてのチーム
// 所属だけを一括で入れ替える。マネージャー/リーダーの役職には触れない
// （setStaffPlainTeamMembershipsのコメント参照）。
export async function setStaffTeamsAction(staffUserId: string, teamIds: string[]) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  await assertUserInCompany(membership.companyId, staffUserId);
  await assertTeamsOwnedByCompany(membership.companyId, teamIds);

  await setStaffPlainTeamMemberships({ companyId: membership.companyId, staffUserId, teamIds });
  revalidatePath("/company/roster");
}

// 依頼主/派遣会社詳細＞編集パネル専用 — その取引先が紐づくチームを一括で
// 入れ替える。
export async function setClientTeamsAction(companyRelationshipId: string, teamIds: string[]) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  await assertRelationshipAgencySide(companyRelationshipId, membership.companyId);
  await assertTeamsOwnedByCompany(membership.companyId, teamIds);

  await setClientTeams({ companyId: membership.companyId, companyRelationshipId, teamIds });
  revalidatePath("/company/roster");
  revalidatePath("/company/settings");
  revalidatePath("/company/calendar");
}

// 取引先/派遣会社情報の削除 — 間違えて仮アカウントを二重作成してしまった
// 場合の取り消し用（deleteStaffActionと同じ考え方）。本アカウント連携済み・
// 稼働実績のある関係はdeleteCompanyRelationship側で弾かれる。
export async function deleteCompanyRelationshipAction(companyRelationshipId: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");

  try {
    await deleteCompanyRelationship({ companyId: membership.companyId, companyRelationshipId });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "unknown" };
  }
  revalidatePath("/company/roster");
  return { error: null };
}

// 仮アカウントの名称変更 — 入力ミス・社名変更に対応するため。本アカウント
// 連携済みになった後はupdateProxyName側でnot_a_proxyとして弾かれる
// （その場合は相手企業自身のCompany.name編集に誘導すべき）。
export async function updateProxyNameAction(companyRelationshipId: string, proxyName: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  if (!proxyName.trim()) throw new Error("invalid_name");

  try {
    await updateProxyName({ companyId: membership.companyId, companyRelationshipId, proxyName });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "unknown" };
  }
  revalidatePath("/company/roster");
  return { error: null };
}

// 配属解除（出禁）— 関係の当事者であれば双方向どちらからでも操作できる。
// 単価設定・チーム紐付けは引き続き派遣会社側限定（assertRelationshipAgencySide）
// のまま。関係の削除は引き続きオーナー（deleteCompanyRelationship側の
// ownerCompanyIdチェック）限定のまま。
export async function unplaceStaffAction(companyRelationshipId: string, staffUserId: string, cancelFutureShifts = false) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  await assertRelationshipParty(companyRelationshipId, membership.companyId);

  await unplaceStaff({ companyRelationshipId, staffUserId });
  if (cancelFutureShifts) {
    await cancelFutureShiftsOf({ membership, actorUserId: userId, staffUserId, companyRelationshipId });
    revalidatePath("/company/calendar");
  }
  revalidatePath("/company/roster");
}

// 契約の終了・配属解除の確認画面用：このスタッフの、この先の予定
export async function listFutureShiftsAction(params: { staffUserId: string; companyRelationshipId?: string; endingContractId?: string }) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (params.companyRelationshipId) await assertRelationshipParty(params.companyRelationshipId, membership.companyId);
  const { own, others } = await listFutureShifts({ membership, ...params });
  return { dates: own.map((s) => s.date.toISOString().slice(0, 10)), othersCount: others };
}

// 取引先/派遣会社との連携を終了・再開する — 削除と違い、稼働実績があって
// も使える（実績は残したまま、以後のシフト作成・求人経由の配属・スタッフ
// 側の契約書ページなどでこの関係を対象外にするだけ）。配属解除と同じく、
// 関係の当事者であれば双方向どちらからでも操作できる。
export async function setRelationshipStatusAction(
  companyRelationshipId: string,
  status: "ACTIVE" | "INACTIVE",
) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  await assertRelationshipParty(companyRelationshipId, membership.companyId);

  await setRelationshipStatus({ companyRelationshipId, status });
  revalidatePath("/company/roster");
}

export async function updateCompanyNameAction(name: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  if (!name.trim()) throw new Error("invalid_name");

  await prisma.company.update({
    where: { id: membership.companyId },
    data: { name: name.trim() },
  });
  revalidatePath("/company/settings");
  revalidatePath("/company");
}

export async function updateCompanyInvoiceRegistrationNumberAction(number: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");

  await prisma.company.update({
    where: { id: membership.companyId },
    data: { invoiceRegistrationNumber: number.trim() || null },
  });
  revalidatePath("/company/settings");
}

export async function updateCompanyAddressAction(address: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");

  await prisma.company.update({
    where: { id: membership.companyId },
    data: { address: address.trim() || null },
  });
  revalidatePath("/company/settings");
}

export async function updateCompanyPhoneNumberAction(phoneNumber: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");

  await prisma.company.update({
    where: { id: membership.companyId },
    data: { phoneNumber: phoneNumber.trim() || null },
  });
  revalidatePath("/company/settings");
}

export async function updateCompanyNotificationEmailAction(notificationEmail: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");

  await prisma.company.update({
    where: { id: membership.companyId },
    data: { notificationEmail: notificationEmail.trim() || null },
  });
  revalidatePath("/company/settings");
}

// 業務報告のまとめメールを送る時刻（日本時間の時、0〜23）
export async function updateCompanyWorkReportDigestHourAction(hour: number) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new Error("invalid_hour");
  await prisma.company.update({ where: { id: membership.companyId }, data: { workReportDigestHour: hour } });
  revalidatePath("/company/settings");
}

// 給料の締め日（給料明細・業務委託スタッフの請求書の対象期間）。nullは末日締め。
export async function updateCompanyPayrollClosingDayAction(closingDay: number | null) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  await prisma.company.update({
    where: { id: membership.companyId },
    data: { payrollClosingDay: normalizeClosingDay(closingDay) },
  });
  revalidatePath("/company/settings");
  revalidatePath("/company/payroll");
}

// 時給の時間の丸め（1日の実働を◯分単位で切り捨て／四捨五入／切り上げ）。まだ発行していない下書きに反映される
export async function updateCompanyHourlyRoundingAction(minutes: number, mode: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  const r = normalizeRounding(minutes, mode);
  await prisma.company.update({ where: { id: membership.companyId }, data: { hourlyRoundingMinutes: r.minutes, hourlyRoundingMode: r.mode } });
  revalidatePath("/company/settings");
  revalidatePath("/company/payroll");
  revalidatePath("/company/invoices");
}

// 請求書の電子印（社印）。nullで削除。画像はブラウザ側で白背景を透過・縮小
// したPNGのdata URLで受け取る。
const MAX_SEAL_DATA_URL_LENGTH = 400_000;
export async function updateCompanySealAction(sealImageDataUrl: string | null) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  if (sealImageDataUrl !== null) {
    if (!sealImageDataUrl.startsWith("data:image/png;base64,")) throw new Error("invalid_image");
    if (sealImageDataUrl.length > MAX_SEAL_DATA_URL_LENGTH) throw new Error("image_too_large");
  }

  await prisma.company.update({
    where: { id: membership.companyId },
    data: { sealImageDataUrl },
  });
  revalidatePath("/company/settings");
}

// 電子印の濃さ（薄め/標準/濃いめ）
const SEAL_OPACITY_CHOICES = [30, 45, 70];
export async function updateCompanySealOpacityAction(sealOpacity: number) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  if (!SEAL_OPACITY_CHOICES.includes(sealOpacity)) throw new Error("invalid_opacity");

  await prisma.company.update({ where: { id: membership.companyId }, data: { sealOpacity } });
  revalidatePath("/company/settings");
}

// 兼務フラグの切り替え（管理者/編集者が自分もシフトに入って稼働するか）。
export async function setMemberCanWorkShiftsAction(targetUserId: string, canWorkShifts: boolean) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");

  await setMemberCanWorkShifts({
    companyId: membership.companyId,
    userId: targetUserId,
    canWorkShifts,
  });
  revalidatePath("/company/settings");
}

// 本部メンバーの権限を外し、一般スタッフに戻す（会社からは削除しない）。
// 本部管理者が0人になる操作はdomain層で拒否される。
export async function removeCompanyMemberRoleAction(targetUserId: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");

  try {
    await removeCompanyMemberRole({ companyId: membership.companyId, userId: targetUserId });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "unknown" };
  }
  revalidatePath("/company/settings");
  return { error: null };
}

// 既に所属しているスタッフを本部管理者に格上げする
export async function promoteStaffToCompanyAdminAction(targetUserId: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");

  await promoteStaffToCompanyAdmin({ companyId: membership.companyId, userId: targetUserId });
  revalidatePath("/company/settings");
}

export async function inviteCompanyAdminAction(role: "COMPANY_ADMIN" | "COMPANY_EDITOR") {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");

  const { createInvite } = await import("@/lib/domain/invites");
  const invite = await createInvite({
    kind: "COMPANY_ADMIN_TRANSFER",
    companyId: membership.companyId,
    createdByUserId: userId,
    targetRole: role,
  });
  return absoluteInviteUrl(invite.token);
}

// 稼働履歴だけでなく口座情報・本人確認書類・給与額まで含む詳細なので、
// リーダーは対象外（canManageAny＝canManage基準。チーム作成・シフト権限の
// canManageShiftsとは別 — リーダーは給与・契約書は閲覧も含めて一切触れない
// という決定事項どおり）。マネージャーは自チームのスタッフのみ。
export async function getStaffMonthDetailAction(userId: string, year: number, month: number) {
  const { membership } = await requireCompanyAdminOrEditor();
  const staffTeamIds = await getStaffTeamIds(userId);
  if (!canManageAny(membership, staffTeamIds)) throw new Error("forbidden");
  const company = await prisma.company.findUniqueOrThrow({
    where: { id: membership.companyId },
    select: { planTier: true },
  });
  const historyCutoff = earliestAllowedMonth(company.planTier);
  if (isBeforeCutoff(year, month, historyCutoff)) throw new Error("plan_history_limit");
  const detail = await getStaffMonthDetail({ companyId: membership.companyId, userId, year, month });
  // 個別のお知らせを送れるのは本部（チームのマネージャーは自分のチームあてだけ）
  return { ...detail, historyCutoff, canSendNotice: isCompanyScopeAdmin(membership) };
}

async function assertMembershipOwnedByCompany(membershipId: string, companyId: string) {
  const target = await prisma.companyMembership.findFirstOrThrow({ where: { id: membershipId, companyId } });
  return target;
}

async function assertTeamOwnedByCompany(teamId: string, companyId: string) {
  const team = await prisma.team.findFirstOrThrow({ where: { id: teamId, companyId } });
  return team;
}

// チームのマネージャー/リーダーの変更。本部は全チーム・誰でも。マネージャーは
// 自分のチームの、既にそのチームに所属している人だけ（他チームの人を引き込め
// ないように）。自分自身の役職は変えられない（自分で権限を外して戻せなくなる
// のを防ぐ）。
async function assertCanManageTeamRoles(
  membership: Awaited<ReturnType<typeof requireCompanyAdminOrEditor>>["membership"],
  teamId: string,
  actorUserId: string,
  targetUserId: string,
) {
  if (!canManageTeamRoles(membership, teamId)) throw new Error("forbidden");
  await assertTeamOwnedByCompany(teamId, membership.companyId);
  await assertUserInCompany(membership.companyId, targetUserId);
  if (canManageCompanySettings(membership)) return;
  if (targetUserId === actorUserId) throw new Error("forbidden");
  const targetInTeam = await prisma.teamMembership.findFirst({ where: { teamId, userId: targetUserId } });
  if (!targetInTeam) throw new Error("forbidden");
}

export async function addStaffNoteAction(
  membershipId: string,
  content: string,
  attachments: NoteAttachmentInput[] = [],
  title: string | null = null,
) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  await assertMembershipOwnedByCompany(membershipId, membership.companyId);
  await addStaffNote({ membershipId, authorUserId: userId, content, title, attachments });
  revalidatePath("/company/roster");
}

// メモのタイトルだけを付け直す（同じタイトルの塊にまとめる／外す）
export async function setStaffNoteTitleAction(noteId: string, title: string | null) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  const note = await prisma.staffNote.findFirstOrThrow({ where: { id: noteId }, include: { membership: true } });
  if (note.membership.companyId !== membership.companyId) throw new Error("forbidden");
  await setStaffNoteTitle(noteId, title);
  revalidatePath("/company/roster");
}

export async function deleteStaffNoteAction(noteId: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  const note = await prisma.staffNote.findFirstOrThrow({
    where: { id: noteId },
    include: { membership: true },
  });
  if (note.membership.companyId !== membership.companyId) throw new Error("forbidden");
  await deleteStaffNote(noteId);
  revalidatePath("/company/roster");
}

export async function updateStaffProfileAction(membershipId: string, input: PersonNameInput) {
  const name = joinPersonName(input);
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  if (!name) throw new Error("invalid_name");
  const target = await assertMembershipOwnedByCompany(membershipId, membership.companyId);

  if (!(await canCompanyEditStaffName(target.userId, membership.companyId))) throw new Error("forbidden");
  await updateStaffProfile({ userId: target.userId, name });
  revalidatePath("/company/roster");
}

// 社内メモ欄の先頭の特別枠（住所・電話番号）を本部側から編集する。
export async function updateStaffAddressPhoneAction(
  membershipId: string,
  input: { address: string; phoneNumber: string },
) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  const target = await assertMembershipOwnedByCompany(membershipId, membership.companyId);

  await updateStaffAddressPhone({
    userId: target.userId,
    membershipId,
    authorUserId: userId,
    address: input.address,
    phoneNumber: input.phoneNumber,
  });
  revalidatePath("/company/roster");
}

export async function updateStaffIdDocumentAction(membershipId: string, side: "front" | "back", url: string) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  const target = await assertMembershipOwnedByCompany(membershipId, membership.companyId);
  await attachPrivateFile({ url, userId, companyId: membership.companyId, subjectUserId: target.userId });
  await updateMembershipIdDocument({ membershipId, side, url });
  revalidatePath("/company/roster");
}

export async function updateStaffBankInfoAction(
  membershipId: string,
  input: { bankName: string; branchName: string; accountType: string; accountNumber: string; accountHolderName: string },
) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  await assertMembershipOwnedByCompany(membershipId, membership.companyId);
  await updateMembershipBankInfo({ membershipId, ...input });
  revalidatePath("/company/roster");
}

// TeeRAを使っていない（実体のない）派遣会社からこのスタッフが来ている、
// という表示用ラベルの設定/解除。実体のある（本物の）派遣会社は既に
// 配属(StaffPlacement)という別の仕組みがあるため、ここで選べるのは
// プロキシ（agencyCompanyIdが無い）の関係に限定する。
export async function updateStaffAgencyTagAction(membershipId: string, viaAgencyRelationshipId: string | null) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  await assertMembershipOwnedByCompany(membershipId, membership.companyId);
  if (viaAgencyRelationshipId) {
    const rel = await prisma.companyRelationship.findUnique({ where: { id: viaAgencyRelationshipId } });
    if (!rel || rel.clientCompanyId !== membership.companyId || rel.agencyCompanyId) {
      throw new Error("forbidden");
    }
  }
  await updateStaffAgencyTag({ membershipId, viaAgencyRelationshipId });
  revalidatePath("/company/roster");
}

// スタッフが出せるシフト希望の種類（出勤希望と休み希望／出勤希望だけ／休み希望だけ）を会社が決める
export async function setStaffAllowedRequestDesireAction(membershipId: string, value: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  await assertMembershipOwnedByCompany(membershipId, membership.companyId);
  await prisma.companyMembership.update({
    where: { id: membershipId },
    data: { allowedRequestDesire: normalizeAllowedRequestDesire(value) },
  });
  revalidatePath("/company/roster");
  revalidatePath("/staff");
}

export async function setStaffHireDateAction(membershipId: string, hireDate: string | null) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  await assertMembershipOwnedByCompany(membershipId, membership.companyId);
  await setHireDate(membershipId, hireDate ? new Date(`${hireDate}T00:00:00.000Z`) : null);
  revalidatePath("/company/roster");
  revalidatePath("/company");
}

export async function grantStaffPaidLeaveAction(
  membershipId: string,
  days: number,
  nextGrantDate: string | null,
  note?: string,
) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  await assertMembershipOwnedByCompany(membershipId, membership.companyId);
  await grantPaidLeave({
    membershipId,
    days,
    nextGrantDate: nextGrantDate ? new Date(`${nextGrantDate}T00:00:00.000Z`) : null,
    createdByUserId: userId,
    note,
  });
  revalidatePath("/company/roster");
  revalidatePath("/company");
}

export async function adjustStaffPaidLeaveBalanceAction(membershipId: string, delta: number, note?: string, lastDay?: string) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  await assertMembershipOwnedByCompany(membershipId, membership.companyId);
  // lastDay は最後に使える日。保存するのは「使えなくなる日」＝その翌日
  const expiresOn = lastDay ? new Date(new Date(`${lastDay}T00:00:00.000Z`).getTime() + 86400_000) : null;
  await adjustPaidLeaveBalance({ membershipId, delta, createdByUserId: userId, note, expiresOn });
  revalidatePath("/company/roster");
}

// ダッシュボードの「有給付与」アラートの「付与しない」ボタン用 — 今回は
// 見送り、次回予定日を1年後に更新するだけ（残日数は変えない）。
export async function skipStaffPaidLeaveGrantAction(membershipId: string) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  await assertMembershipOwnedByCompany(membershipId, membership.companyId);
  await skipPaidLeaveGrant({ membershipId, createdByUserId: userId });
  revalidatePath("/company/roster");
  revalidatePath("/company");
}

export async function getClientMonthDetailAction(companyRelationshipId: string, year: number, month: number) {
  const { membership } = await requireCompanyAdminOrEditor();
  const clientTeamIds = await getClientTeamIds(companyRelationshipId);
  if (!canManageAny(membership, clientTeamIds)) throw new Error("forbidden");
  const company = await prisma.company.findUniqueOrThrow({
    where: { id: membership.companyId },
    select: { planTier: true },
  });
  const historyCutoff = earliestAllowedMonth(company.planTier);
  if (isBeforeCutoff(year, month, historyCutoff)) throw new Error("plan_history_limit");
  const detail = await getClientMonthDetail({ companyId: membership.companyId, companyRelationshipId, year, month });
  return { ...detail, historyCutoff };
}

// 単価設定・チーム紐付けは「請求する側＝派遣会社(agencyCompanyId)」限定。
// ownerCompanyId（＝関係のレコードを最初に作った側）とは限らない —
// 依頼主が先に相手を登録した場合はownerCompanyIdが依頼主側になるが、
// それでも単価を設定すべきなのは常に派遣会社側であるべきなので、
// agencyCompanyIdで見る。
async function assertRelationshipAgencySide(companyRelationshipId: string, companyId: string) {
  const target = await prisma.companyRelationship.findFirstOrThrow({
    where: { id: companyRelationshipId, agencyCompanyId: companyId },
  });
  return target;
}

// 社内メモ: 相手企業とは共有しない自社内の記録（domain層のlistRelationshipNotes/
// addRelationshipNote/deleteRelationshipNoteが自社のメモしか扱わないよう
// 絞り込んでいる）。visibleToStaff=trueにすると、配属されているスタッフ
// 本人にも見えるようになる（旧「配属先情報」を統合）。関係の当事者であれば
// 双方向どちらからでも書き込める。
export async function addRelationshipNoteAction(
  companyRelationshipId: string,
  content: string,
  visibleToStaff: boolean,
  attachments: NoteAttachmentInput[] = [],
  title: string | null = null,
) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  await assertRelationshipParty(companyRelationshipId, membership.companyId);
  await addRelationshipNote({
    companyRelationshipId,
    companyId: membership.companyId,
    authorUserId: userId,
    content,
    visibleToStaff,
    title,
    attachments,
  });
  revalidatePath("/company/roster");
}

export async function setRelationshipNoteTitleAction(noteId: string, title: string | null) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  await setRelationshipNoteTitle(noteId, membership.companyId, title);
  revalidatePath("/company/roster");
}

export async function deleteRelationshipNoteAction(noteId: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  await deleteRelationshipNote(noteId, membership.companyId);
  revalidatePath("/company/roster");
}

// 配属先情報の固定フォーム（勤務地・緊急連絡先）— 社内メモとは別軸で、
// 配属されているスタッフ本人の「業務単価」勤務先詳細に表示される。編集
// できるのは常に派遣元（agencyCompanyId）側のみ（単価設定と同じ考え方 —
// 依頼主側から書き換えられると困る）。
export async function updateRelationshipWorkplaceInfoAction(
  companyRelationshipId: string,
  workLocation: string,
  emergencyContact: string,
) {
  const { membership } = await requireCompanyAdminOrEditor();
  const clientTeamIds = await getClientTeamIds(companyRelationshipId);
  if (!canManageAny(membership, clientTeamIds)) throw new Error("forbidden");
  await assertRelationshipAgencySide(companyRelationshipId, membership.companyId);
  await updateRelationshipWorkplaceInfo({ companyRelationshipId, workLocation, emergencyContact });
  revalidatePath("/company/roster");
}

// 社内メモ欄の先頭の特別枠（住所・電話番号）— 社内メモ本体（addRelationshipNoteAction）
// と同じ権限（関係の当事者であれば双方向どちらからでも編集できる）。
export async function updateClientAddressPhoneAction(
  companyRelationshipId: string,
  input: { address: string; phoneNumber: string },
) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  await assertRelationshipParty(companyRelationshipId, membership.companyId);
  await updateClientAddressPhone({
    companyRelationshipId,
    companyId: membership.companyId,
    authorUserId: userId,
    address: input.address,
    phoneNumber: input.phoneNumber,
  });
  revalidatePath("/company/roster");
}

// 稼働履歴・カレンダーから開く業務報告の詳細。シフトを管理できる人なら見られる
// （給与額などは含まないため、カレンダーと同じcanManageShifts基準）。
export async function getWorkReportDetailAction(shiftId: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  const shift = await prisma.shift.findUniqueOrThrow({
    where: { id: shiftId },
    select: { companyId: true, teamId: true, source: true, companyRelationshipId: true, staffUserId: true, companyRelationship: { select: { clientCompanyId: true } } },
  });
  // 派遣会社が自社（依頼主）の現場に入れたシフトも、カレンダーから開ける（依頼主は業務報告の承認もする）
  const allowed =
    shift.companyId === membership.companyId
      ? canManageShifts(membership, shift.teamId)
      : isClientSiteShiftOf(shift, membership.companyId) && isCompanyScopeAdmin(membership);
  if (!allowed) throw new Error("forbidden");
  const detail = await getWorkReportDetail(shiftId, membership.companyId);
  // 未承認ならこの画面から承認・修正できるようにする（時間・勤務先を直すときの勤務先の選択肢も渡す）
  const ownShift = detail.shiftCompanyId === membership.companyId;
  const workplaceOptions =
    ownShift && (detail.approvalStatus === "PENDING" || (detail.staffIsProxy && detail.approvalStatus !== "APPROVED"))
      ? (await listClients(membership.companyId)).map((c) => ({ id: c.id, name: c.clientCompany?.name ?? c.proxyName ?? "(名称未設定)" }))
      : [];
  // 勤務に付けた手当と、付ける手当の候補（自社のシフトだけ）
  const allowances = ownShift ? ((await listShiftAllowances([shiftId])).get(shiftId) ?? []) : [];
  const allowanceOptions = ownShift ? await listAllowances(membership.companyId) : [];
  // 手当の候補は、この勤務の勤務先・スタッフで使えるものを上に出す
  const allowanceContext = { companyRelationshipId: shift.companyRelationshipId, staffUserId: shift.staffUserId };
  return { ...detail, workplaceOptions, workplaceLocked: detail.fromOrder || !ownShift, ownShift, allowances, allowanceOptions, allowanceContext };
}

// 会社からスタッフへのお知らせ。本部はどの宛先にも出せる。チームのマネージャーは
// 自分のチーム宛て（TEAMS）だけ出せて、直す・消すのもそのお知らせだけ。
async function assertCanPostAnnouncement(audience: AnnouncementAudience, teamIds: string[]) {
  const ctx = await requireCompanyAdminOrEditor();
  const { membership } = ctx;
  if (isCompanyScopeAdmin(membership)) return ctx;
  if (audience !== "TEAMS" || teamIds.length === 0 || !teamIds.every((id) => canManage(membership, id))) {
    throw new Error("forbidden");
  }
  return ctx;
}

export async function createCompanyAnnouncementAction(input: {
  title: string;
  body: string;
  audience: AnnouncementAudience;
  teamIds: string[];
  staffUserIds: string[];
  attachments: NoteAttachmentInput[];
  pinned?: boolean;
}) {
  // 「管理者だけ」は管理メモに移したので、お知らせとしては出さない（間違って全スタッフに出さないよう止める）
  if (input.audience === "MANAGERS") throw new Error("managers_use_manager_notes");
  const audience = ANNOUNCEMENT_AUDIENCES.includes(input.audience) ? input.audience : "ALL";
  const teamIds = Array.isArray(input.teamIds) ? input.teamIds.map(String) : [];
  const staffUserIds = Array.isArray(input.staffUserIds) ? input.staffUserIds.map(String) : [];
  const { userId, membership } = await assertCanPostAnnouncement(audience, teamIds);
  if (audience === "TEAMS") {
    const count = await prisma.team.count({ where: { id: { in: teamIds }, companyId: membership.companyId } });
    if (count !== teamIds.length || count === 0) throw new Error("invalid_team");
  }
  const result = await createCompanyAnnouncement({
    companyId: membership.companyId,
    audience,
    teamIds,
    staffUserIds,
    title: String(input.title ?? ""),
    body: String(input.body ?? ""),
    attachments: Array.isArray(input.attachments) ? input.attachments : [],
    createdByUserId: userId,
    pinned: input.pinned === true,
  });
  revalidatePath("/company");
  return { recipientCount: result.recipientCount };
}

async function assertCanEditAnnouncement(announcementId: string) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  const announcement = await prisma.companyAnnouncement.findFirstOrThrow({
    where: { id: announcementId, companyId: membership.companyId },
  });
  await assertCanPostAnnouncement(announcement.audience as AnnouncementAudience, (announcement.teamIds as string[]) ?? []);
  return { userId, membership };
}

export async function updateCompanyAnnouncementAction(
  announcementId: string,
  input: { title: string; body: string; attachments: NoteAttachmentInput[]; pinned?: boolean },
) {
  const { userId, membership } = await assertCanEditAnnouncement(announcementId);
  await updateCompanyAnnouncement({
    userId,
    companyId: membership.companyId,
    announcementId,
    title: String(input.title ?? ""),
    body: String(input.body ?? ""),
    attachments: Array.isArray(input.attachments) ? input.attachments : [],
    pinned: typeof input.pinned === "boolean" ? input.pinned : undefined,
  });
  revalidatePath("/company");
}

export async function deleteCompanyAnnouncementAction(announcementId: string) {
  const { membership } = await assertCanEditAnnouncement(announcementId);
  await deleteCompanyAnnouncement(membership.companyId, announcementId);
  revalidatePath("/company");
}

// 業務報告の承認のタイミング（その都度／月末にまとめて）を変える
export async function updateInvoiceClosingDayAction(companyRelationshipId: string, closingDay: number | null) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  await updateInvoiceClosingDay({ companyId: membership.companyId, companyRelationshipId, closingDay });
  revalidatePath("/company/roster");
  revalidatePath("/company/invoices");
}

// 依頼主への請求書の時給の時間の丸め（null＝会社の給与と同じ）
export async function updateBillingRoundingAction(companyRelationshipId: string, rounding: { minutes: number; mode: string } | null) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  await updateBillingRounding({ companyId: membership.companyId, companyRelationshipId, rounding });
  revalidatePath("/company/roster");
  revalidatePath("/company/invoices");
}

export async function updateReportApprovalTimingAction(companyRelationshipId: string, timing: "EACH" | "MONTHLY") {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  await updateReportApprovalTiming({ companyId: membership.companyId, companyRelationshipId, timing });
  revalidatePath("/company/roster");
  revalidatePath("/company");
}

// ホームの「はじめに」を✕で消す（会社ごと。もう出さない）
export async function hideStartGuideAction() {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!canManageCompanySettings(membership)) throw new Error("forbidden");
  await prisma.company.update({ where: { id: membership.companyId }, data: { startGuideHiddenAt: new Date() } });
  revalidatePath("/company");
}
