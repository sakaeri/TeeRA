"use server";

import { revalidatePath } from "next/cache";
import { requireCompanyAdminOrEditor } from "@/lib/auth/session";
import { canManage } from "@/lib/auth/permissions";
import { prisma } from "@/lib/prisma";
import { resolveClockIn, resolveClockOut } from "@/lib/reportTimes";
import {
  approveWorkReport,
  rejectWorkReport,
  correctAndReturnWorkReport,
  resolveApproverCompanyId,
  revokeWorkReportApproval,
  issuedDocumentsForShift,
} from "@/lib/domain/workReports";
import { notifyStaffWorkReportReturned } from "@/lib/domain/emailNotifications";

async function assertCanApprove(workReportId: string, companyId: string, teamId: string | null) {
  const report = await prisma.workReport.findUniqueOrThrow({
    where: { id: workReportId },
    include: { shift: true },
  });
  const approverCompanyId = await resolveApproverCompanyId(report.shiftId);
  if (approverCompanyId !== companyId) throw new Error("forbidden");
  return report;
}

// Next.jsは本番ビルドでServer Actionから素通しで投げた例外のmessageを
// 握りつぶしてしまう（セキュリティ上の既定動作）ため、ここで必ず捕まえて
// {status:"error"}として返す。これをせず投げっぱなしにすると、レース
// 条件（例: 別の管理者が既に処理した後の古い画面から操作した等）で
// エラー画面がそのまま表示されてしまう。
const WORKREPORT_ERROR_LABEL: Record<string, string> = {
  clock_in_out_required: "出勤・退勤の時刻を入れてください",
  forbidden: "権限がありません",
  not_pending_confirmation: "この業務報告は確認待ちの状態ではありません",
  not_pending: "この業務報告は既に処理されています。画面を更新してください。",
  not_approved: "この業務報告は承認済みではありません。画面を更新してください。",
  invalid_time_range: "出勤と退勤が同じ時刻です。時刻を見直してください",
  invalid_break: "休憩が勤務時間より長くなっています",
  workplace_locked: "このシフトは勤務先を変えられません（依頼主のオーダーから入ったシフトなど）",
};

export async function approveWorkReportAction(workReportId: string) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  try {
    const report = await assertCanApprove(workReportId, membership.companyId, null);
    if (!canManage(membership, report.shift.teamId)) throw new Error("forbidden");

    await approveWorkReport({ workReportId, approverUserId: userId });
    revalidatePath("/company/settings");
    revalidatePath("/company");
    return { status: "ok" as const };
  } catch (error) {
    if (error instanceof Error) {
      return { status: "error" as const, reason: WORKREPORT_ERROR_LABEL[error.message] ?? "処理に失敗しました" };
    }
    throw error;
  }
}

// 承認を取り消す前の確認：その報告が入っている発行済み・提出済みの書類
export async function issuedDocumentsForReportAction(workReportId: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  const report = await assertCanApprove(workReportId, membership.companyId, null);
  if (!canManage(membership, report.shift.teamId)) throw new Error("forbidden");
  return issuedDocumentsForShift(report.shiftId);
}

// 承認済みの業務報告を承認前に戻す（直して承認し直すため）
export async function revokeWorkReportApprovalAction(workReportId: string) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  try {
    const report = await assertCanApprove(workReportId, membership.companyId, null);
    if (!canManage(membership, report.shift.teamId)) throw new Error("forbidden");
    await revokeWorkReportApproval({ workReportId, userId });
    revalidatePath("/company");
    revalidatePath("/company/calendar");
    return { status: "ok" as const };
  } catch (error) {
    if (error instanceof Error) {
      return { status: "error" as const, reason: WORKREPORT_ERROR_LABEL[error.message] ?? "処理に失敗しました" };
    }
    throw error;
  }
}

export async function rejectWorkReportAction(workReportId: string, reason: string) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  try {
    const report = await assertCanApprove(workReportId, membership.companyId, null);
    if (!canManage(membership, report.shift.teamId)) throw new Error("forbidden");

    await rejectWorkReport({ workReportId, approverUserId: userId, reason });
    await notifyStaffWorkReportReturned(workReportId, "REJECTED").catch((err) => console.error("[notify] report rejected failed", err));
    revalidatePath("/company/settings");
    revalidatePath("/company");
    return { status: "ok" as const };
  } catch (error) {
    if (error instanceof Error) {
      return { status: "error" as const, reason: WORKREPORT_ERROR_LABEL[error.message] ?? "処理に失敗しました" };
    }
    throw error;
  }
}

