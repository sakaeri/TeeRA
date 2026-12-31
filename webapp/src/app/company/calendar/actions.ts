"use server";

import { timeRangeLabel } from "@/lib/timeRangeLabel";
import { revalidatePath } from "next/cache";
import { moveShiftAllowances, setShiftAllowances, type ShiftAllowanceInput } from "@/lib/domain/allowances";
import { requireCompanyAdminOrEditor, type ActiveMembership } from "@/lib/auth/session";
import { canManageShifts, isCompanyScopeAdmin } from "@/lib/auth/permissions";
import { prisma } from "@/lib/prisma";
import { listPlacementRates } from "@/lib/domain/contracts";
import { assertClientOfCompany, assertTeamsOwnedByCompany, assertUserInCompany } from "@/lib/domain/ownership";
import { dismissPaidLeaveOnShiftDates } from "@/lib/domain/paidLeaveRequests";
import {
  createAssignedShift,
  findConflictingShifts,
  findPendingOffRequest,
  toConflictView,
  WORK_STARTED_REPORT,
  type ConflictView,
  cancelShift,
  dismissShiftRequest,
  updateShiftTime,
  isClientSiteShiftOf,
} from "@/lib/domain/shifts";
import {
  createPublicRecruitment,
  updateMaxEntries,
  closeRecruitment,
  deleteRecruitment,
  affordableMaxEntries,
  assignStaffToRecruitment,
  openRecruitmentToPublic,
  saveRecruitmentPublicDraft,
  addRecruitmentAnnouncement,
  deleteRecruitmentAnnouncement,
} from "@/lib/domain/recruitment";
import { getStaffTeamIds } from "@/lib/domain/teams";
import { previewShiftCancellation } from "@/lib/domain/cancellation";
import { deleteShiftCompletely, issuedDocumentsForShift, ShiftDeleteBlockedError } from "@/lib/domain/workReports";
import { todayJst } from "@/lib/date";
import {
  notifyAgencyOfClientCancellation,
  notifyStaffShiftReleased,
  notifyStaffShiftTimeChanged,
  notifyAgencyOfClientTimeChanges,
  notifyAgenciesOfClientOrder,
  notifyRecruitmentAnnouncement,
  notifyStaffWorkplaceChanged,
} from "@/lib/domain/emailNotifications";
import type { WageType } from "@/generated/prisma/enums";

