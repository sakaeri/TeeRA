import "server-only";
import { reportTimeCheck } from "@/lib/reportTimeCheck";
import { resolveClockIn, resolveClockOut } from "@/lib/reportTimes";
import { prisma } from "@/lib/prisma";
import { moveShiftAllowances } from "@/lib/domain/allowances";
import { registerStaffTaskName, registerPlacementTaskName, isCoveredByBaseContract } from "@/lib/domain/contracts";
import { todayJst } from "@/lib/date";
import { clockSource } from "@/lib/clockSource";
import { timeRangesOverlap, releaseHeldShiftsOnReassign } from "@/lib/domain/shifts";
import { evaluateCancellation, findCancelRule } from "@/lib/domain/cancellation";
import type { Prisma } from "@/generated/prisma/client";
import { pointsForApprovedReport } from "@/lib/staffRanks";

type Tx = Prisma.TransactionClient;

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

// ---- 差し戻しのやりとり（WorkReportMessage） ----
const OUTCOME_LABEL: Record<string, string> = { WORKED: "出勤", ABSENT: "欠勤", CANCELLED_BY_EMPLOYER: "勤務先キャンセル" };

type ReportFacts = {
  outcome: string;
  clockIn: Date | null;
  clockOut: Date | null;
  breakMinutes: number;
  taskName: string | null;
  workplace?: string | null;
};

function clockLabel(d: Date | null) {
  return d ? new Date(d.getTime() + JST_OFFSET_MS).toISOString().slice(11, 16) : "--:--";
}

// 何をどう変えたか（「業務内容：キャディ → 作業」など）を1行ずつ
export function describeReportChanges(before: ReportFacts, after: ReportFacts): string[] {
  const lines: string[] = [];
  if (before.outcome !== after.outcome) lines.push(`結果：${OUTCOME_LABEL[before.outcome] ?? before.outcome} → ${OUTCOME_LABEL[after.outcome] ?? after.outcome}`);
  if (after.outcome === "WORKED") {
    const t0 = `${clockLabel(before.clockIn)}〜${clockLabel(before.clockOut)}`;
    const t1 = `${clockLabel(after.clockIn)}〜${clockLabel(after.clockOut)}`;
    if (before.outcome === "WORKED" && t0 !== t1) lines.push(`時間：${t0} → ${t1}`);
    if (before.outcome === "WORKED" && before.breakMinutes !== after.breakMinutes) lines.push(`休憩：${before.breakMinutes}分 → ${after.breakMinutes}分`);
  }
  if ((before.taskName ?? "") !== (after.taskName ?? "")) lines.push(`業務内容：${before.taskName || "なし"} → ${after.taskName || "なし"}`);
  if (after.workplace !== undefined && (before.workplace ?? "") !== (after.workplace ?? "")) lines.push(`勤務先：${before.workplace || "自社"} → ${after.workplace || "自社"}`);
  return lines;
}

async function addReportMessage(
  db: Tx | typeof prisma,
  m: { workReportId: string; author: "COMPANY" | "STAFF"; kind: "REJECT" | "CORRECT" | "RESUBMIT" | "CONFIRM" | "DISPUTE"; body: string; userId?: string | null },
) {
  await db.workReportMessage.create({ data: { ...m, userId: m.userId ?? null } });
}

// Approval routing (permission-rules-memo.md, bugfixed in chat29): approver
// company is derived from the shift's source. INHOUSE -> the shift's own
// company. CLIENT -> the client company that placed the order, UNLESS that
// client is still a 仮アカウント (proxy, no real company yet) — in which
// case the agency (owner) company approves on the client's behalf.
export async function resolveApproverCompanyId(shiftId: string) {
  const shift = await prisma.shift.findUniqueOrThrow({
    where: { id: shiftId },
    include: { companyRelationship: true },
  });

  if (shift.source === "INHOUSE") return shift.companyId;

  const rel = shift.companyRelationship;
  if (!rel) return shift.companyId;
  return rel.clientCompanyId ?? rel.ownerCompanyId;
}

// 打刻した方法：APP＝アプリのボタン／QR＝打刻用QRから開いた画面のボタン
export type ClockVia = "APP" | "QR";
export function normalizeClockVia(via: unknown): ClockVia {
  return via === "QR" ? "QR" : "APP";
}

// 開きっぱなしの古い画面から押されても、既に入っている出勤時刻や、提出済み・承認済みの報告は書き換えない
export async function clockIn(params: { shiftId: string; staffUserId: string; via?: ClockVia }) {
  const now = new Date();
  const shift = await prisma.shift.findUniqueOrThrow({ where: { id: params.shiftId }, select: { status: true, date: true } });
  if (shift.status !== "CONFIRMED") throw new Error("shift_not_active");
  const today = new Date(`${todayJst()}T00:00:00.000Z`).getTime();
  if (shift.date.getTime() > today) throw new Error("future_date");
  // 前の日の夜勤に日付が変わってから出勤することはあるので、前日のシフトまでは受け付ける
  if (shift.date.getTime() < today - 24 * 3600e3) throw new Error("past_shift");

  const punch = { clockIn: now, clockInPunchedAt: now, clockInVia: normalizeClockVia(params.via) };
  const created = await prisma.workReport.createMany({
    data: { shiftId: params.shiftId, staffUserId: params.staffUserId, outcome: "WORKED", ...punch },
    skipDuplicates: true,
  });
  if (created.count === 0) {
    await prisma.workReport.updateMany({ where: { shiftId: params.shiftId, clockIn: null, submittedAt: null }, data: punch });
  }
  const report = await prisma.workReport.findUniqueOrThrow({ where: { shiftId: params.shiftId } });
  if (report.submittedAt) throw new Error("already_submitted");
  return report;
}

// 休憩時間はここでは聞かない — 退勤の瞬間は正確な休憩分数をまだ把握して
// いないことが多いため、後段の業務報告提出時にまとめて確定させる
// （submitWorkReport側でcomputedMinutesを再計算する）。
// 既に退勤が入っている時（電波が悪くて押し直した時など）は、最初の退勤時刻をそのまま使う。
export async function clockOut(params: { shiftId: string; staffUserId: string; via?: ClockVia }) {
  const report = await prisma.workReport.findUniqueOrThrow({ where: { shiftId: params.shiftId } });
  if (report.submittedAt) throw new Error("already_submitted");
  if (!report.clockIn) throw new Error("not_clocked_in");
  if (report.clockOut) return report;

  const clockOutAt = new Date();
  const rawMinutes = Math.round((clockOutAt.getTime() - report.clockIn.getTime()) / 60000);
  const computedMinutes = Math.max(rawMinutes - report.breakMinutes, 0);

  const result = await prisma.workReport.updateMany({
    where: { id: report.id, clockOut: null, submittedAt: null },
    data: { clockOut: clockOutAt, computedMinutes, clockOutPunchedAt: clockOutAt, clockOutVia: normalizeClockVia(params.via) },
  });
  if (result.count > 0) await syncUnscheduledShiftTimes(params.shiftId, report.clockIn, clockOutAt);
  return prisma.workReport.findUniqueOrThrow({ where: { id: report.id } });
}

function jstHhmm(d: Date) {
  return new Date(d.getTime() + JST_OFFSET_MS).toISOString().slice(11, 16);
}

// シフト外の勤務（シフトなしで勤務開始した分など）は、シフトの時刻を実際の出退勤に合わせる
async function syncUnscheduledShiftTimes(shiftId: string, clockIn: Date | null, clockOut: Date | null) {
  if (!clockIn) return;
  await prisma.shift.updateMany({
    where: { id: shiftId, createdVia: "STAFF_REPORT" },
    data: { startTime: jstHhmm(clockIn), endTime: jstHhmm(clockOut ?? clockIn) },
  });
}

// 勤務中（出勤後・提出前）に入れておいた休憩・業務内容・コメントと、押し間違えた
// 出勤時刻の手修正を保存する（まだ提出はしない）。退勤の確認画面で提出する。
export async function saveWorkReportDraft(params: {
  shiftId: string;
  staffUserId: string;
  breakMinutes?: number;
  taskName?: string | null;
  comment?: string | null;
  clockInTime?: string;
}) {
  const report = await prisma.workReport.findUnique({ where: { shiftId: params.shiftId }, include: { shift: { select: { date: true } } } });
  if (report?.submittedAt) throw new Error("already_submitted");
  if (!report || report.staffUserId !== params.staffUserId || !report.clockIn) {
    throw new Error("not_in_progress");
  }
  return prisma.workReport.update({
    where: { shiftId: params.shiftId },
    data: {
      ...(params.breakMinutes !== undefined ? { breakMinutes: Math.max(0, Math.round(params.breakMinutes)) } : {}),
      ...(params.taskName !== undefined ? { taskName: params.taskName || null } : {}),
      ...(params.comment !== undefined ? { comment: params.comment || null } : {}),
      ...(params.clockInTime ? { clockIn: resolveClockIn(report.shift.date.toISOString().slice(0, 10), params.clockInTime, report.clockIn) } : {}),
    },
  });
}