// 差し戻し時に打刻・休憩時間を手修正する。企業側からは直接APPROVEDに
// できない — NEEDS_CONFIRMATIONに置き、スタッフの確認を経て初めて
// 確定する（ログインできない仮スタッフだけは、直したら承認済みになる。
// workReports.ts の correctAndReturnWorkReport 参照）。
export async function correctWorkReportAction(input: {
  workReportId: string;
  clockIn: string; // "HH:MM"
  clockOut: string; // "HH:MM"
  breakMinutes: number;
  // 勤務先も変える時（""＝社内）。省略すれば変えない
  companyRelationshipId?: string;
  // 業務内容も直す時。省略すれば変えない
  taskName?: string;
  // 結果を変える時（出勤で出された報告を当日キャンセル・欠勤に直す等）。省略すれば変えない
  outcome?: "WORKED" | "ABSENT" | "CANCELLED_BY_EMPLOYER";
}) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  try {
    const report = await assertCanApprove(input.workReportId, membership.companyId, null);
    if (!canManage(membership, report.shift.teamId)) throw new Error("forbidden");

    // 勤務先の変更：自社名義で、依頼主のオーダーから入ったものでないシフトだけ。行き先は社内か自社の依頼主
    let workplaceChange: { shiftId: string; companyRelationshipId: string | null; fromName: string } | undefined;
    const newRelId = input.companyRelationshipId === undefined ? undefined : input.companyRelationshipId || null;
    if (newRelId !== undefined && newRelId !== (report.shift.companyRelationshipId ?? null)) {
      const shift = await prisma.shift.findUniqueOrThrow({
        where: { id: report.shift.id },
        include: { companyRelationship: { include: { clientCompany: true } } },
      });
      if (shift.companyId !== membership.companyId || shift.publicRecruitmentId) throw new Error("workplace_locked");
      if (newRelId) {
        const rel = await prisma.companyRelationship.findUnique({ where: { id: newRelId } });
        if (!rel || rel.agencyCompanyId !== membership.companyId) throw new Error("forbidden");
      }
      workplaceChange = {
        shiftId: shift.id,
        companyRelationshipId: newRelId,
        fromName: shift.companyRelationship
          ? (shift.companyRelationship.clientCompany?.name ?? shift.companyRelationship.proxyName ?? "依頼主")
          : "社内",
      };
    }

    // 打刻時刻はJSTの壁時計として入力される（このアプリの日付/時刻はすべて
    // JST前提）。
    const day = report.shift.date.toISOString().slice(0, 10);
    const outcome =
      input.outcome === "ABSENT" || input.outcome === "CANCELLED_BY_EMPLOYER" || input.outcome === "WORKED" ? input.outcome : undefined;
    const nonWorked = outcome === "ABSENT" || outcome === "CANCELLED_BY_EMPLOYER";
    // 出勤に直す時は時刻が要る（欠勤・キャンセルなら時刻は使わない）
    if (!nonWorked && (!/^\d{2}:\d{2}$/.test(input.clockIn) || !/^\d{2}:\d{2}$/.test(input.clockOut))) throw new Error("clock_in_out_required");
    // 退勤が出勤より前の時刻なら、日をまたぐ勤務（夜勤）とみなす
    const clockIn = resolveClockIn(day, nonWorked ? "00:00" : input.clockIn, report.clockIn);
    const clockOut = resolveClockOut(clockIn, nonWorked ? "00:00" : input.clockOut);
    const breakMinutes = Math.max(0, Math.round(Number(input.breakMinutes) || 0));
    if (!nonWorked) {
      const rawMinutes = Math.round((clockOut.getTime() - clockIn.getTime()) / 60000);
      if (rawMinutes <= 0) throw new Error("invalid_time_range");
      if (breakMinutes >= rawMinutes) throw new Error("invalid_break");
    }
    const result = await correctAndReturnWorkReport({
      outcome,
      workReportId: input.workReportId,
      correctedByUserId: userId,
      clockIn,
      clockOut,
      breakMinutes,
      workplaceChange,
      taskName: input.taskName === undefined ? undefined : input.taskName.trim() || null,
    });
    if (result === "WAITING_STAFF") {
      await notifyStaffWorkReportReturned(input.workReportId, "CORRECTED").catch((err) => console.error("[notify] report corrected failed", err));
    }
    revalidatePath("/company/settings");
    revalidatePath("/company");
    return { status: "ok" as const, result };
  } catch (error) {
    if (error instanceof Error) {
      return { status: "error" as const, reason: WORKREPORT_ERROR_LABEL[error.message] ?? "処理に失敗しました" };
    }
    throw error;
  }
}

// 「月末にまとめて」の依頼主の分などを、一覧からまとめて承認する（1件ずつ同じ確認をして承認）
export async function approveWorkReportsAction(workReportIds: string[]) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  let approved = 0;
  for (const workReportId of workReportIds) {
    try {
      const report = await assertCanApprove(workReportId, membership.companyId, null);
      if (!canManage(membership, report.shift.teamId)) continue;
      await approveWorkReport({ workReportId, approverUserId: userId });
      approved += 1;
    } catch {
      // 既に処理済みなどは飛ばす
    }
  }
  revalidatePath("/company/settings");
  revalidatePath("/company");
  return { status: "ok" as const, approved };
}

// 「時間・勤務先を直す」で選べる業務内容：シフトの会社の単価に登録されている業務内容を勤務先ごとに
// （キーはcompanyRelationshipId、社内は ""）。取引先の項目名に合わせるため単価の項目だけを出す。
export async function listCorrectionTaskNamesAction(workReportId: string): Promise<Record<string, string[]>> {
  const { membership } = await requireCompanyAdminOrEditor();
  const report = await assertCanApprove(workReportId, membership.companyId, null);
  if (!canManage(membership, report.shift.teamId)) throw new Error("forbidden");
  const rates = await prisma.companyPlacementRate.findMany({
    where: { companyId: report.shift.companyId },
    select: { companyRelationshipId: true, taskName: true },
    orderBy: { createdAt: "asc" },
  });
  const map: Record<string, string[]> = {};
  for (const r of rates) {
    const key = r.companyRelationshipId ?? "";
    map[key] = map[key] ?? [];
    if (!map[key].includes(r.taskName)) map[key].push(r.taskName);
  }
  return map;
}