export async function createAssignedShiftAction(input: {
  teamId?: string;
  staffUserId: string;
  dates: string[]; // YYYY-MM-DD, one or more
  startTime: string | null;
  endTime: string | null;
  isAllDay: boolean;
  isUndecided: boolean;
  note?: string;
  companyRelationshipId?: string;
  // 依頼主が、実体のある連携済み派遣会社の配属済みスタッフに直接シフトを
  // 作る場合のみセットされる。この場合作られるシフトの実体はその派遣会社
  // 側の通常のCLIENT-sourceシフトと同じもの（companyId=派遣会社）になる
  // ため、通常のcompanyRelationshipId（このcompany自身が依頼主にアサイン
  // する向き）とは別パラメータにしている。
  viaAgencyRelationshipId?: string;
  taskName?: string;
  overridesByDate?: Record<string, string[]>; // date -> conflicting shift ids to supersede, set once confirmed
  confirmedOffDates?: string[]; // dates where a pending 休み希望 has already been confirmed by the caller
  // 手当（帯同手当など）。作ったシフト全部に付ける（自社のシフトだけ）
  allowances?: ShiftAllowanceInput[];
}) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  if (!canManageShifts(membership, input.teamId)) throw new Error("forbidden");

  let shiftCompanyId = membership.companyId;
  let effectiveCompanyRelationshipId = input.companyRelationshipId;
  let effectiveTeamId = input.teamId;

  if (input.viaAgencyRelationshipId) {
    // 他社（派遣会社）名義でシフトを作る、会社をまたぐ操作のため、チーム
    // マネージャーではなく会社スコープの管理者/編集者に限定する。
    if (!isCompanyScopeAdmin(membership)) throw new Error("forbidden");
    const rel = await prisma.companyRelationship.findUnique({ where: { id: input.viaAgencyRelationshipId } });
    if (!rel || rel.clientCompanyId !== membership.companyId || !rel.agencyCompanyId || rel.status !== "ACTIVE") {
      throw new Error("forbidden");
    }
    const placement = await prisma.staffPlacement.findFirst({
      where: { staffUserId: input.staffUserId, companyRelationshipId: rel.id, active: true },
    });
    if (!placement) throw new Error("forbidden");
    shiftCompanyId = rel.agencyCompanyId;
    effectiveCompanyRelationshipId = rel.id;
    effectiveTeamId = undefined;
  } else {
    await assertUserInCompany(membership.companyId, input.staffUserId);
    await assertTeamsOwnedByCompany(membership.companyId, [input.teamId]);
    await assertClientOfCompany(membership.companyId, input.companyRelationshipId);
  }
  // 重なりの確認で「このシフトに入れ替わる」のは、これから作るシフトと同じ会社のものだけ
  // （依頼主が派遣会社の名義で作る時は、自社の現場のものだけ）
  const replaceScope = {
    companyId: shiftCompanyId,
    companyRelationshipId: input.viaAgencyRelationshipId ? effectiveCompanyRelationshipId : undefined,
  };

  const offRequestDates: string[] = [];
  const conflictsByDate: { date: string; conflicts: ConflictView[] }[] = [];
  const createdShiftIds: string[] = [];

  // 先に全部の日を確かめてから作る（何も書き込まない）。以前は1日ずつ作りながら確かめ、途中で
  // 重なり・休み希望が見つかると作った分のシフトを消して戻していたが、そのシフトで「対応済み」に
  // なったシフト希望などは戻らず、確認画面を閉じるとシフト希望が消えてしまっていた。
  for (const date of input.dates) {
    const day = new Date(`${date}T00:00:00.000Z`);
    if (!input.confirmedOffDates?.includes(date) && (await findPendingOffRequest(prisma, input.staffUserId, day))) {
      offRequestDates.push(date);
    }
    if (!input.overridesByDate?.[date]?.length) {
      const conflicts = await findConflictingShifts(prisma, {
        staffUserId: input.staffUserId,
        date: day,
        startTime: input.startTime,
        endTime: input.endTime,
        isAllDay: input.isAllDay,
        isUndecided: input.isUndecided,
      });
      if (conflicts.length > 0) conflictsByDate.push({ date, conflicts: conflicts.map((c) => toConflictView(c, replaceScope, new Date(`${date}T00:00:00.000Z`))) });
    }
  }
  if (offRequestDates.length > 0) return { status: "off_request" as const, offRequestDates };
  if (conflictsByDate.length > 0) return { status: "conflict" as const, conflictsByDate };

  for (const date of input.dates) {
    const result = await createAssignedShift({
      companyId: shiftCompanyId,
      teamId: effectiveTeamId,
      staffUserId: input.staffUserId,
      date: new Date(`${date}T00:00:00.000Z`),
      startTime: input.startTime,
      endTime: input.endTime,
      isAllDay: input.isAllDay,
      isUndecided: input.isUndecided,
      companyRelationshipId: effectiveCompanyRelationshipId,
      taskName: input.taskName,
      note: input.note,
      confirmedByUserId: userId,
      createdByCompanyId: membership.companyId,
      overrideShiftIds: input.overridesByDate?.[date],
      overrideOnlyRelationshipId: replaceScope.companyRelationshipId,
      confirmedDespiteOffRequest: input.confirmedOffDates?.includes(date),
    });
    if (result.status === "off_request") {
      offRequestDates.push(date);
    } else if (result.status === "conflict") {
      conflictsByDate.push({ date, conflicts: result.conflicts.map((c) => toConflictView(c, replaceScope, new Date(`${date}T00:00:00.000Z`))) });
    } else {
      createdShiftIds.push(result.shift.id);
    }
  }

  if (offRequestDates.length > 0 || conflictsByDate.length > 0) {
    // all-or-nothing across the whole date range: roll back this pass's
    // successes so a retry with confirmedOffDates/overridesByDate doesn't
    // double-create them.
    // （先に確かめているので、ここに来るのはその間に別の操作が割り込んだ時だけ）
    if (createdShiftIds.length > 0) {
      // 作った分で「対応済み」にしたシフト希望を、まだ対応していない状態に戻してからシフトを消す
      await prisma.shiftRequest.updateMany({
        where: { matchedShiftId: { in: createdShiftIds } },
        data: { status: "PENDING", matchedShiftId: null },
      });
      await prisma.shift.deleteMany({ where: { id: { in: createdShiftIds } } });
    }
    if (offRequestDates.length > 0) {
      return { status: "off_request" as const, offRequestDates };
    }
    return { status: "conflict" as const, conflictsByDate };
  }

  await dismissPaidLeaveOnShiftDates(shiftCompanyId, input.staffUserId, input.dates.map((d) => new Date(`${d}T00:00:00.000Z`)));

  if (shiftCompanyId === membership.companyId && Array.isArray(input.allowances) && input.allowances.length > 0) {
    for (const id of createdShiftIds) {
      await setShiftAllowances({ shiftId: id, items: input.allowances, actorUserId: userId });
    }
  }

  revalidatePath("/company/calendar");
  revalidatePath("/company");
  return { status: "created" as const, count: createdShiftIds.length };
}

// オーダーとして作成する — 無料なのでTee残高のチェックは不要（公開募集への
// 切り替え時にopenRecruitmentToPublicAction側でチェックする）。
export async function createPublicRecruitmentAction(input: {
  teamId?: string;
  title: string;
  jobDescription?: string;
  note?: string;
  dates: string[];
  startTime?: string;
  endTime?: string;
  isUndecided: boolean;
  maxEntries: number;
  maxEntriesByDate?: Record<string, number>;
  companyRelationshipId?: string;
}) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  if (!canManageShifts(membership, input.teamId)) throw new Error("forbidden");
  await assertTeamsOwnedByCompany(membership.companyId, [input.teamId]);

  await createPublicRecruitment({
    companyRelationshipId: input.companyRelationshipId || undefined,
    companyId: membership.companyId,
    teamId: input.teamId,
    title: input.title,
    jobDescription: input.jobDescription,
    note: input.note,
    dates: input.dates.map((d) => new Date(`${d}T00:00:00.000Z`)),
    startTime: input.startTime,
    endTime: input.endTime,
    isUndecided: input.isUndecided,
    maxEntries: input.maxEntries,
    maxEntriesByDate: input.maxEntriesByDate,
    createdByUserId: userId,
  });
  // 依頼主として出したオーダーなら、取引のある派遣会社に知らせる（取引が無ければ誰にも送らない）
  await notifyAgenciesOfClientOrder({
    clientCompanyId: membership.companyId,
    title: input.title,
    dates: input.dates.map((d) => new Date(`${d}T00:00:00.000Z`)),
  }).catch((err) => console.error("[notify] client order failed", err));
  revalidatePath("/company/calendar");
}

// 公開募集（所属していないTeeRA利用者への公開）は受け付けない。すでに公開中の募集は
// 日付が過ぎるまでそのまま残す（確定済みのシフト・Teeの精算は今まで通り）。
const PUBLIC_RECRUITMENT_DISABLED = true;