// 「勤務終了」を押したとき：退勤を記録し、勤務中に入れておいた休憩・業務内容・
// コメントでそのまま業務報告を提出する（以前は退勤の後に別途「提出」が必要で、
// 退勤を押しただけで終わったと思って提出し忘れることが多かった）。
// 提出後も承認されるまでは、本人が時刻・休憩などを直して出し直せる。
export async function clockOutAndSubmit(params: {
  shiftId: string;
  staffUserId: string;
  // 画面に入っている最新の値（自動保存が間に合っていなくても、これで提出する）
  breakMinutes?: number;
  taskName?: string | null;
  comment?: string | null;
  clockInTime?: string;
  via?: ClockVia;
}) {
  const { via, ...draft } = params;
  await saveWorkReportDraft(draft);
  const report = await clockOut({ shiftId: params.shiftId, staffUserId: params.staffUserId, via });
  return submitWorkReport({
    shiftId: params.shiftId,
    staffUserId: params.staffUserId,
    outcome: "WORKED",
    breakMinutes: report.breakMinutes,
    taskName: report.taskName ?? undefined,
    comment: report.comment ?? undefined,
  });
}

// 業務報告を提出する — the three outcomes (出勤した / 欠勤 / 勤務先からのキャンセル)
// all route through this one flow into the same approval queue (chat24)。
// breakMinutesはWORKEDの時だけ意味を持ち、ここで最終確定してcomputedMinutes
// を打刻時刻から再計算する（退勤時点では休憩は未確定のまま0扱いだった）。
// スタッフが業務報告で勤務先を変えた（当日に別の現場へ回った等）時の振替。
// 元のシフトは「取消（振替）」として残し（元の依頼主のオーダーの枠は空く）、新しい勤務先にシフトを作り直して
// 業務報告を移す。承認は新しい勤務先が行う。元の依頼主へのキャンセル料はスタッフには決めさせず、
// 会社の「やること」に確認として出す（feeReviewPending）。
// 選べる勤務先は、自社（null）と、本人が配属されている依頼主だけ。
export async function moveShiftForStaffReport(params: {
  shiftId: string;
  staffUserId: string;
  companyRelationshipId: string | null;
  taskName?: string;
}) {
  const shift = await prisma.shift.findUniqueOrThrow({
    where: { id: params.shiftId },
    include: { companyRelationship: { include: { clientCompany: true } } },
  });
  if (shift.staffUserId !== params.staffUserId) throw new Error("forbidden");
  const newRelId = params.companyRelationshipId || null;
  if (newRelId === (shift.companyRelationshipId ?? null)) return { shiftId: shift.id, moved: false as const };
  if (shift.status !== "CONFIRMED") throw new Error("shift_not_active");
  // 承認済みの報告は、古い画面からでも別の勤務先に移さない
  const report = await prisma.workReport.findUnique({ where: { shiftId: shift.id }, select: { submittedAt: true, approvalStatus: true } });
  if (report?.submittedAt && report.approvalStatus === "APPROVED") throw new Error("already_approved");
  if (newRelId) {
    const placement = await prisma.staffPlacement.findFirst({
      where: {
        staffUserId: params.staffUserId,
        companyRelationshipId: newRelId,
        active: true,
        companyRelationship: { agencyCompanyId: shift.companyId, status: "ACTIVE" },
      },
    });
    if (!placement) throw new Error("invalid_workplace");
  }
  const fromName = shift.companyRelationship
    ? (shift.companyRelationship.clientCompany?.name ?? shift.companyRelationship.proxyName ?? "依頼主")
    : "社内";

  const newShift = await prisma.$transaction(async (tx) => {
    const created = await tx.shift.create({
      data: {
        companyId: shift.companyId,
        teamId: shift.teamId,
        staffUserId: shift.staffUserId,
        source: newRelId ? "CLIENT" : "INHOUSE",
        companyRelationshipId: newRelId,
        taskName: params.taskName ?? shift.taskName,
        date: shift.date,
        startTime: shift.startTime,
        endTime: shift.endTime,
        isAllDay: shift.isAllDay,
        isUndecided: shift.isUndecided,
        status: "CONFIRMED",
        createdVia: "STAFF_REPORT",
        createdByCompanyId: shift.companyId,
      },
    });
    // 元のシフトは取消（振替）。元が依頼主の現場なら、キャンセル料を会社が確認するまで「やること」に出す
    await tx.shiftCancellation.upsert({
      where: { shiftId: shift.id },
      create: {
        shiftId: shift.id,
        cancelledByCompanyId: shift.companyId,
        source: "STAFF_REPORTED",
        feeAmount: 0,
        transferredByStaff: true,
        feeReviewPending: Boolean(shift.companyRelationshipId),
      },
      update: { source: "STAFF_REPORTED", transferredByStaff: true, feeReviewPending: Boolean(shift.companyRelationshipId) },
    });
    await tx.shift.update({ where: { id: shift.id }, data: { status: "CANCELLED" } });
    // オーダーから入ったシフトなら、その枠を空ける
    if (shift.publicRecruitmentId) {
      await tx.recruitmentEntry.updateMany({ where: { resultingShiftId: shift.id }, data: { status: "REJECTED" } });
    }
    // 出勤希望から作ったシフトなら、その希望は新しいシフトにつけ替える
    await tx.shiftRequest.updateMany({ where: { matchedShiftId: shift.id }, data: { matchedShiftId: created.id } });
    // 打刻・下書きの業務報告は新しいシフトに移す
    await tx.workReport.updateMany({ where: { shiftId: shift.id }, data: { shiftId: created.id } });
    await moveShiftAllowances(tx, { fromShiftId: shift.id, toShiftId: created.id, companyRelationshipId: newRelId });
    return created;
  });

  return {
    shiftId: newShift.id,
    moved: true as const,
    fromName,
    // 元が本アカウントの依頼主なら、その依頼主に知らせる
    previousClientCompanyId: shift.companyRelationship?.clientCompanyId ?? null,
  };
}