export async function openRecruitmentToPublicAction(input: {
  recruitmentId: string;
  remaining: number;
  hourlyWage: number;
  wageType: WageType;
  extraItems: { label: string; value: string }[];
}) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  const recruitment = await prisma.publicRecruitment.findUniqueOrThrow({ where: { id: input.recruitmentId } });
  // 募集IDだけで他社の募集を操作できないよう、自社の募集であることを必ず確認する。
  if (recruitment.companyId !== membership.companyId) throw new Error("forbidden");
  if (!canManageShifts(membership, recruitment.teamId)) throw new Error("forbidden");
  // 公開募集はやめた（自社スタッフを他社で働かせる窓口・知らない人のエントリーになるため）
  if (PUBLIC_RECRUITMENT_DISABLED) return { error: "public_disabled" };

  try {
    const affordable = await affordableMaxEntries(membership.companyId);
    if (input.remaining > affordable) {
      throw new Error("insufficient_tee_balance");
    }

    await openRecruitmentToPublic({
      recruitmentId: input.recruitmentId,
      hourlyWage: input.hourlyWage,
      wageType: input.wageType,
      extraItems: input.extraItems,
      updatedByUserId: userId,
    });
  } catch (error) {
    // Next.jsは本番ビルドでServer Actionから素通しで投げた例外のmessageを
    // 握りつぶしてしまう（assignStaffToRecruitmentActionのASSIGN_ERROR_LABEL
    // 参照のコメントと同じ理由）ため、ここで必ず捕まえて返す。Tee残高不足の
    // 事前チェックは通っていても、ほぼ同時に他の操作でTeeを使い切った場合は
    // postLedgerEntry側でも同じメッセージで弾かれる。
    return { error: error instanceof Error ? error.message : "unknown" };
  }
  revalidatePath("/company/calendar");
  return { error: null };
}

// 公開募集の内容だけ先に下書き保存する（visibility=ORDERのまま、Teeも動かさ
// ない）。管理者権限のチェックだけ行い、あとは中身をそのまま保存する。
export async function saveRecruitmentPublicDraftAction(input: {
  recruitmentId: string;
  hourlyWage?: number;
  wageType?: WageType;
  extraItems: { label: string; value: string }[];
}) {
  const { membership } = await requireCompanyAdminOrEditor();
  const recruitment = await prisma.publicRecruitment.findUniqueOrThrow({ where: { id: input.recruitmentId } });
  if (recruitment.companyId !== membership.companyId) throw new Error("forbidden");
  if (!canManageShifts(membership, recruitment.teamId)) throw new Error("forbidden");
  if (PUBLIC_RECRUITMENT_DISABLED) throw new Error("public_disabled");

  await saveRecruitmentPublicDraft(input);
  revalidatePath("/company/calendar");
}

export async function updateMaxEntriesAction(recruitmentId: string, newMaxEntries: number) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  // オーダー(visibility=ORDER)は無課金なのでTee残高の上限チェックは不要
  // （公開募集化済みのものだけ、上限を上げる分のTeeが払えるか確認する）。
  const recruitment = await prisma.publicRecruitment.findUniqueOrThrow({ where: { id: recruitmentId } });
  if (recruitment.companyId !== membership.companyId) throw new Error("forbidden");
  if (!canManageShifts(membership, recruitment.teamId)) throw new Error("forbidden");

  try {
    if (recruitment.visibility === "PUBLIC") {
      const affordable = await affordableMaxEntries(membership.companyId);
      if (newMaxEntries > affordable) {
        throw new Error("insufficient_tee_balance");
      }
    }

    await updateMaxEntries({ recruitmentId, newMaxEntries, updatedByUserId: userId });
  } catch (error) {
    // openRecruitmentToPublicActionと同じ理由（Next.jsが本番ビルドで素通しの
    // 例外messageを握りつぶすため）で、必ず捕まえて返す。
    return { error: error instanceof Error ? error.message : "unknown" };
  }
  revalidatePath("/company/calendar");
  return { error: null };
}

// まとめて締め切る（埋まった／いらなくなったオーダーの残りの枠の募集をやめる）。
// 決まっている人はそのまま。権限のない・他社の募集は数えずに飛ばす。
export async function closeRecruitmentsAction(recruitmentIds: string[]) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  const ids = [...new Set(recruitmentIds)].slice(0, 200);
  const recruitments = await prisma.publicRecruitment.findMany({ where: { id: { in: ids }, companyId: membership.companyId } });
  let closed = 0;
  try {
    for (const r of recruitments) {
      if (!canManageShifts(membership, r.teamId)) continue;
      const result = await closeRecruitment({ recruitmentId: r.id, updatedByUserId: userId });
      if (result.closed) closed++;
    }
  } catch (error) {
    revalidatePath("/company/calendar");
    return { error: error instanceof Error ? error.message : "unknown", closed };
  }
  revalidatePath("/company/calendar");
  return { error: null, closed };
}

// 削除（取り消し）する前に、派遣元のスタッフ分がキャンセル規定でどう扱われる
// かを見せるための確認用。取り消せない分・キャンセル料がかかる分を返す。
const DELETE_RECRUITMENT_ERROR_LABEL: Record<string, string> = {
  recruitment_in_past: "日付が過ぎた募集は削除できません。",
  already_clocked_in: "もう出勤している人がいるので削除できません。残りの枠をやめる時は「締め切る」を使ってください。",
  report_submitted: "出勤の報告が出ているので削除できません。残りの枠をやめる時は「締め切る」を使ってください。",
  forbidden: "権限がありません。",
};