export async function submitWorkReport(params: {
  shiftId: string;
  staffUserId: string;
  outcome: "WORKED" | "ABSENT" | "CANCELLED_BY_EMPLOYER";
  comment?: string;
  taskName?: string;
  breakMinutes?: number;
  // スタッフが勤務先を変えた時（moveShiftForStaffReport の後に呼ぶ）の、変更前の勤務先名
  workplaceChangedFrom?: string;
  // 提出時にスタッフ自身が打刻時刻を手修正できるようにする（HH:MM）。
  // 承認/差し戻しという既存のチェック機構が最終的な歯止めになるため、
  // ここでは特別な検証やフラグ付けはせず、素直に上書きする。
  clockInTime?: string;
  clockOutTime?: string;
}) {
  const existing = await prisma.workReport.findUnique({ where: { shiftId: params.shiftId } });
  // 承認済みのものは本人からは直せない（直す場合は会社側の修正・差し戻しで）
  if (existing?.submittedAt && existing.approvalStatus === "APPROVED") throw new Error("already_approved");
  // 開きっぱなしの古い画面から、取り消されたシフトやこれからの勤務を報告できないように
  const target = await prisma.shift.findUniqueOrThrow({ where: { id: params.shiftId }, select: { status: true, date: true } });
  if (target.status !== "CONFIRMED") throw new Error("shift_not_active");
  const shiftDate = target.date.toISOString().slice(0, 10);
  if (params.outcome === "WORKED" && shiftDate > todayJst()) throw new Error("future_date");
  // 差し戻されたものを出し直した時は、やりとりに「何を直したか」とコメントを残す
  const resubmitting = Boolean(existing?.submittedAt && existing.approvalStatus === "REJECTED");
  const noteResubmit = async (after: ReportFacts, shiftTaskName: string | null, workplace?: { from: string; to: string | null }) => {
    if (!resubmitting || !existing) return;
    const lines = describeReportChanges(
      {
        outcome: existing.outcome,
        clockIn: existing.clockIn,
        clockOut: existing.clockOut,
        breakMinutes: existing.breakMinutes,
        taskName: existing.taskName ?? shiftTaskName,
        workplace: workplace ? workplace.from : undefined,
      },
      { ...after, taskName: after.taskName ?? shiftTaskName, workplace: workplace ? workplace.to : undefined },
    );
    const comment = params.comment?.trim();
    const body = [lines.length > 0 ? `直して出し直しました。\n${lines.join("\n")}` : "出し直しました。", comment ? `コメント：${comment}` : null]
      .filter(Boolean)
      .join("\n");
    await addReportMessage(prisma, { workReportId: existing.id, author: "STAFF", kind: "RESUBMIT", body, userId: params.staffUserId });
  };

  if (params.outcome === "WORKED") {
    const shift = await prisma.shift.findUniqueOrThrow({
      where: { id: params.shiftId },
      include: { companyRelationship: { select: { proxyName: true, clientCompany: { select: { name: true } } } } },
    });
    // 提出し忘れた過去のシフトを後日まとめて報告する場合、出退勤ボタンを
    // 一度も押していない（=WorkReportがまだ無いか、clockIn/clockOutが
    // 未記録）ことがある。その場合の基準日は「今日」ではなくシフト自体の
    // 予定日にする（そうしないと、ボタンを押した"今日"の日付がそのまま
    // 打刻の暦日として記録されてしまい、日付を正しく直す手段が無くなる）。
    // 日をまたぐ勤務の退勤が何日になるかは reportTimes.ts で決める。
    const clockIn = params.clockInTime ? resolveClockIn(shiftDate, params.clockInTime, existing?.clockIn) : existing?.clockIn;
    const clockOut = params.clockOutTime && clockIn ? resolveClockOut(clockIn, params.clockOutTime, existing?.clockOut) : existing?.clockOut;

    if (!clockIn || !clockOut) {
      throw new Error("clock_in_out_required");
    }
    const breakMinutes = Math.max(0, Math.round(params.breakMinutes ?? existing?.breakMinutes ?? 0));
    const rawMinutes = Math.round((clockOut.getTime() - clockIn.getTime()) / 60000);
    if (rawMinutes <= 0) throw new Error("invalid_time_range");
    if (params.clockOutTime && breakMinutes >= rawMinutes) throw new Error("invalid_break");
    const computedMinutes = Math.max(rawMinutes - breakMinutes, 0);
    if (params.taskName) {
      // 業務報告で選ばれた（または新規入力された）業務内容を単価表にも登録
      // しておく — こうしないと後で会社側が単価を設定しようとしたとき、
      // ここで入力された文字列と一致する候補が一覧に出てこない
      // （表記ゆれ対策の意味が無くなってしまう）。単価は付けず登録のみ。
      // ただし、有効な雇用契約の業務内容と同じ名前の場合は登録しない —
      // 既に契約の基本給で完全にカバーされているのに「単価未設定」の行が
      // 重複して並び、基本給の表示と矛盾して見えてしまうため
      // （登録してしまうと、給与計算時にも設定漏れ扱いの警告が誤って出る）。
      const coveredByBaseContract = await isCoveredByBaseContract({
        companyId: shift.companyId,
        staffUserId: params.staffUserId,
        taskName: params.taskName,
      });
      if (!coveredByBaseContract) {
        await registerStaffTaskName({
          companyId: shift.companyId,
          staffUserId: params.staffUserId,
          taskName: params.taskName,
          companyRelationshipId: shift.companyRelationshipId ?? undefined,
        });
      }
      if (shift.source === "CLIENT" && shift.companyRelationshipId) {
        await registerPlacementTaskName({
          companyId: shift.companyId,
          companyRelationshipId: shift.companyRelationshipId,
          taskName: params.taskName,
        });
      }
    }
    // 出退勤ボタンを一度も押していない（=WorkReport行がまだ無い）状態から
    // 直接手入力で提出するケースがあるため、update前提だったここもupsertに
    // する（欠勤/キャンセルの分岐は元々upsertだった）。
    const saved = await prisma.workReport.upsert({
      where: { shiftId: params.shiftId },
      create: {
        shiftId: params.shiftId,
        staffUserId: params.staffUserId,
        outcome: "WORKED",
        comment: params.comment,
        taskName: params.taskName,
        clockIn,
        clockOut,
        breakMinutes,
        computedMinutes,
        approvalStatus: "PENDING",
        submittedAt: new Date(),
        ...(params.workplaceChangedFrom ? { workplaceChangedFrom: params.workplaceChangedFrom, workplaceChangedByStaff: true } : {}),
      },
      update: {
        outcome: "WORKED",
        comment: params.comment,
        taskName: params.taskName,
        clockIn,
        clockOut,
        breakMinutes,
        computedMinutes,
        approvalStatus: "PENDING",
        submittedAt: new Date(),
        ...(params.workplaceChangedFrom ? { workplaceChangedFrom: params.workplaceChangedFrom, workplaceChangedByStaff: true } : {}),
      },
    });
    if (shift.createdVia === "STAFF_REPORT") await syncUnscheduledShiftTimes(params.shiftId, clockIn, clockOut);
    await noteResubmit(
      { outcome: "WORKED", clockIn, clockOut, breakMinutes, taskName: params.taskName ?? existing?.taskName ?? null },
      shift.taskName,
      params.workplaceChangedFrom
        ? {
            from: params.workplaceChangedFrom,
            to: shift.companyRelationship ? (shift.companyRelationship.clientCompany?.name ?? shift.companyRelationship.proxyName ?? "依頼主") : null,
          }
        : undefined,
    );
    return saved;
  }

  const saved = await prisma.workReport.upsert({
    where: { shiftId: params.shiftId },
    create: {
      shiftId: params.shiftId,
      staffUserId: params.staffUserId,
      outcome: params.outcome,
      computedMinutes: 0,
      comment: params.comment,
      submittedAt: new Date(),
    },
    update: {
      outcome: params.outcome,
      computedMinutes: 0,
      comment: params.comment,
      approvalStatus: "PENDING",
      submittedAt: new Date(),
    },
  });
  if (resubmitting) {
    const shift = await prisma.shift.findUnique({ where: { id: params.shiftId }, select: { taskName: true } });
    await noteResubmit({ outcome: params.outcome, clockIn: null, clockOut: null, breakMinutes: 0, taskName: existing?.taskName ?? null }, shift?.taskName ?? null);
  }
  return saved;
}

// Mirrors resolveApproverCompanyId's branching as a WHERE clause instead of
// fetching every company's PENDING reports and resolving the approver one
// shift-lookup at a time in JS (an unbounded cross-company scan plus an N+1
// — this used to be the single most expensive part of a dashboard load,
// worse the more it's called, and it's called from several dashboard views).
// 出勤を打刻した時点でWorkReport行が既定値PENDINGで作られるため、
// submittedAtで「実際に提出されたもの」だけに絞る（打刻しただけの行が
// 未承認の業務報告として本部に並び、承認できてしまうのを防ぐ）。
// その期間の、まだ承認されていない出勤の報告（給料明細に入っていないことを知らせるため）
export async function listUnapprovedWork(params: { companyId: string; staffUserId: string; start: Date; end: Date }) {
  const reports = await prisma.workReport.findMany({
    where: {
      staffUserId: params.staffUserId,
      outcome: "WORKED",
      submittedAt: { not: null },
      approvalStatus: { not: "APPROVED" },
      shift: { companyId: params.companyId, date: { gte: params.start, lt: params.end }, status: { notIn: ["SUPERSEDED", "CANCELLED"] } },
    },
    include: {
      staff: { select: { isProxy: true } },
      shift: { include: { companyRelationship: { include: { clientCompany: { select: { name: true } } } } } },
    },
    orderBy: { shift: { date: "asc" } },
  });
  return reports.map((r) => {
    const rel = r.shift.source === "INHOUSE" ? null : r.shift.companyRelationship;
    const byClient = Boolean(rel?.clientCompanyId);
    return {
      shiftId: r.shiftId,
      date: r.shift.date.toISOString().slice(0, 10),
      workplaceName: rel ? (rel.clientCompany?.name ?? rel.proxyName ?? "依頼主") : "社内",
      statusLabel:
        r.approvalStatus === "PENDING" || r.staff.isProxy
          ? byClient
            ? "依頼主の承認待ち"
            : "未承認"
          : r.approvalStatus === "NEEDS_CONFIRMATION"
            ? "スタッフの確認待ち"
            : "スタッフが修正中",
      // 自社が承認する分は「確認する」、それ以外は「見る」
      canApprove: !byClient && (r.approvalStatus === "PENDING" || r.staff.isProxy),
    };
  });
}

// その会社が業務報告を承認するシフト（resolveApproverCompanyId と同じ決まり）
export function shiftsApprovedBy(companyId: string) {
  return {
    OR: [
      { source: "INHOUSE" as const, companyId },
      { source: "CLIENT" as const, companyRelationshipId: null, companyId },
      { source: "CLIENT" as const, companyRelationship: { clientCompanyId: companyId } },
      { source: "CLIENT" as const, companyRelationship: { clientCompanyId: null, ownerCompanyId: companyId } },
    ],
  };
}

export async function listPendingReportsForCompany(companyId: string) {
  return prisma.workReport.findMany({
    where: {
      ...COMPANY_ACTIONABLE,
      shift: shiftsApprovedBy(companyId),
    },
    include: { shift: { include: { companyRelationship: { include: { clientCompany: true } }, team: true } }, staff: true },
    orderBy: { createdAt: "asc" },
  });
}

// カレンダーと同じく、所属する全社分のシフトをまとめて対象にする
// （companyIdsはlistMyMembershipsで取得した所属先ID一覧）。
export async function listOwnShiftsNeedingReport(staffUserId: string, companyIds: string[]) {
  // 「今日」はJSTの暦日で判定する（date.tsの方針参照）。UTC基準のDate/
  // setUTCHours(23,59,59,999)だと、JSTの深夜0時〜朝9時台（UTC前日15〜23時
  // 台）は「今日」が前日扱いになり、今日の（JSTでの）シフトが一時的に一覧
  // から消えてしまっていた。
  const today = new Date(`${todayJst()}T23:59:59.999Z`);
  const base = { staffUserId, companyId: { in: companyIds }, status: "CONFIRMED" as const, date: { lte: today } };
  const include = {
    company: true,
    // 差し戻しのやりとり（スタッフの業務報告の画面にチャットのように出す）
    workReport: { include: { messages: { orderBy: { createdAt: "asc" as const } } } },
    companyRelationship: { include: { clientCompany: true } },
  };

  // 未提出・要対応のものは件数で切らずに全部（以前は提出済みも含めた直近
  // 30件だけを読んでいたため、毎日勤務する人だと古い未提出が一覧から消え、
  // 提出する手段がなくなっていた）。提出済みは履歴表示用に直近30件だけ。
  const [needsAction, recent] = await Promise.all([
    prisma.shift.findMany({
      where: { ...base, OR: needsReportConditions() },
      include,
      orderBy: { date: "desc" },
      take: 300,
    }),
    prisma.shift.findMany({ where: base, include, orderBy: { date: "desc" }, take: 30 }),
  ]);
  const byId = new Map([...recent, ...needsAction].map((s) => [s.id, s]));
  return Array.from(byId.values()).sort((a, b) => b.date.getTime() - a.date.getTime());
}

// まだスタッフの対応が必要なシフトの条件（未提出・差し戻し・修正の確認待ち）。
// 欠勤・キャンセルの報告もsubmittedAtが入るので、ここには含まれない。
function needsReportConditions() {
  return [
    { workReport: null },
    { workReport: { submittedAt: null } },
    { workReport: { approvalStatus: { in: ["REJECTED" as const, "NEEDS_CONFIRMATION" as const] } } },
  ];
}

// ナビの「業務報告」バッジ用 — 報告が必要なのにまだ出ていない件数。
// 今日のこれから勤務するシフト（まだ退勤していない）は数えない。
export async function countUnsubmittedReports(staffUserId: string, companyIds: string[]) {
  const todayStart = new Date(`${todayJst()}T00:00:00.000Z`);
  return prisma.shift.count({
    where: {
      staffUserId,
      companyId: { in: companyIds },
      status: "CONFIRMED",
      AND: [
        { OR: needsReportConditions() },
        { OR: [{ date: { lt: todayStart } }, { workReport: { clockOut: { not: null } } }] },
      ],
    },
  });
}

// Tiered staff points accrual on APPROVAL (not submission) — see
// 開発指示書/permission-rules-memo.md ④. Points per report follow the rank
// table in @/lib/staffRanks (1pt / 2pt / 3pt by cumulative count). Shared between
// approveWorkReport and confirmCorrectedWorkReport (both are "this report
// is now finalized as APPROVED" events).
// ポイントの対象になる承認済みの報告の件数（ランクと1件あたりのポイントを決める）。
// 会社が代わりに入力した報告はポイントを付けないので数えない（ただし、この扱いを始める前に
// ポイントが付いた会社入力の報告は、付いたものとして数える）
export async function countPointEligibleApprovedReports(db: Tx | typeof prisma, staffUserId: string, excludeReportId?: string) {
  const base = { staffUserId, outcome: "WORKED" as const, approvalStatus: "APPROVED" as const, ...(excludeReportId ? { id: { not: excludeReportId } } : {}) };
  const [own, companyEntered] = await Promise.all([
    db.workReport.count({ where: { ...base, enteredByCompanyUserId: null } }),
    db.workReport.findMany({ where: { ...base, enteredByCompanyUserId: { not: null } }, select: { id: true } }),
  ]);
  if (companyEntered.length === 0) return own;
  const earned = await db.staffPointsLedgerEntry.count({
    where: { type: "EARN_REPORT_APPROVAL", relatedWorkReportId: { in: companyEntered.map((r) => r.id) } },
  });
  return own + earned;
}

async function awardApprovalPoints(tx: Tx, report: { id: string; staffUserId: string; outcome: string; enteredByCompanyUserId?: string | null }) {
  if (report.outcome !== "WORKED") return;
  // ポイントはスタッフが自分で報告したことへのお礼なので、会社が代わりに入力した報告には付けない
  if (report.enteredByCompanyUserId) return;
  // 承認を取り消して承認し直した時に、同じ報告でポイントを2回付けない
  const alreadyEarned = await tx.staffPointsLedgerEntry.findFirst({
    where: { relatedWorkReportId: report.id, type: "EARN_REPORT_APPROVAL" },
  });
  if (alreadyEarned) return;

  const priorApprovedCount = await countPointEligibleApprovedReports(tx, report.staffUserId, report.id);
  const cumulativeIndex = priorApprovedCount + 1;
  const points = pointsForApprovedReport(cumulativeIndex);

  const account = await tx.staffPointsLedgerEntry.findFirst({
    where: { staffUserId: report.staffUserId },
    orderBy: { createdAt: "desc" },
  });
  const balanceAfter = (account?.balanceAfter ?? 0) + points;

  await tx.staffPointsLedgerEntry.create({
    data: {
      staffUserId: report.staffUserId,
      type: "EARN_REPORT_APPROVAL",
      points,
      balanceAfter,
      relatedWorkReportId: report.id,
    },
  });
}

// 「PENDING→APPROVED」の遷移とポイント付与を1回だけ行うことを保証する
// — 承認ボタンの二重クリック自体はクライアント側disabled={pending}で
// 防げるが、2つのタブ/2人の管理者がほぼ同時に承認した場合はサーバー側の
// ガードが無いと両方とも通ってポイントが二重付与されてしまう。
// updateManyのWHERE条件（approvalStatusがまだAPPROVEDでないこと）は
// Postgresの行ロックにより後勝ちのUPDATEが先勝ちのCOMMIT後に再評価される
// ため、2つ目の呼び出しはcount=0となりポイント付与をスキップできる。
// 承認・差し戻しとも、企業から動かせるのはPENDING（未承認の自己申告）から
// だけに限定する — NEEDS_CONFIRMATION（差し戻し後の企業修正・スタッフ確認
// 待ち）やREJECTED・APPROVEDから企業が直接動かせてしまうと、古い画面から
// の操作（レース条件）でスタッフの確認ステップを飛び越えて承認できてしまう
// （correctAndReturnWorkReportのコメント参照）。
// スタッフが「勤務先からのキャンセル」で報告した依頼主の現場のシフトは、
// 承認した時点で、その依頼主（業務内容ごとの例外があればそちら）のキャンセル規定からキャンセル料を
// 記録する（電話で受けた取り消しと同じく請求書に載る）。判定はスタッフが
// 報告した時点で行う。キャンセル不可の規定でも実際に取り消された以上、
// 料金の決めようがないので0円で記録だけ残す。
async function recordStaffReportedClientCancellation(
  tx: Tx,
  report: { shiftId: string; outcome: string; submittedAt: Date | null },
) {
  if (report.outcome !== "CANCELLED_BY_EMPLOYER") return;
  const shift = await tx.shift.findUniqueOrThrow({ where: { id: report.shiftId }, include: { cancellation: true } });
  if (shift.source !== "CLIENT" || shift.cancellation) return;
  const rule = await findCancelRule(tx, shift);
  const evaluation = evaluateCancellation(shift.date, rule, report.submittedAt ?? new Date());
  await tx.shiftCancellation.create({
    data: {
      shiftId: shift.id,
      cancelledByCompanyId: shift.companyId,
      source: "STAFF_REPORTED",
      feeAmount: evaluation.kind === "fee" ? evaluation.amount : 0,
      // 規定から出した金額は目安。請求書を作る時に「請求書に入れる」で決める
      feeReviewPending: true,
    },
  });
}

// 会社だけで決められる報告：未承認のもの。仮スタッフはログインできず、確認も出し直しもできないので、
// 確認待ち・差し戻しになっていても会社が承認・修正できる
const COMPANY_ACTIONABLE = {
  submittedAt: { not: null },
  OR: [
    { approvalStatus: "PENDING" },
    { approvalStatus: { in: ["NEEDS_CONFIRMATION", "REJECTED"] }, staff: { isProxy: true } },
  ],
} satisfies Prisma.WorkReportWhereInput;