export async function deleteRecruitmentAction(recruitmentId: string) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  const recruitment = await prisma.publicRecruitment.findUniqueOrThrow({ where: { id: recruitmentId } });
  if (recruitment.companyId !== membership.companyId) throw new Error("forbidden");
  if (!canManageShifts(membership, recruitment.teamId)) throw new Error("forbidden");

  try {
    const result = await deleteRecruitment({ recruitmentId, updatedByUserId: userId });
    for (const s of result.releasedOwnShifts) {
      await notifyStaffShiftReleased({
        staffUserId: s.staffUserId,
        companyId: s.companyId,
        date: s.date,
        workplaceName: s.companyRelationship?.clientCompany?.name ?? s.companyRelationship?.proxyName ?? null,
      }).catch((err) => console.error("[notify] shift released failed", err));
    }
    if (result.cancelledAgencyShifts.length > 0) {
      const company = await prisma.company.findUniqueOrThrow({ where: { id: membership.companyId } });
      await notifyAgencyOfClientCancellation({ clientName: company.name, impacts: result.cancelledAgencyShifts }).catch(
        (err) => console.error("[notify] client cancellation failed", err),
      );
    }
  } catch (error) {
    if (error instanceof Error) {
      return { status: "error" as const, reason: DELETE_RECRUITMENT_ERROR_LABEL[error.message] ?? "削除できませんでした。" };
    }
    throw error;
  }
  revalidatePath("/company/calendar");
  return { status: "ok" as const };
}

// 起こりうる失敗理由を日本語に変換する — Next.jsは本番ビルドでServer
// Actionから素通しで投げた例外のmessageを握りつぶしてしまうため
// （セキュリティ上の既定動作）、ここで必ず捕まえて{status:"error"}として
// 返す。これをせず投げっぱなしにすると、呼び出し元には理由の分からない
// 空の失敗表示しか届かない（本番でだけ再現していた「追加できませんでした」
// の原因）。
const ASSIGN_ERROR_LABEL: Record<string, string> = {
  recruitment_full: "満員になりました",
  recruitment_not_open: "募集が終了しています",
  recruitment_in_past: "日付が過ぎています",
  staff_not_in_company: "自社のスタッフではありません",
  forbidden: "権限がありません",
};

export async function assignStaffToRecruitmentAction(input: {
  recruitmentId: string;
  staffUserId: string;
  overrideShiftIds?: string[];
  confirmedDespiteOffRequest?: boolean;
}) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  const recruitment = await prisma.publicRecruitment.findUniqueOrThrow({ where: { id: input.recruitmentId } });
  if (!canManageShifts(membership, recruitment.teamId)) throw new Error("forbidden");

  try {
    const result = await assignStaffToRecruitment({
      recruitmentId: input.recruitmentId,
      staffUserId: input.staffUserId,
      assignerCompanyId: membership.companyId,
      assignedByUserId: userId,
      overrideShiftIds: input.overrideShiftIds,
      confirmedDespiteOffRequest: input.confirmedDespiteOffRequest,
    });
    if (result.status === "created") {
      await dismissPaidLeaveOnShiftDates(membership.companyId, input.staffUserId, [recruitment.date]);
      revalidatePath("/company/calendar");
      revalidatePath("/company");
      return { status: "created" as const };
    }
    // 他社のシフト・希望のことがあるので、画面で使う項目だけを返す
    if (result.status === "conflict") {
      return {
        status: "conflict" as const,
        conflicts: result.conflicts.map((c) => toConflictView(c, { companyId: membership.companyId }, recruitment.date)),
      };
    }
    return { status: "off_request" as const };
  } catch (error) {
    // 同じスタッフを重複して追加しようとした場合（一覧が更新される前に
    // 連続でボタンを押した等）はDBのユニーク制約違反になる。
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      return { status: "error" as const, reason: "既に追加されています" };
    }
    if (error instanceof Error) {
      return { status: "error" as const, reason: ASSIGN_ERROR_LABEL[error.message] ?? error.message };
    }
    throw error;
  }
}

// 解除の確認画面用。依頼主の現場のシフトなら、キャンセル規定から計算した
// キャンセル料の目安と、取り消し時のスタッフの扱いの既定値を返す。
export async function previewShiftCancellationAction(shiftId: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  const preview = await previewShiftCancellation(shiftId);
  if (preview.shift.companyId !== membership.companyId) throw new Error("forbidden");
  if (!canManageShifts(membership, preview.shift.teamId)) throw new Error("forbidden");
  return {
    status: preview.shift.status,
    isClientShift: preview.isClientShift,
    clientName: preview.clientName,
    ruleLabel: preview.ruleLabel,
    evaluationKind: preview.evaluation.kind,
    suggestedFee: preview.evaluation.kind === "fee" ? preview.evaluation.amount : 0,
    defaultStaffHandling: preview.defaultStaffHandling,
    // 調整中（依頼主の取り消し済み）のシフトなら、記録済みの依頼主取消の内容
    recordedSource: preview.shift.cancellation?.source ?? null,
    recordedFee: preview.shift.cancellation?.feeAmount ?? null,
    recordedRuleBlocked: preview.shift.cancellation?.ruleBlocked ?? false,
  };
}

const CANCEL_SHIFT_ERROR_LABEL: Record<string, string> = {
  forbidden: "権限がありません。",
  shift_not_active: "このシフトは既に解除されています。",
  shift_in_past: "日付が過ぎたシフトは解除できません。",
  already_clocked_in: "もう出勤しているので解除できません。勤務終了のあと、業務報告を「内容を直す」で直してください。",
  report_submitted: "業務報告が出ているので解除できません。先に業務報告を「内容を直す」で勤務先キャンセルにしてください。",
  not_client_shift: "依頼主の現場のシフトではありません。",
};