export async function approveWorkReport(params: { workReportId: string; approverUserId?: string }) {
  return prisma.$transaction(async (tx) => {
    const report = await tx.workReport.findUniqueOrThrow({ where: { id: params.workReportId } });

    const result = await tx.workReport.updateMany({
      where: { id: report.id, ...COMPANY_ACTIONABLE },
      data: {
        approvalStatus: "APPROVED",
        approverUserId: params.approverUserId,
        approvedAt: new Date(),
      },
    });
    if (result.count === 0) throw new Error("not_pending");

    await awardApprovalPoints(tx, report);
    await recordStaffReportedClientCancellation(tx, report);

    return report;
  });
}

// 承認済みの業務報告を承認前（確認待ち）に戻す。戻した後は、今まで通り「時間・勤務先を直す」
// 「スタッフに直してもらう」で直して承認し直す。直して承認し直すと、給料明細・請求書・スタッフの請求書が
// 新しい内容になる（発行済み・提出済みの書類は、作り直すまで元のまま）。
// 報告を消すのではなく戻すだけなので、その日の記録はなくならない。
export async function revokeWorkReportApproval(params: { workReportId: string; userId: string }) {
  return prisma.$transaction(async (tx) => {
    const report = await tx.workReport.findUniqueOrThrow({ where: { id: params.workReportId } });
    const result = await tx.workReport.updateMany({
      where: { id: report.id, approvalStatus: "APPROVED" },
      data: {
        approvalStatus: "PENDING",
        approverUserId: null,
        approvedAt: null,
        approvalRevokedAt: new Date(),
        approvalRevokedByUserId: params.userId,
      },
    });
    if (result.count === 0) throw new Error("not_approved");
    // スタッフの「勤務先キャンセル」の報告を承認した時に作ったキャンセル記録は外す（承認し直すとまた作られる）
    if (report.outcome === "CANCELLED_BY_EMPLOYER") {
      await tx.shiftCancellation.deleteMany({ where: { shiftId: report.shiftId, source: "STAFF_REPORTED" } });
    }
    return report;
  });
}

// その報告（シフト）が入っている、発行済み・提出済みの書類（承認を取り消す前の確認に出す）
export async function issuedDocumentsForShift(shiftId: string) {
  const shift = await prisma.shift.findUniqueOrThrow({ where: { id: shiftId } });
  const [salarySlips, invoices, staffInvoices] = await Promise.all([
    prisma.salarySlip.findMany({
      where: { staffUserId: shift.staffUserId, status: { not: "DRAFT" }, lines: { some: { shiftId } } },
      select: { targetMonth: true },
    }),
    prisma.invoice.findMany({
      where: { status: "ISSUED", invoicedShiftIds: { array_contains: [shiftId] } },
      select: { periodLabel: true, companyRelationship: { select: { proxyName: true, clientCompany: { select: { name: true } } } } },
    }),
    prisma.staffInvoice.findMany({
      where: { staffUserId: shift.staffUserId, status: { in: ["SUBMITTED", "APPROVED", "REQUESTED"] } },
      select: { targetMonth: true, status: true, workLines: true },
    }),
  ]);
  const monthLabel = (m: string) => `${Number(m.slice(5, 7))}月分`;
  const docs: string[] = [];
  for (const s of salarySlips) docs.push(`${monthLabel(s.targetMonth)}の給料明細（発行済み）`);
  for (const i of invoices) {
    const name = i.companyRelationship.clientCompany?.name ?? i.companyRelationship.proxyName ?? "依頼主";
    docs.push(`${name}への${monthLabel(i.periodLabel)}の請求書（発行済み）`);
  }
  for (const si of staffInvoices) {
    const lines = Array.isArray(si.workLines) ? (si.workLines as { shiftId?: string }[]) : [];
    if (!lines.some((l) => l?.shiftId === shiftId)) continue;
    docs.push(
      si.status === "REQUESTED"
        ? `スタッフに確認を依頼中の${monthLabel(si.targetMonth)}の請求書`
        : `スタッフから届いた${monthLabel(si.targetMonth)}の請求書（${si.status === "APPROVED" ? "承認済み" : "提出済み"}）`,
    );
  }
  return docs;
}

export class ShiftDeleteBlockedError extends Error {
  constructor(public docs: string[]) {
    super("shift_in_documents");
  }
}

// 間違えて作ったシフト（テスト・二重登録）を、業務報告・手当・キャンセルの記録ごと消す（最初からなかったことにする）。
// 発行済みの給料明細・依頼主への請求書、スタッフから届いた請求書（提出済み・承認済み）に入っている勤務は、
// お金の書類と合わなくなるので消さない（ShiftDeleteBlockedError に書類名を入れて返す）。
// 下書きの請求書・給料明細に入っている行は一緒に消す。消したことは ShiftDeletionLog に残す。
export async function deleteShiftCompletely(params: { shiftId: string; companyId: string; userId: string }) {
  const shift = await prisma.shift.findUniqueOrThrow({
    where: { id: params.shiftId },
    include: { staff: true, workReport: true, companyRelationship: { include: { clientCompany: true } } },
  });
  if (shift.companyId !== params.companyId) throw new Error("forbidden");
  const docs = await issuedDocumentsForShift(shift.id);
  if (docs.length > 0) throw new ShiftDeleteBlockedError(docs);

  const workplace = shift.companyRelationship
    ? (shift.companyRelationship.clientCompany?.name ?? shift.companyRelationship.proxyName ?? "依頼主")
    : "社内";
  const time = shift.isUndecided ? "時間未定" : shift.isAllDay ? "終日" : `${shift.startTime}〜${shift.endTime}`;
  const task = shift.workReport?.taskName ?? shift.taskName;
  const summary = [workplace, task, time].filter(Boolean).join("・");
  const actor = await prisma.user.findUnique({ where: { id: params.userId }, select: { name: true } });

  await prisma.$transaction(async (tx) => {
    // 下書きの請求書・給料明細の行（残すと勤務のない行になる）
    await tx.invoiceLine.deleteMany({ where: { shiftId: shift.id, invoice: { status: { not: "ISSUED" } } } });
    await tx.salarySlipLine.deleteMany({ where: { shiftId: shift.id, salarySlip: { status: "DRAFT" } } });
    // オーダーから入ったシフトならその枠を空け、出勤希望から作ったシフトなら希望を未対応に戻す（解除と同じ）
    await tx.recruitmentEntry.updateMany({ where: { resultingShiftId: shift.id }, data: { status: "REJECTED" } });
    await tx.shiftRequest.updateMany({ where: { matchedShiftId: shift.id }, data: { status: "PENDING", matchedShiftId: null } });
    await tx.shiftDeletionLog.create({
      data: {
        companyId: shift.companyId,
        shiftDate: shift.date,
        staffUserId: shift.staffUserId,
        staffName: shift.staff.name,
        summary,
        hadReport: Boolean(shift.workReport?.submittedAt),
        deletedByUserId: params.userId,
        deletedByName: actor?.name ?? null,
      },
    });
    // 業務報告・手当・キャンセルの記録・上書きの記録は一緒に消える（onDelete: Cascade）
    await tx.shift.delete({ where: { id: shift.id } });
  });
  return { staffUserId: shift.staffUserId, date: shift.date, workplaceName: shift.companyRelationship ? workplace : null };
}

export async function rejectWorkReport(params: { workReportId: string; approverUserId: string; reason: string }) {
  const result = await prisma.workReport.updateMany({
    where: { id: params.workReportId, approvalStatus: "PENDING", submittedAt: { not: null } },
    data: {
      approvalStatus: "REJECTED",
      approverUserId: params.approverUserId,
      approvedAt: new Date(),
      rejectionReason: params.reason,
    },
  });
  if (result.count === 0) throw new Error("not_pending");
  await addReportMessage(prisma, { workReportId: params.workReportId, author: "COMPANY", kind: "REJECT", body: params.reason, userId: params.approverUserId });
}

// 差し戻し時に企業が打刻・休憩時間を手修正する。企業は直接APPROVEDには
// できず、NEEDS_CONFIRMATIONに置いてスタッフの確認待ちにする——企業が
// 一方的に数字を確定できてしまうと「差し戻し」の意味が無くなり、
// スタッフに不利な方向へ勝手に書き換えられるリスクがあるため。
export async function correctAndReturnWorkReport(params: {
  workReportId: string;
  correctedByUserId: string;
  clockIn: Date;
  clockOut: Date;
  breakMinutes: number;
  // 勤務先も変える時（新しい勤務先＝nullなら社内、変更前の勤務先名）
  workplaceChange?: { shiftId: string; companyRelationshipId: string | null; fromName: string };
  // 業務内容も直す時（省略すれば変えない）
  taskName?: string | null;
  // 結果を変える時（出勤で出された報告を、当日キャンセル・欠勤に直す等）。省略すれば変えない
  outcome?: "WORKED" | "ABSENT" | "CANCELLED_BY_EMPLOYER";
}) {
  const nonWorked = params.outcome === "ABSENT" || params.outcome === "CANCELLED_BY_EMPLOYER";
  const rawMinutes = Math.round((params.clockOut.getTime() - params.clockIn.getTime()) / 60000);
  const computedMinutes = nonWorked ? 0 : Math.max(rawMinutes - params.breakMinutes, 0);

  // 実際に変えた項目（経緯に「勤務先を修正」などと正しく出すため）
  const before = await prisma.workReport.findUnique({
    where: { id: params.workReportId },
    select: { clockIn: true, clockOut: true, breakMinutes: true, taskName: true, outcome: true, shiftId: true, shift: { select: { taskName: true } }, staff: { select: { isProxy: true } } },
  });
  // 仮スタッフは確認できないので、直したらそのまま承認済みにする
  const isProxy = Boolean(before?.staff.isProxy);
  const approverBefore = isProxy ? await resolveApproverCompanyId(before!.shiftId) : null;
  const changed: string[] = [];
  const outcomeChanged = Boolean(before && params.outcome && params.outcome !== before.outcome);
  if (outcomeChanged) changed.push(params.outcome === "CANCELLED_BY_EMPLOYER" ? "勤務先キャンセル" : params.outcome === "ABSENT" ? "欠勤" : "出勤");
  if (before && !nonWorked) {
    if (
      before.clockIn?.getTime() !== params.clockIn.getTime() ||
      before.clockOut?.getTime() !== params.clockOut.getTime()
    ) {
      changed.push("時間");
    }
    if (before.breakMinutes !== params.breakMinutes) changed.push("休憩");
    if (params.taskName !== undefined && (before.taskName ?? null) !== (params.taskName ?? null)) changed.push("業務内容");
  }
  if (params.workplaceChange) changed.push("勤務先");

  // 承認・差し戻しと同じく、提出済みで未承認のものだけを修正できる。
  const result = await prisma.workReport.updateMany({
    where: { id: params.workReportId, ...COMPANY_ACTIONABLE },
    data: {
      ...(params.outcome ? { outcome: params.outcome } : {}),
      // 欠勤・勤務先キャンセルにした時は、時刻は残さない（給料明細・請求書に勤務として入らないように）
      clockIn: nonWorked ? null : params.clockIn,
      clockOut: nonWorked ? null : params.clockOut,
      breakMinutes: nonWorked ? 0 : params.breakMinutes,
      computedMinutes,
      approvalStatus: isProxy ? "PENDING" : "NEEDS_CONFIRMATION",
      correctedByUserId: params.correctedByUserId,
      correctedAt: new Date(),
      workplaceChangedFrom: params.workplaceChange ? params.workplaceChange.fromName : null,
      ...(params.taskName !== undefined ? { taskName: params.taskName } : {}),
      correctionSummary: changed.length > 0 ? changed.join("・") : null,
    },
  });
  if (result.count === 0) throw new Error("not_pending");
  // やりとりに「業務内容：キャディ → 作業」など、何をどう直したかを残す
  if (before) {
    let toWorkplace: string | null | undefined = undefined;
    if (params.workplaceChange) {
      const rel = params.workplaceChange.companyRelationshipId
        ? await prisma.companyRelationship.findUnique({
            where: { id: params.workplaceChange.companyRelationshipId },
            select: { proxyName: true, clientCompany: { select: { name: true } } },
          })
        : null;
      toWorkplace = rel ? (rel.clientCompany?.name ?? rel.proxyName ?? "依頼主") : null;
    }
    const outcome = params.outcome ?? before.outcome;
    const lines = describeReportChanges(
      {
        outcome: before.outcome,
        clockIn: before.clockIn,
        clockOut: before.clockOut,
        breakMinutes: before.breakMinutes,
        taskName: before.taskName ?? before.shift.taskName,
        workplace: params.workplaceChange ? params.workplaceChange.fromName : undefined,
      },
      {
        outcome,
        clockIn: params.clockIn,
        clockOut: params.clockOut,
        breakMinutes: params.breakMinutes,
        taskName: params.taskName !== undefined ? (params.taskName ?? before.shift.taskName) : (before.taskName ?? before.shift.taskName),
        workplace: toWorkplace,
      },
    );
    await addReportMessage(prisma, {
      workReportId: params.workReportId,
      author: "COMPANY",
      kind: "CORRECT",
      body: lines.length > 0
          ? `次のように直しました。${isProxy ? "" : "確認してください。"}\n${lines.join("\n")}`
          : `内容を確認して直しました。${isProxy ? "" : "確認してください。"}`,
      userId: params.correctedByUserId,
    });
  }
  if (params.workplaceChange) {
    await prisma.shift.update({
      where: { id: params.workplaceChange.shiftId },
      data: {
        companyRelationshipId: params.workplaceChange.companyRelationshipId,
        source: params.workplaceChange.companyRelationshipId ? "CLIENT" : "INHOUSE",
      },
    });
  }
  if (!isProxy) return "WAITING_STAFF" as const;
  // 勤務先を、依頼主が承認する現場に変えた時は、その依頼主の承認を待つ
  if ((await resolveApproverCompanyId(before!.shiftId)) !== approverBefore) return "WAITING_CLIENT" as const;
  await approveWorkReport({ workReportId: params.workReportId, approverUserId: params.correctedByUserId });
  return "APPROVED" as const;
}

// スタッフが企業側の修正内容に「これで合っています」と確認する —
// このタイミングで初めてAPPROVEDになる（企業の手修正だけでは確定しない）。
export async function confirmCorrectedWorkReport(params: { workReportId: string; staffUserId: string }) {
  const report = await prisma.workReport.findUniqueOrThrow({ where: { id: params.workReportId } });
  if (report.staffUserId !== params.staffUserId) throw new Error("forbidden");
  if (report.approvalStatus !== "NEEDS_CONFIRMATION") throw new Error("not_pending_confirmation");

  return prisma.$transaction(async (tx) => {
    const result = await tx.workReport.updateMany({
      where: { id: report.id, approvalStatus: "NEEDS_CONFIRMATION" },
      data: {
        approvalStatus: "APPROVED",
        // 会社が直した内容をスタッフが確認して確定するので、承認者はスタッフ（会社の修正は correctedByUserId に残る）
        approverUserId: report.staffUserId,
        approvedAt: new Date(),
      },
    });

    if (result.count > 0) {
      await addReportMessage(tx, { workReportId: report.id, author: "STAFF", kind: "CONFIRM", body: "これで合っています", userId: report.staffUserId });
      await awardApprovalPoints(tx, report);
      // 会社が「勤務先キャンセル」に直した時も、スタッフが報告した時と同じくキャンセル料を記録する（会社の確認待ち）
      await recordStaffReportedClientCancellation(tx, report);
    }

    return report;
  });
}

// 企業側の修正内容にスタッフが同意しない場合 — 差し戻し（REJECTED）に戻し、
// スタッフ自身が打刻・休憩を直して再提出できるようにする（企業が一方的に
// 数字を確定できないのと同じ考え方で、スタッフにも拒否する手段を残す）。
export const DISPUTED_CORRECTION_REASON =
  "会社の修正内容に同意できないとして差し戻されています。正しい時間に直して再提出してください。";

export async function disputeCorrectedWorkReport(params: { workReportId: string; staffUserId: string }) {
  const result = await prisma.workReport.updateMany({
    where: { id: params.workReportId, staffUserId: params.staffUserId, approvalStatus: "NEEDS_CONFIRMATION" },
    data: { approvalStatus: "REJECTED", rejectionReason: DISPUTED_CORRECTION_REASON },
  });
  if (result.count === 0) throw new Error("not_pending_confirmation");
  await addReportMessage(prisma, {
    workReportId: params.workReportId,
    author: "STAFF",
    kind: "DISPUTE",
    body: "修正内容が違います（同意しませんでした）",
    userId: params.staffUserId,
  });
}