// reason: "CLIENT"＝依頼主都合（電話等で受けた取り消し。キャンセル料を記録し、
// 請求書に載せる）、"OWN"＝自社都合。調整中のシフトでは、依頼主都合ならキャンセル料を
// 直して休みにする（または調整中のまま）、自社都合なら依頼主取消の記録を自社都合に変える。
export async function cancelShiftAction(
  shiftId: string,
  options: { reason?: "CLIENT" | "OWN"; feeAmount?: number; hold?: boolean; notifyStaff?: boolean; note?: string } = {},
) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  const shift = await prisma.shift.findUniqueOrThrow({
    where: { id: shiftId },
    include: { companyRelationship: { include: { clientCompany: true } } },
  });
  if (!canManageShifts(membership, shift.teamId)) throw new Error("forbidden");

  try {
    const updated = await cancelShift({
      shiftId,
      actorCompanyId: membership.companyId,
      actorUserId: userId,
      clientCancellationFee: options.reason === "CLIENT" ? (options.feeAmount ?? 0) : undefined,
      holdForReassignment: options.hold ?? false,
      reasonGiven: options.reason !== undefined,
      note: typeof options.note === "string" ? options.note : null,
    });
    if (updated.status === "CANCELLED" && options.notifyStaff) {
      await notifyStaffShiftReleased({
        staffUserId: shift.staffUserId,
        companyId: shift.companyId,
        date: shift.date,
        workplaceName: shift.companyRelationship?.clientCompany?.name ?? shift.companyRelationship?.proxyName ?? null,
      }).catch((err) => console.error("[notify] shift released failed", err));
    }
  } catch (error) {
    if (error instanceof Error) {
      return { status: "error" as const, reason: CANCEL_SHIFT_ERROR_LABEL[error.message] ?? "解除できませんでした。" };
    }
    throw error;
  }
  revalidatePath("/company/calendar");
  revalidatePath("/company");
  return { status: "ok" as const };
}

// 解除画面の「別の勤務先に振り替える」で選べる勤務先（社内と、自社の依頼主）と、元のシフトの時間
export async function listTransferTargetsAction(shiftId: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  const shift = await prisma.shift.findUniqueOrThrow({ where: { id: shiftId } });
  if (shift.companyId !== membership.companyId || !canManageShifts(membership, shift.teamId)) throw new Error("forbidden");
  const clients = await prisma.companyRelationship.findMany({
    where: { agencyCompanyId: membership.companyId, status: "ACTIVE" },
    include: { clientCompany: true },
    orderBy: { createdAt: "asc" },
  });
  // 勤務先ごとの業務内容（単価表に登録したもの）
  const rates = await listPlacementRates(membership.companyId);
  const taskNamesOf = (relId: string | null) => rates.filter((r) => (r.companyRelationshipId ?? null) === relId).map((r) => r.taskName);
  return {
    taskName: shift.taskName,
    currentRelationshipId: shift.companyRelationshipId ?? "",
    startTime: shift.startTime,
    endTime: shift.endTime,
    isUndecided: shift.isUndecided || shift.isAllDay,
    options: [
      { id: "", name: "社内", taskNames: taskNamesOf(null) },
      ...clients.map((c) => ({ id: c.id, name: c.clientCompany?.name ?? c.proxyName ?? "依頼主", taskNames: taskNamesOf(c.id) })),
    ],
  };
}

const TRANSFER_ERROR_LABEL: Record<string, string> = {
  ...CANCEL_SHIFT_ERROR_LABEL,
  same_workplace: "今と同じ勤務先です。別の勤務先を選んでください。",
  conflict: "その時間には、このスタッフの別のシフトがあります。",
  invalid_time: "開始時刻と終了時刻を入力してください。",
  invalid_workplace: "選べない勤務先です。",
};