// シフト外の勤務（緊急で出勤した等、シフトが作られていないまま働いた日）の
// 業務報告。報告と同時にシフト（createdVia=STAFF_REPORT）を作り、以降は通常の
// シフトの業務報告と全く同じ流れ（承認先の判定・給与/請求への反映）に乗せる。
// 勤務先は自社か、スタッフが配属されている依頼主のどちらか。
export async function submitUnscheduledWorkReport(params: {
  staffUserId: string;
  companyId: string;
  teamId?: string;
  companyRelationshipId?: string;
  date: string; // YYYY-MM-DD (JST)
  clockInTime: string; // HH:MM
  clockOutTime: string; // HH:MM
  breakMinutes: number;
  taskName?: string;
  comment?: string;
}) {
  if (params.date > todayJst()) throw new Error("future_date");
  if (!params.clockInTime || !params.clockOutTime || params.clockInTime === params.clockOutTime) {
    throw new Error("invalid_time_range");
  }

  if (params.companyRelationshipId) {
    const placement = await prisma.staffPlacement.findFirst({
      where: {
        staffUserId: params.staffUserId,
        active: true,
        companyRelationship: { id: params.companyRelationshipId, agencyCompanyId: params.companyId, status: "ACTIVE" },
      },
    });
    if (!placement) throw new Error("forbidden");
  }

  const date = new Date(`${params.date}T00:00:00.000Z`);

  const shift = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${params.staffUserId} || ':' || ${date.toISOString()}))`;
    const sameDay = await tx.shift.findMany({
      where: { staffUserId: params.staffUserId, date, status: "CONFIRMED" },
    });
    const overlapping = sameDay.filter((s) =>
      timeRangesOverlap(
        { startTime: params.clockInTime, endTime: params.clockOutTime, isAllDay: false, isUndecided: false },
        s,
      ),
    );
    // 同じ時間帯に既にシフトがあるなら、そちらの業務報告として出してもらう
    if (overlapping.length > 0) throw new Error("shift_exists");

    const created = await tx.shift.create({
      data: {
        companyId: params.companyId,
        teamId: params.teamId,
        staffUserId: params.staffUserId,
        source: params.companyRelationshipId ? "CLIENT" : "INHOUSE",
        companyRelationshipId: params.companyRelationshipId,
        taskName: params.taskName,
        date,
        startTime: params.clockInTime,
        endTime: params.clockOutTime,
        createdVia: "STAFF_REPORT",
      },
    });
    await releaseHeldShiftsOnReassign(tx, params.staffUserId, date);
    return created;
  });

  try {
    return await submitWorkReport({
      shiftId: shift.id,
      staffUserId: params.staffUserId,
      outcome: "WORKED",
      comment: params.comment,
      taskName: params.taskName,
      breakMinutes: params.breakMinutes,
      clockInTime: params.clockInTime,
      clockOutTime: params.clockOutTime,
    });
  } catch (error) {
    // 報告の作成に失敗した場合、報告の無いシフトだけが残らないよう取り消す
    await prisma.workReport.deleteMany({ where: { shiftId: shift.id } });
    await prisma.shift.delete({ where: { id: shift.id } });
    throw error;
  }
}

// ---- 打刻用QRを読み取った時の打刻 ----
// QRを読み取るだけで打刻する（Timeeなどに慣れた人が、読み取っただけで終わったと思って押し忘れないように）。
// ・勤務中のシフトがあれば勤務終了（勤務開始から間もない時は、読み間違いとみなして何もしない）
// ・まだ始めていない今日のシフトが1つなら勤務開始
// ・候補が複数なら本人に選んでもらう／今日のシフトが無ければ「シフトなしで勤務開始」を出す
export type QrPunchResult =
  | { kind: "clocked_in"; shiftId: string; time: string }
  | { kind: "clocked_out"; shiftId: string; time: string }
  | { kind: "already_working"; shiftId: string; since: string }
  | { kind: "choose" }
  // doneToday：今日のこの会社のシフトはもう勤務を終えている
  | { kind: "no_shift"; doneToday: boolean };

// 勤務開始からこの分数より前に読み取った時は、勤務終了にしない
export const QR_MIN_WORK_MINUTES = 10;
// 取り消せるのは、打刻からこの分数まで
export const QR_UNDO_MINUTES = 15;
// 夜をまたぐ勤務でも、勤務中とみなすのは勤務開始からこの時間まで（前日の押し忘れを今日の退勤にしない）
const IN_PROGRESS_MAX_HOURS = 16;

function inProgressReportWhere(now: Date) {
  return {
    clockIn: { not: null, gt: new Date(now.getTime() - IN_PROGRESS_MAX_HOURS * 3600e3) },
    clockOut: null,
    submittedAt: null,
    outcome: "WORKED" as const,
  };
}

export async function punchByQr(params: { staffUserId: string; companyId: string }): Promise<QrPunchResult> {
  const now = new Date();
  const today = new Date(`${todayJst()}T00:00:00.000Z`);
  const yesterday = new Date(today.getTime() - 24 * 3600e3);

  const working = await prisma.workReport.findMany({
    where: {
      ...inProgressReportWhere(now),
      staffUserId: params.staffUserId,
      shift: { companyId: params.companyId, staffUserId: params.staffUserId, status: "CONFIRMED", date: { gte: yesterday, lte: today } },
    },
  });
  if (working.length > 1) return { kind: "choose" };
  if (working.length === 1) {
    const r = working[0];
    if (now.getTime() - r.clockIn!.getTime() < QR_MIN_WORK_MINUTES * 60000) {
      return { kind: "already_working", shiftId: r.shiftId, since: jstHhmm(r.clockIn!) };
    }
    const out = await clockOut({ shiftId: r.shiftId, staffUserId: params.staffUserId, via: "QR" });
    return { kind: "clocked_out", shiftId: r.shiftId, time: jstHhmm(out.clockOut!) };
  }

  const notStarted = await prisma.shift.findMany({
    where: {
      staffUserId: params.staffUserId,
      companyId: params.companyId,
      status: "CONFIRMED",
      date: today,
      OR: [{ workReport: null }, { workReport: { clockIn: null, submittedAt: null } }],
    },
    select: { id: true },
  });
  if (notStarted.length > 1) return { kind: "choose" };
  if (notStarted.length === 1) {
    const r = await clockIn({ shiftId: notStarted[0].id, staffUserId: params.staffUserId, via: "QR" });
    return { kind: "clocked_in", shiftId: r.shiftId, time: jstHhmm(r.clockIn!) };
  }
  const doneToday = await prisma.shift.count({
    where: { staffUserId: params.staffUserId, companyId: params.companyId, status: "CONFIRMED", date: today, workReport: { clockIn: { not: null } } },
  });
  return { kind: "no_shift", doneToday: doneToday > 0 };
}

// シフトが無いまま来た時（急に入った・ダブルワークの人など）に、その場で勤務を始める。
// シフト外の勤務（createdVia=STAFF_REPORT）としてシフトを作り、勤務開始を記録する。
// 勤務終了・提出は普段のシフトと同じ。会社にはシフト外の勤務として確認待ちで届く。
export async function startUnscheduledWork(params: { staffUserId: string; companyId: string; teamId?: string; via?: ClockVia }) {
  const now = new Date();
  const date = new Date(`${todayJst()}T00:00:00.000Z`);
  const time = jstHhmm(now);
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${params.staffUserId} || ':' || ${date.toISOString()}))`;
    // どこかで勤務中なら、先にそちらを終えてもらう（二重に勤務中にしない）
    const working = await tx.workReport.findFirst({ where: { ...inProgressReportWhere(now), staffUserId: params.staffUserId } });
    if (working) throw new Error("already_working");
    const shift = await tx.shift.create({
      data: {
        companyId: params.companyId,
        teamId: params.teamId,
        staffUserId: params.staffUserId,
        source: "INHOUSE",
        date,
        startTime: time,
        endTime: time,
        createdVia: "STAFF_REPORT",
      },
    });
    await releaseHeldShiftsOnReassign(tx, params.staffUserId, date);
    const via = normalizeClockVia(params.via);
    await tx.workReport.create({
      data: { shiftId: shift.id, staffUserId: params.staffUserId, outcome: "WORKED", clockIn: now, clockInPunchedAt: now, clockInVia: via },
    });
    return { shiftId: shift.id, time };
  });
}

// QRで打刻した直後の「取り消す」。提出前・打刻から少しの間だけ。
// シフトなしで始めた勤務の勤務開始を取り消した時は、作ったシフトごと消す。
export async function undoQrPunch(params: { staffUserId: string; shiftId: string; kind: "clocked_in" | "clocked_out" }) {
  const report = await prisma.workReport.findUnique({ where: { shiftId: params.shiftId }, include: { shift: true } });
  if (!report || report.staffUserId !== params.staffUserId || report.submittedAt) throw new Error("cannot_undo");
  const limit = Date.now() - QR_UNDO_MINUTES * 60000;

  if (params.kind === "clocked_out") {
    if (!report.clockOut || report.clockOutVia !== "QR" || !report.clockOutPunchedAt || report.clockOutPunchedAt.getTime() < limit) {
      throw new Error("cannot_undo");
    }
    await prisma.workReport.update({
      where: { id: report.id },
      data: { clockOut: null, clockOutPunchedAt: null, clockOutVia: null, computedMinutes: 0 },
    });
    await syncUnscheduledShiftTimes(report.shiftId, report.clockIn, null);
    return;
  }

  if (!report.clockIn || report.clockOut || report.clockInVia !== "QR" || !report.clockInPunchedAt || report.clockInPunchedAt.getTime() < limit) {
    throw new Error("cannot_undo");
  }
  if (report.shift.createdVia === "STAFF_REPORT") {
    await prisma.$transaction([
      prisma.workReport.delete({ where: { id: report.id } }),
      prisma.shift.delete({ where: { id: report.shiftId } }),
    ]);
    return;
  }
  // 勤務中に入れた内容が無ければ、打刻前の状態（報告なし）に戻す
  const untouched = !report.taskName && !report.comment && report.breakMinutes === 0;
  if (untouched) {
    await prisma.workReport.delete({ where: { id: report.id } });
  } else {
    await prisma.workReport.update({ where: { id: report.id }, data: { clockIn: null, clockInPunchedAt: null, clockInVia: null } });
  }
}

function formatJstDateTime(date: Date) {
  const jst = new Date(date.getTime() + 9 * 60 * 60 * 1000);
  return `${jst.getUTCMonth() + 1}/${jst.getUTCDate()} ${jst.toISOString().slice(11, 16)}`;
}

function formatJstClock(date: Date) {
  return new Date(date.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(11, 16);
}

// スタッフ詳細の稼働履歴・カレンダーの日別詳細から開く、業務報告の詳細。
// 差し戻した後は承認待ち一覧から消えてしまい、理由を確認する場所が
// 無かったため、経緯（提出・時間修正・承認/差し戻し）とあわせて返す。
// 理由・修正の記録は最新の1回分しか保存していない。
// やりとりの機能を入れる前の差し戻し（最後の差し戻し理由だけ取り込んだもの）。今も差し戻し中でなければ、
// いつ・誰が差し戻したかは残っていない（承認者・承認日時はその後の承認で上書きされている）
export function isLegacyRejectMessage(messageId: string, approvalStatus: string | null | undefined) {
  return messageId.startsWith("wrm_rej_") && approvalStatus !== "REJECTED";
}

export async function getWorkReportDetail(shiftId: string, viewerCompanyId: string) {
  const shift = await prisma.shift.findUniqueOrThrow({
    where: { id: shiftId },
    include: {
      staff: true,
      companyRelationship: { include: { clientCompany: true } },
      workReport: { include: { approver: true, corrector: true, messages: { orderBy: { createdAt: "asc" } } } },
      cancellation: { select: { feeAmount: true, feeReviewPending: true, source: true, note: true } },
    },
  });
  const r = shift.workReport;
  // 差し戻しのやりとり（チャットのように出す）。書いた人の名前も付ける
  const messageUserIds = [...new Set((r?.messages ?? []).map((m) => m.userId).filter((id): id is string => Boolean(id)))];
  const messageUsers = messageUserIds.length
    ? new Map((await prisma.user.findMany({ where: { id: { in: messageUserIds } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]))
    : new Map<string, string>();
  const messages = (r?.messages ?? []).map((m) => {
    const legacy = isLegacyRejectMessage(m.id, r?.approvalStatus);
    return {
      id: m.id,
      author: m.author as "COMPANY" | "STAFF",
      kind: m.kind,
      body: m.body,
      at: legacy ? null : formatJstDateTime(m.createdAt),
      by: legacy ? null : ((m.userId ? messageUsers.get(m.userId) : null) ?? (m.author === "STAFF" ? shift.staff.name : null)),
      legacy,
    };
  });
  const revoker = r?.approvalRevokedByUserId
    ? await prisma.user.findUnique({ where: { id: r.approvalRevokedByUserId }, select: { name: true } })
    : null;
  const enterer = r?.enteredByCompanyUserId
    ? await prisma.user.findUnique({ where: { id: r.enteredByCompanyUserId }, select: { name: true } })
    : null;
  const submitted = Boolean(r && (r.submittedAt || r.approvalStatus !== "PENDING"));

  // sortAt：起きた順に並べ直すための時刻（修正のあとに出し直した時など、提出が後に来るように）
  const timeline: { label: string; at: string | null; by: string | null; note?: string; sortAt?: number }[] = [];
  if (r && submitted) {
    if (r.submittedAt) {
      // スタッフが出していない分を会社が代わりに入力したものは「会社が入力」
      timeline.push(
        r.enteredByCompanyUserId
          ? { label: "会社が入力", at: formatJstDateTime(r.submittedAt), by: enterer?.name ?? null, sortAt: r.submittedAt.getTime() }
          : { label: "提出", at: formatJstDateTime(r.submittedAt), by: shift.staff.name, sortAt: r.submittedAt.getTime() },
      );
    }
    if (r.approvalRevokedAt) {
      timeline.push({
        label: "承認を取り消し",
        at: formatJstDateTime(r.approvalRevokedAt),
        by: revoker?.name ?? null,
        sortAt: r.approvalRevokedAt.getTime(),
      });
    }
    if (r.correctedAt) {
      // 変えた項目が記録されていれば「勤務先を修正」など。記録の無い古いものは「会社が修正」
      timeline.push({
        label: r.correctionSummary ? `${r.correctionSummary}を修正` : "会社が修正",
        at: formatJstDateTime(r.correctedAt),
        by: r.corrector?.name ?? null,
        sortAt: r.correctedAt.getTime(),
      });
    }
    if (r.approvalStatus === "APPROVED" && r.approvedAt) {
      // スタッフが会社の修正を確認して確定したものは、その旨を出す
      const confirmedByStaff = r.approverUserId === shift.staffUserId;
      timeline.push({
        label: confirmedByStaff ? "スタッフが確認（これで合っています）" : "承認",
        at: formatJstDateTime(r.approvedAt),
        // 承認者が記録されていないのは、ログインせずに通知メールのリンクから承認したもの
        by: r.approver?.name ?? "通知メールのリンクから承認",
        sortAt: r.approvedAt.getTime(),
      });
    }
    if (r.approvalStatus === "REJECTED") {
      const disputed = r.rejectionReason === DISPUTED_CORRECTION_REASON;
      timeline.push(
        disputed
          ? {
              label: "差戻し",
              at: formatJstDateTime(r.updatedAt),
              by: shift.staff.name,
              note: "スタッフが修正内容に同意しませんでした（内容が違う）",
              sortAt: r.updatedAt.getTime(),
            }
          : {
              label: "差戻し",
              at: r.approvedAt ? formatJstDateTime(r.approvedAt) : null,
              by: r.approver?.name ?? null,
              note: r.rejectionReason ?? undefined,
              sortAt: r.approvedAt?.getTime(),
            },
      );
    }
    // 起きた順に並べる（時刻の無いものは最後）
    timeline.sort((a, b) => (a.sortAt ?? Infinity) - (b.sortAt ?? Infinity));
  }

  return {
    workReportId: r?.id ?? null,
    date: shift.date.toISOString().slice(0, 10),
    staffName: shift.staff.name,
    // 承認・修正をこの画面から行うときに使う
    shiftCompanyId: shift.companyId,
    companyRelationshipId: shift.companyRelationshipId,
    fromOrder: Boolean(shift.publicRecruitmentId),
    workplaceLabel:
      shift.source === "INHOUSE"
        ? "自社"
        : (shift.companyRelationship?.clientCompany?.name ?? shift.companyRelationship?.proxyName ?? "依頼主"),
    taskName: r?.taskName ?? shift.taskName,
    submitted,
    // まだ出していない、勤務した日を過ぎた（今日を含む）勤務は、会社が代わりに入力できる
    canCompanyEnter: !submitted && shift.date.toISOString().slice(0, 10) <= todayJst(),
    staffIsProxy: shift.staff.isProxy,
    outcome: submitted ? r!.outcome : null,
    approvalStatus: submitted ? r!.approvalStatus : null,
    clockIn: r?.clockIn ? formatJstClock(r.clockIn) : null,
    clockOut: r?.clockOut ? formatJstClock(r.clockOut) : null,
    // 打刻／QR／手入力の印（打刻の記録を始める前の報告はnull）
    clockSource: r && submitted ? clockSource(r) : null,
    breakMinutes: r?.breakMinutes ?? 0,
    computedMinutes: r?.computedMinutes ?? 0,
    timeCheck: r && submitted ? reportTimeCheck(r, shift) : { plannedLabel: null, warning: null },
    comment: r?.comment ?? null,
    // キャンセルの記録があるシフト：メモ（ここで書ける。キャンセル料・補償は請求書・給料明細を作る時に入れるか決める）
    // 派遣会社が書いたメモなので、依頼主には渡さない
    cancellation: shift.cancellation && shift.companyId === viewerCompanyId ? { note: shift.cancellation.note ?? "" } : null,
    timeline,
    messages,
    // 再提出されて承認待ちに戻った場合も、前回の差し戻し理由は参考に出す
    previousRejectionReason:
      submitted && r!.approvalStatus !== "REJECTED" && r!.rejectionReason
        ? r!.rejectionReason === DISPUTED_CORRECTION_REASON
          ? "スタッフが修正内容に同意しませんでした（内容が違う）"
          : r!.rejectionReason
        : null,
  };
}

export type WorkReportDetail = Awaited<ReturnType<typeof getWorkReportDetail>>;