// 「別の勤務先に振り替える」：元のシフトは解除と同じ扱い（依頼主都合ならキャンセル料を記録）で解除し、
// 同じ日に新しい勤務先のシフトを作る。スタッフには「勤務先が変わりました」と知らせる
export async function transferShiftAction(
  shiftId: string,
  input: {
    reason?: "CLIENT" | "OWN";
    feeAmount?: number;
    note?: string;
    companyRelationshipId: string;
    taskName?: string;
    startTime: string | null;
    endTime: string | null;
    isUndecided: boolean;
  },
) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  const shift = await prisma.shift.findUniqueOrThrow({
    where: { id: shiftId },
    include: { companyRelationship: { include: { clientCompany: true } } },
  });
  const fail = (code: string) => ({ status: "error" as const, reason: TRANSFER_ERROR_LABEL[code] ?? "振り替えできませんでした。" });
  if (shift.companyId !== membership.companyId || !canManageShifts(membership, shift.teamId)) return fail("forbidden");
  const newRelId = input.companyRelationshipId || null;
  if (newRelId === (shift.companyRelationshipId ?? null)) return fail("same_workplace");
  let newRel: { agencyCompanyId: string | null; status: string; proxyName: string | null; clientCompany: { name: string } | null } | null = null;
  if (newRelId) {
    newRel = await prisma.companyRelationship.findUnique({ where: { id: newRelId }, include: { clientCompany: true } });
    if (!newRel || newRel.agencyCompanyId !== membership.companyId || newRel.status !== "ACTIVE") return fail("invalid_workplace");
  }
  // 終了が開始より早い時は翌日まで（夜勤）
  if (!input.isUndecided && (!input.startTime || !input.endTime || input.startTime === input.endTime)) return fail("invalid_time");

  // 先に重なりを確かめる（元のシフトは解除するので除く）。重なりがあれば何も変えない
  const conflicts = (
    await findConflictingShifts(prisma, {
      staffUserId: shift.staffUserId,
      date: shift.date,
      startTime: input.isUndecided ? null : input.startTime,
      endTime: input.isUndecided ? null : input.endTime,
      isAllDay: false,
      isUndecided: input.isUndecided,
    })
  ).filter((c) => c.id !== shift.id);
  if (conflicts.length > 0) return fail("conflict");

  try {
    await cancelShift({
      shiftId,
      actorCompanyId: membership.companyId,
      actorUserId: userId,
      clientCancellationFee: input.reason === "CLIENT" ? (input.feeAmount ?? 0) : undefined,
      holdForReassignment: false,
      reasonGiven: input.reason !== undefined,
      note: typeof input.note === "string" ? input.note : null,
    });
  } catch (error) {
    if (error instanceof Error) return fail(error.message);
    throw error;
  }
  const created = await createAssignedShift({
    companyId: membership.companyId,
    teamId: shift.teamId ?? undefined,
    staffUserId: shift.staffUserId,
    date: shift.date,
    startTime: input.isUndecided ? null : input.startTime,
    endTime: input.isUndecided ? null : input.endTime,
    isAllDay: false,
    isUndecided: input.isUndecided,
    companyRelationshipId: newRelId ?? undefined,
    taskName: (typeof input.taskName === "string" && input.taskName.trim()) || undefined,
    confirmedByUserId: userId,
    createdByCompanyId: membership.companyId,
    confirmedDespiteOffRequest: true,
  });
  if (created.status !== "created") return fail("conflict");
  await prisma.$transaction((tx) => moveShiftAllowances(tx, { fromShiftId: shift.id, toShiftId: created.shift.id, companyRelationshipId: newRelId }));

  const nameOf = (rel: { clientCompany?: { name: string } | null; proxyName?: string | null } | null) =>
    rel ? (rel.clientCompany?.name ?? rel.proxyName ?? "依頼主") : "社内";
  await notifyStaffWorkplaceChanged({
    staffUserId: shift.staffUserId,
    companyId: shift.companyId,
    date: shift.date,
    fromName: nameOf(shift.companyRelationship),
    toName: nameOf(newRel),
    timeLabel: input.isUndecided ? "時間未定" : `${input.startTime}〜${input.endTime}`,
  }).catch((err) => console.error("[notify] workplace changed failed", err));

  revalidatePath("/company/calendar");
  revalidatePath("/company");
  return { status: "ok" as const };
}

const UPDATE_SHIFT_TIME_ERROR_LABEL: Record<string, string> = {
  forbidden: "権限がありません。",
  invalid_time: "開始時刻と終了時刻を入力してください。",
  shift_not_active: "このシフトは解除されているため変更できません。",
  shift_in_past: "日付が過ぎたシフトは変更できません。",
  report_submitted: "業務報告が提出済みのため変更できません（業務報告の内容を修正してください）。",
};

// シフトの出勤時間を入力・変更し、スタッフ本人に知らせる（毎回）。
type ShiftTimeInput = {
  shiftId: string;
  startTime: string | null;
  endTime: string | null;
  isAllDay: boolean;
  isUndecided: boolean;
  confirmedDespiteConflict?: boolean;
};

// 1件分の出勤時間の変更（権限の確認と保存だけ。通知は呼び出し側でまとめて送る）
async function applyShiftTimeChange(membership: Awaited<ReturnType<typeof requireCompanyAdminOrEditor>>["membership"], input: ShiftTimeInput) {
  const shift = await prisma.shift.findUniqueOrThrow({ where: { id: input.shiftId }, include: { companyRelationship: true } });
  // 派遣会社が自社の現場に入れたシフトは、チームと関係がないので会社全体の管理者だけ
  const allowed =
    shift.companyId === membership.companyId
      ? canManageShifts(membership, shift.teamId)
      : isClientSiteShiftOf(shift, membership.companyId) && isCompanyScopeAdmin(membership);
  if (!allowed) {
    return { status: "error" as const, reason: UPDATE_SHIFT_TIME_ERROR_LABEL.forbidden };
  }

  let result: Awaited<ReturnType<typeof updateShiftTime>>;
  try {
    result = await updateShiftTime({
      shiftId: input.shiftId,
      actorCompanyId: membership.companyId,
      startTime: input.startTime,
      endTime: input.endTime,
      isAllDay: input.isAllDay,
      isUndecided: input.isUndecided,
      confirmedDespiteConflict: input.confirmedDespiteConflict,
    });
  } catch (error) {
    if (error instanceof Error && UPDATE_SHIFT_TIME_ERROR_LABEL[error.message]) {
      return { status: "error" as const, reason: UPDATE_SHIFT_TIME_ERROR_LABEL[error.message] };
    }
    throw error;
  }

  if (result.status === "conflict") {
    const conflictDate = shift.date.getTime();
    return {
      status: "conflict" as const,
      conflicts: result.conflicts.map((c) => ({
        id: c.id,
        label: `${c.date.getTime() === conflictDate ? "" : `${c.date.getUTCMonth() + 1}/${c.date.getUTCDate()} `}${c.isAllDay ? "終日" : c.isUndecided ? "時間未定" : timeRangeLabel(c.startTime, c.endTime)}`,
      })),
    };
  }
  return result;
}

type AppliedChange = { shiftId: string; previous: { isAllDay: boolean; isUndecided: boolean; startTime: string | null; endTime: string | null }; editedByClient: boolean };

// 変更したシフトのスタッフ本人に1件ずつ、依頼主として変更した分は派遣会社ごとにまとめて知らせる
async function notifyShiftTimeChanges(changes: AppliedChange[]) {
  for (const change of changes) {
    await notifyStaffShiftTimeChanged({ shiftId: change.shiftId, previous: change.previous }).catch((err) =>
      console.error("[notify] shift time changed failed", err),
    );
  }
  await notifyAgencyOfClientTimeChanges(changes.filter((c) => c.editedByClient)).catch((err) =>
    console.error("[notify] agency time change failed", err),
  );
}

// シフトの出勤時間を入力・変更し、スタッフ本人に知らせる（毎回）。
export async function updateShiftTimeAction(input: ShiftTimeInput) {
  const { membership } = await requireCompanyAdminOrEditor();
  const result = await applyShiftTimeChange(membership, input);
  if (result.status === "error" || result.status === "conflict") return result;
  if (result.status === "updated") {
    await notifyShiftTimeChanges([{ shiftId: result.shift.id, previous: result.previous, editedByClient: result.editedByClient }]);
  }
  revalidatePath("/company/calendar");
  revalidatePath("/company");
  return { status: result.status };
}

// 1日分の出勤時間をまとめて入力する。重なりのない分は保存して知らせ、重なる分は
// 「このまま変更するか」を聞くために返す（確認後はconfirmedDespiteConflict付きで再送される）。
export async function bulkUpdateShiftTimesAction(inputs: ShiftTimeInput[]) {
  const { membership } = await requireCompanyAdminOrEditor();
  const applied: AppliedChange[] = [];
  const conflicts: { shiftId: string; labels: string[] }[] = [];
  const errors: { shiftId: string; reason: string }[] = [];
  for (const input of inputs) {
    const result = await applyShiftTimeChange(membership, input);
    if (result.status === "error") errors.push({ shiftId: input.shiftId, reason: result.reason });
    else if (result.status === "conflict") conflicts.push({ shiftId: input.shiftId, labels: result.conflicts.map((c) => c.label) });
    else if (result.status === "updated") {
      applied.push({ shiftId: result.shift.id, previous: result.previous, editedByClient: result.editedByClient });
    }
  }
  await notifyShiftTimeChanges(applied);
  revalidatePath("/company/calendar");
  revalidatePath("/company");
  return { updatedCount: applied.length, updatedShiftIds: applied.map((a) => a.shiftId), conflicts, errors };
}

const ANNOUNCEMENT_ERROR_LABEL: Record<string, string> = {
  forbidden: "権限がありません。",
  empty_body: "お知らせの内容を入力してください。",
  too_long: "お知らせは1000文字以内で入力してください。",
};

// 募集に「追加のお知らせ」を書き足す。notify=trueの時だけ、エントリー済みの
// スタッフにプッシュ通知（受け取れない人にはメール）も送る。
export async function addRecruitmentAnnouncementAction(input: { recruitmentId: string; body: string; notify: boolean }) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  const recruitment = await prisma.publicRecruitment.findUniqueOrThrow({ where: { id: input.recruitmentId } });
  if (recruitment.companyId !== membership.companyId || !canManageShifts(membership, recruitment.teamId)) {
    return { status: "error" as const, reason: ANNOUNCEMENT_ERROR_LABEL.forbidden };
  }
  let result: Awaited<ReturnType<typeof addRecruitmentAnnouncement>>;
  try {
    result = await addRecruitmentAnnouncement({
      recruitmentId: input.recruitmentId,
      actorCompanyId: membership.companyId,
      actorUserId: userId,
      body: input.body,
      notify: input.notify,
    });
  } catch (error) {
    if (error instanceof Error && ANNOUNCEMENT_ERROR_LABEL[error.message]) {
      return { status: "error" as const, reason: ANNOUNCEMENT_ERROR_LABEL[error.message] };
    }
    throw error;
  }
  if (input.notify) {
    await notifyRecruitmentAnnouncement({
      recipientIds: result.recipientIds,
      heading: result.heading,
      body: result.announcement.body,
    }).catch((err) => console.error("[notify] recruitment announcement failed", err));
  }
  revalidatePath("/company/calendar");
  return { status: "ok" as const, recipientCount: result.recipientIds.length };
}

export async function deleteRecruitmentAnnouncementAction(announcementId: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  const announcement = await prisma.recruitmentAnnouncement.findUniqueOrThrow({
    where: { id: announcementId },
    include: { publicRecruitment: true },
  });
  if (!canManageShifts(membership, announcement.publicRecruitment.teamId)) {
    return { status: "error" as const, reason: ANNOUNCEMENT_ERROR_LABEL.forbidden };
  }
  try {
    await deleteRecruitmentAnnouncement({ announcementId, actorCompanyId: membership.companyId });
  } catch (error) {
    if (error instanceof Error && error.message === "forbidden") {
      return { status: "error" as const, reason: ANNOUNCEMENT_ERROR_LABEL.forbidden };
    }
    throw error;
  }
  revalidatePath("/company/calendar");
  return { status: "ok" as const };
}

// シフト作成の日付選択で「シフト作成済み」の日を薄い緑にするため、そのスタッフのこれからのシフトの日付
export async function getStaffUpcomingShiftDatesAction(staffUserId: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  if (!(await canHandleStaffRequests(membership, staffUserId))) return [];
  const today = new Date(`${new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10)}T00:00:00.000Z`);
  const shifts = await prisma.shift.findMany({
    where: {
      companyId: membership.companyId,
      staffUserId,
      date: { gte: today },
      status: { notIn: ["SUPERSEDED", "CANCELLED"] },
    },
    select: { date: true },
  });
  return [...new Set(shifts.map((sh) => sh.date.toISOString().slice(0, 10)))];
}

// 希望を出したスタッフが、自分の見ているチームの人か（本部は全員）
async function canHandleStaffRequests(membership: ActiveMembership, staffUserId: string) {
  if (isCompanyScopeAdmin(membership)) return true;
  return (await getStaffTeamIds(staffUserId)).some((teamId) => canManageShifts(membership, teamId));
}

// 休み希望を「休みで確定」（ダッシュボードの未確定シフトから消す。休み希望自体は有効なまま、
// カレンダーやシフト作成の日付選択には引き続き出る）。その日にシフトが入っていれば何もせずに日付を返し、
// 「シフトを外して確定」（releaseShifts）で解除してから確定する
export async function acknowledgeOffRequestAction(
  requestId: string,
  options: { releaseShifts?: boolean } = {},
): Promise<{ status: "ok" } | { status: "has_shift"; dates: string[] } | { status: "error"; reason: string }> {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  const request = await prisma.shiftRequest.findUnique({ where: { id: requestId } });
  if (!request || request.companyId !== membership.companyId || request.desire !== "OFF") throw new Error("forbidden");
  if (!(await canHandleStaffRequests(membership, request.staffUserId))) throw new Error("forbidden");
  // 別の画面でもう見送った・確定したものは変えない
  if (request.status !== "PENDING" || request.acknowledgedAt) return { status: "ok" };

  const shifts = await prisma.shift.findMany({
    where: {
      companyId: membership.companyId,
      staffUserId: request.staffUserId,
      status: { in: ["CONFIRMED", "ON_HOLD"] },
      date: { in: request.dates, gte: new Date(`${todayJst()}T00:00:00.000Z`) },
      // もう出勤している・出勤の報告が出ている日は、そのまま出勤として扱う
      NOT: { workReport: { is: WORK_STARTED_REPORT } },
    },
    include: { companyRelationship: { include: { clientCompany: true } } },
    orderBy: { date: "asc" },
  });
  if (shifts.length > 0) {
    if (!options.releaseShifts) return { status: "has_shift", dates: [...new Set(shifts.map((s) => s.date.toISOString().slice(0, 10)))] };
    if (shifts.some((s) => !canManageShifts(membership, s.teamId))) {
      return { status: "error", reason: "ほかのチームのシフトが入っているため、外せません。" };
    }
    for (const s of shifts) {
      try {
        await cancelShift({ shiftId: s.id, actorCompanyId: membership.companyId, actorUserId: userId });
      } catch (error) {
        if (error instanceof Error) return { status: "error", reason: CANCEL_SHIFT_ERROR_LABEL[error.message] ?? "シフトを外せませんでした。" };
        throw error;
      }
      await notifyStaffShiftReleased({
        staffUserId: s.staffUserId,
        companyId: s.companyId,
        date: s.date,
        workplaceName: s.companyRelationship?.clientCompany?.name ?? s.companyRelationship?.proxyName ?? null,
      }).catch((err) => console.error("[notify] shift released failed", err));
    }
  }
  await prisma.shiftRequest.updateMany({ where: { id: requestId, status: "PENDING" }, data: { acknowledgedAt: new Date() } });
  // ここでは画面を読み直さない（未確定シフトの一覧を開いたまま続けて確認できるように）。
  // 件数は一覧を閉じた時に読み直す（DashboardViewのclosePopup）
  return { status: "ok" };
}

// 休み希望を「見送る」（休みにできない時）。未確定シフトから消え、スタッフ側には「休みは見送られました」と出る
export async function dismissOffRequestAction(requestId: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  const request = await prisma.shiftRequest.findUnique({ where: { id: requestId } });
  if (!request || request.companyId !== membership.companyId || request.desire !== "OFF") throw new Error("forbidden");
  if (!(await canHandleStaffRequests(membership, request.staffUserId))) throw new Error("forbidden");
  // 別の画面でもう確定したものは、古い画面から見送りにしない
  await prisma.shiftRequest.updateMany({ where: { id: requestId, status: "PENDING", acknowledgedAt: null }, data: { status: "DISMISSED" } });
}

export async function dismissShiftRequestAction(requestId: string, date: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  const request = await prisma.shiftRequest.findUnique({ where: { id: requestId }, select: { staffUserId: true } });
  if (request && !(await canHandleStaffRequests(membership, request.staffUserId))) throw new Error("forbidden");
  await dismissShiftRequest({
    requestId,
    companyId: membership.companyId,
    date: new Date(`${date}T00:00:00.000Z`),
  });
  revalidatePath("/company/calendar");
}

// ［削除する］の前の確認：消せない理由になる書類（発行済みの給料明細・請求書、届いたスタッフの請求書）
async function assertCanDeleteShift(shiftId: string) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  const shift = await prisma.shift.findUniqueOrThrow({ where: { id: shiftId } });
  if (shift.companyId !== membership.companyId || !canManageShifts(membership, shift.teamId)) throw new Error("forbidden");
  return { userId, membership, shift };
}

export async function previewDeleteShiftAction(shiftId: string) {
  await assertCanDeleteShift(shiftId);
  return { blockingDocs: await issuedDocumentsForShift(shiftId) };
}

// 間違えて作ったシフト（テスト・二重登録）を、業務報告ごと消す。今日以降のシフトならスタッフに知らせる
export async function deleteShiftAction(shiftId: string): Promise<{ status: "ok" } | { status: "error"; reason: string; docs?: string[] }> {
  const { userId, membership } = await assertCanDeleteShift(shiftId);
  try {
    const deleted = await deleteShiftCompletely({ shiftId, companyId: membership.companyId, userId });
    if (deleted.date.toISOString().slice(0, 10) >= todayJst()) {
      await notifyStaffShiftReleased({ staffUserId: deleted.staffUserId, companyId: membership.companyId, date: deleted.date, workplaceName: deleted.workplaceName }).catch((err) =>
        console.error("[notify] shift deleted failed", err),
      );
    }
  } catch (error) {
    if (error instanceof ShiftDeleteBlockedError) {
      return { status: "error", reason: "お金の書類に入っている勤務なので削除できません。", docs: error.docs };
    }
    throw error;
  }
  revalidatePath("/company/calendar");
  revalidatePath("/company");
  return { status: "ok" };
}

