import { reportTimeCheck } from "@/lib/reportTimeCheck";
import { timeRangeLabel } from "@/lib/timeRangeLabel";
import "server-only";
import { randomBytes, createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { todayJst } from "@/lib/date";
import { isMonthlyApprovalDeferred } from "@/lib/reportApprovalTiming";
import {
  sendWorkReportDigestEmail,
  sendShiftRequestDigestEmail,
  sendPromoOrderEmail,
  sendShiftReminderEmail,
  sendUnsubmittedWorkReportReminderEmail,
  sendContractConsentReminderEmail,
  sendClientCancellationEmail,
  sendShiftTimeChangedEmail,
  sendClientTimeChangeEmail,
  sendRecruitmentAnnouncementEmail,
  sendStaffShiftNoticeEmail,
  sendClientOrderEmail,
} from "@/lib/email";
import type { RecruitmentCancelImpact } from "@/lib/domain/cancellation";
import { sendPushToUser, sendPushToUsers } from "@/lib/push";
import { createEmailLoginUrl } from "@/lib/domain/accountSecurity";

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const APPROVE_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7日

function generateToken() {
  return randomBytes(24).toString("base64url");
}
function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}
function absoluteUrl(path: string) {
  const base = process.env.NEXTAUTH_URL ?? "http://localhost:3000";
  return `${base}${path}`;
}

// 本人宛てのメールのボタン：押したらそのまま本人としてログインして開く（24時間有効）
function personalUrl(userId: string, path: string) {
  return createEmailLoginUrl(userId, path);
}

// 会社・チームの通知先メール宛てのボタン。通知先がその会社に所属する人のログイン用メールと
// 同じなら、その人としてそのまま開けるようにする（共有の受信箱なら、今まで通りログインして開く）。
async function inboxUrl(companyId: string, email: string, path: string) {
  const user = await prisma.user.findFirst({
    where: { email, isProxy: false, companyMemberships: { some: { companyId } } },
    select: { id: true },
  });
  return user ? createEmailLoginUrl(user.id, path) : absoluteUrl(path);
}

function shiftTimeLabel(shift: { isAllDay: boolean; isUndecided: boolean; startTime: string | null; endTime: string | null }) {
  if (shift.isUndecided) return "未定";
  if (shift.isAllDay) return "終日";
  return timeRangeLabel(shift.startTime, shift.endTime);
}

// 公開募集（オーダー/公開どちらも）経由のシフトのみ、応募条件/服装/持ち物/
// 集合場所などの詳細をリマインドメールにも載せる — 募集ページを開き直さ
// なくても当日必要な持ち物・服装を確認できるようにするため。
// 会社がシフトを作る時に書いた「スタッフへの備考」（shiftNote）があれば、画面と同じくそちらを出す。
function recruitmentEmailDetails(recruitment: { note: string | null; extraItems: unknown } | null, shiftNote: string | null) {
  if (!recruitment) return { recruitmentNote: shiftNote, recruitmentExtraItems: [] };
  return {
    recruitmentNote: shiftNote ?? recruitment.note,
    recruitmentExtraItems: recruitment.extraItems as { label: string; value: string }[],
  };
}

// プッシュ通知は（会社の共有受信箱宛のメールと違い）ログイン中の本部
// 管理者/編集者の端末にしか届けられないため、送信先はその会社の
// COMPANY_ADMIN/COMPANY_EDITORのuserId一覧に読み替える。
async function companyAdminUserIds(companyId: string) {
  const members = await prisma.companyMembership.findMany({
    where: { companyId, role: { in: ["COMPANY_ADMIN", "COMPANY_EDITOR"] } },
    select: { userId: true },
  });
  return members.map((m) => m.userId);
}

// チーム宛の通知（業務報告の提出・シフト希望の未確定）をプッシュで届ける
// 先 — そのチームのTEAM_MANAGER/TEAM_LEADERのuserId一覧。
async function teamManagerUserIds(teamId: string) {
  const members = await prisma.teamMembership.findMany({
    where: { teamId, role: { in: ["TEAM_MANAGER", "TEAM_LEADER"] } },
    select: { userId: true },
  });
  return members.map((m) => m.userId);
}

function formatJstTime(date: Date) {
  return new Intl.DateTimeFormat("ja-JP", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Tokyo",
  }).format(date);
}

// 業務報告に表示する時間は、シフトの予定時刻ではなく実際の打刻時刻を優先
// する（打刻がない場合のみ予定時刻にフォールバック）。
function reportTimeLabel(
  report: { clockIn: Date | null; clockOut: Date | null },
  shift: { isAllDay: boolean; isUndecided: boolean; startTime: string | null; endTime: string | null },
) {
  if (report.clockIn && report.clockOut) {
    return `${formatJstTime(report.clockIn)}〜${formatJstTime(report.clockOut)}`;
  }
  return shiftTimeLabel(shift);
}

// 欠勤・勤務先からのキャンセルはtimeLabelが予定時刻や「未定」にフォール
// バックするだけで結果自体が伝わらない（メール・承認確認ページどちらも
// 見た目上は普通の出勤報告と区別がつかなかった）ため、outcomeを別枠で
// はっきり伝える。WORKEDの場合はnull（従来通り時間だけ見せる）。
const NON_WORKED_OUTCOME_LABEL: Record<string, string> = {
  ABSENT: "欠勤",
  CANCELLED_BY_EMPLOYER: "勤務先からのキャンセル",
};
function reportOutcomeLabel(report: { outcome: string }): string | null {
  return NON_WORKED_OUTCOME_LABEL[report.outcome] ?? null;
}

// 日付(date列, @db.Date)＋"HH:mm"文字列を、そのカレンダー日のJST時刻として
// 実際のDateに合成する（withJstTimeと同じ考え方 — workReports.ts内は非公開
// なのでここでも小さく複製する。日付をまたぐシフトの終業側には使わない）。
function combineJstDateTime(date: Date, hhmm: string): Date {
  const [h, m] = hhmm.split(":").map(Number);
  const jst = new Date(date.getTime() + JST_OFFSET_MS);
  return new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate(), h, m) - JST_OFFSET_MS);
}

// ①業務報告が届いたら、チームのマネージャー・リーダー（チームの無いシフトは本部）へ
// すぐプッシュ通知する。メールは1日1回のまとめ（runWorkReportDigests）で送る。
// 知らせる相手は承認する会社（依頼主がTeeRAを使っている現場なら依頼主、それ以外は自社）。
// kind：SUBMITTED＝届いた／RESUBMITTED＝差し戻した報告を直して出し直した／DISPUTED＝会社の修正に「内容が違う」と返した
export async function notifyCompanyOfWorkReportSubmission(workReportId: string, kind: "SUBMITTED" | "RESUBMITTED" | "DISPUTED" = "SUBMITTED") {
  const report = await prisma.workReport.findUnique({
    where: { id: workReportId },
    include: { staff: true, shift: { include: { team: true } } },
  });
  if (!report) {
    console.log(`[email-notif] report not found for workReportId=${workReportId}`);
    return;
  }

  const { resolveApproverCompanyId } = await import("@/lib/domain/workReports");
  const approverCompanyId = await resolveApproverCompanyId(report.shiftId);
  // チームはシフトを持つ会社のもの。依頼主が承認する時は依頼主の本部へ
  const team = approverCompanyId === report.shift.companyId ? report.shift.team : null;
  const date = report.shift.date.toISOString().slice(0, 10);

  // メールは届くたびには送らず、会社が選んだ時刻に1日1回まとめて送る（runWorkReportDigests）。
  // プッシュ通知はこれまで通りすぐ届ける。
  const pushTargetUserIds = team ? await teamManagerUserIds(team.id) : await companyAdminUserIds(approverCompanyId);
  await sendPushToUsers(pushTargetUserIds, {
    title: { SUBMITTED: "業務報告が届きました", RESUBMITTED: "直した業務報告が届きました", DISPUTED: "業務報告の修正に「内容が違う」と返事がありました" }[kind],
    body: `${report.staff.name}さん（${date}）`,
    // 「内容が違う」と返された報告は、本人が出し直すまで承認待ちの一覧に無いので、その日のカレンダーを開く
    url: kind === "DISPUTED" ? `/company/calendar?date=${date}` : "/company/settings?tab=workreports",
  });
}

// 会社が「休みで確定」した休み希望を、スタッフが取り消したらすぐプッシュで知らせる
// （確定した休みを前提に組んだ予定が変わるため）。チームのマネージャー・リーダー（チームが無ければ本部）へ
// スタッフが業務報告で別の勤務先に振り替えた時、元の勤務先（本アカウントの依頼主）に知らせる（プッシュのみ）
export async function notifyClientOfStaffTransfer(params: { clientCompanyId: string; staffUserId: string; date: Date }) {
  const staff = await prisma.user.findUnique({ where: { id: params.staffUserId }, select: { name: true } });
  if (!staff) return;
  const date = params.date.toISOString().slice(0, 10);
  const [, m, d] = date.split("-").map(Number);
  await sendPushToUsers(await companyAdminUserIds(params.clientCompanyId), {
    title: "スタッフが別の現場に振り替わりました",
    body: `${staff.name}さん・${m}/${d}（派遣会社に確認してください）`,
    url: `/company/calendar?date=${date}`,
  });
}

export async function notifyCompanyOfConfirmedOffCancelled(params: {
  companyId: string;
  teamId: string | null;
  staffUserId: string;
  date: Date;
}) {
  const staff = await prisma.user.findUnique({ where: { id: params.staffUserId }, select: { name: true } });
  if (!staff) return;
  const date = params.date.toISOString().slice(0, 10);
  const [, m, d] = date.split("-").map(Number);
  const pushTargetUserIds = params.teamId ? await teamManagerUserIds(params.teamId) : await companyAdminUserIds(params.companyId);
  await sendPushToUsers(pushTargetUserIds, {
    title: "確定した休みが取り消されました",
    body: `${staff.name}さん・${m}/${d}（出勤できるようになりました）`,
    url: `/company/calendar?date=${date}`,
  });
}

// 募集（オーダー）にスタッフが応募したら、募集を出したチームのマネージャー・リーダー
// （チームの無い募集は本部の管理者・編集者）へプッシュ通知だけ送る（メールは送らない）。
// 押すとカレンダーのその日の詳細が開く。
export async function notifyCompanyOfRecruitmentEntry(params: { recruitmentId: string; staffUserId: string }) {
  const recruitment = await prisma.publicRecruitment.findUnique({
    where: { id: params.recruitmentId },
    include: { entries: { where: { status: { not: "REJECTED" } }, select: { id: true } } },
  });
  const staff = await prisma.user.findUnique({ where: { id: params.staffUserId }, select: { name: true } });
  if (!recruitment || !staff) return;
  const date = recruitment.date.toISOString().slice(0, 10);
  const [, m, d] = date.split("-").map(Number);
  const pushTargetUserIds = recruitment.teamId
    ? await teamManagerUserIds(recruitment.teamId)
    : await companyAdminUserIds(recruitment.companyId);
  await sendPushToUsers(pushTargetUserIds, {
    title: "募集に応募がありました",
    body: `${staff.name}さん・${m}/${d} ${recruitment.title}（${recruitment.entries.length}/${recruitment.maxEntries}名）`,
    url: `/company/calendar?date=${date}`,
  });
  // 派遣会社から配属されているスタッフが自分でエントリーした場合（シフトは派遣会社名義）は、
  // 派遣会社の本部にも知らせる
  const shift = await prisma.shift.findFirst({
    where: { publicRecruitmentId: recruitment.id, staffUserId: params.staffUserId, status: "CONFIRMED" },
    orderBy: { createdAt: "desc" },
    select: { companyId: true },
  });
  if (shift && shift.companyId !== recruitment.companyId) {
    const company = await prisma.company.findUnique({ where: { id: recruitment.companyId }, select: { name: true } });
    await sendPushToUsers(await companyAdminUserIds(shift.companyId), {
      title: "依頼主のオーダーにエントリーがありました",
      body: `${staff.name}さん・${m}/${d} ${company?.name ?? "依頼主"} ${recruitment.title}`,
      url: `/company/calendar?date=${date}`,
    });
  }
}

// ③販促品の受注が入ったら即メール。
export async function notifyCompanyOfPromoOrder(redemptionId: string) {
  const redemption = await prisma.promoRedemption.findUnique({
    where: { id: redemptionId },
    include: { staff: true, promoItem: { include: { company: true } } },
  });
  if (!redemption) return;

  const company = redemption.promoItem.company;
  if (!company.notificationEmail) return;

  await sendPromoOrderEmail(company.notificationEmail, {
    companyName: company.name,
    staffName: redemption.staff.name,
    itemName: redemption.promoItem.name,
    reviewUrl: await inboxUrl(company.id, company.notificationEmail, "/company/settings?tab=promo"),
  });
}

// APPROVE_WORK_REPORTトークンの検証のみ（消費はしない）— メール内リンクを
// 開いた時点の確認画面表示用。メールプリフェッチ（セキュリティスキャナ等）
// によるGETだけでは承認が進まないよう、実際の承認は別途この画面のボタンを
// 押した時のPOST（Server Action）でのみ行う。
export async function getApproveWorkReportTokenInfo(token: string) {
  const record = await prisma.accountActionToken.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { workReport: { include: { staff: true, shift: { include: { company: true } } } } },
  });
  if (!record || record.kind !== "APPROVE_WORK_REPORT" || !record.workReport) return null;
  const { resolveApproverCompanyId } = await import("@/lib/domain/workReports");
  if ((record.companyId ?? record.workReport.shift.companyId) !== (await resolveApproverCompanyId(record.workReport.shiftId))) return null;

  return {
    valid: !record.usedAt && record.expiresAt >= new Date() && record.workReport.approvalStatus === "PENDING",
    alreadyUsed: Boolean(record.usedAt) || record.workReport.approvalStatus !== "PENDING",
    expired: record.expiresAt < new Date(),
    workReportId: record.workReport.id,
    staffName: record.workReport.staff.name,
    companyName: record.workReport.shift.company.name,
    date: record.workReport.shift.date.toISOString().slice(0, 10),
    timeLabel: reportTimeLabel(record.workReport, record.workReport.shift),
    timeCheck: reportTimeCheck(record.workReport, record.workReport.shift),
    outcomeLabel: reportOutcomeLabel(record.workReport),
    taskLabel: record.workReport.taskName ?? record.workReport.shift.taskName ?? "（未指定）",
  };
}

// 実際の承認はこちらでのみ行う（確認画面のボタンからのみ呼ばれる）。
// viewerUserIdは確認画面を開いている人（ログイン中なら）。承認する会社の
// メンバーであれば承認者として記録する（未ログインならリンクからの承認として
// 承認者は空のまま）。
export async function consumeApproveWorkReportToken(token: string, viewerUserId?: string) {
  const record = await prisma.accountActionToken.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { workReport: { include: { shift: { select: { companyId: true } } } } },
  });
  if (!record || record.kind !== "APPROVE_WORK_REPORT" || record.usedAt || record.expiresAt < new Date() || !record.workReport) {
    throw new Error("invalid_or_expired_token");
  }

  const { approveWorkReport, resolveApproverCompanyId } = await import("@/lib/domain/workReports");
  // 承認する会社に送ったリンクだけを受け付ける（依頼主が承認する報告を、派遣会社のリンクからは承認できない）
  const approverCompanyId = await resolveApproverCompanyId(record.workReport.shiftId);
  if ((record.companyId ?? record.workReport.shift.companyId) !== approverCompanyId) throw new Error("invalid_or_expired_token");
  let approverUserId: string | undefined;
  if (viewerUserId) {
    const membership = await prisma.companyMembership.findFirst({
      where: { userId: viewerUserId, companyId: approverCompanyId },
    });
    if (membership) approverUserId = viewerUserId;
  }
  await approveWorkReport({ workReportId: record.workReport.id, approverUserId });
  await prisma.accountActionToken.update({ where: { id: record.id }, data: { usedAt: new Date() } });
}

// ②シフト希望のたまり — 1件でも確定待ちがあれば、毎日1回のCronでまとめて
// お知らせする（しきい値なし。既存のダッシュボードの「やることリスト」と
// 同じ条件：PENDINGかつ希望日が1日でも今日以降残っているもの）。
export async function runShiftRequestDigest() {
  const today = new Date(`${todayJst()}T00:00:00.000Z`);
  // メール（notificationEmail宛）だけでなくpush（ログイン中の本部管理者/
  // 編集者宛）でも届けるようになったため、notificationEmail未設定の会社も
  // 対象に含める。
  const companies = await prisma.company.findMany({
    select: { id: true, name: true, notificationEmail: true },
  });

  // メール・プッシュから開いたとき、ダッシュボードの「未確定シフト」の一覧を開いた状態にする
  const digestUrl = "/company?open=unconfirmed";
  for (const company of companies) {
    // ダッシュボードの「未確定シフト」と同じく、出勤希望と、まだ確認していない休み希望を数える
    const requests = await prisma.shiftRequest.findMany({
      where: { companyId: company.id, status: "PENDING", OR: [{ desire: "WORK" }, { acknowledgedAt: null }] },
      select: { staffUserId: true, dates: true },
    });
    const pending = requests.filter((r) => r.dates.some((d) => d >= today));
    const totalCount = pending.length;
    if (totalCount === 0) continue;

    // 会社全体の集計はこれまでどおり本部へ（メール＋本部管理者/編集者への
    // プッシュ）。チームごとの内訳は本部へは送らず、下でチームごとに
    // 個別に届ける（本部は全体件数だけ把握できればよく、関係ないチームの
    // 内訳で受信箱・プッシュが埋まらないようにする）。
    if (company.notificationEmail) {
      await sendShiftRequestDigestEmail(
        company.notificationEmail,
        company.name,
        totalCount,
        await inboxUrl(company.id, company.notificationEmail, digestUrl),
      );
    }
    await sendPushToUsers(await companyAdminUserIds(company.id), {
      title: "未確定のシフト希望があります",
      body: `${company.name}：${totalCount}件`,
      url: digestUrl,
    });

    // チームは、希望を出した時点ではなく今そのスタッフが入っているチームで決める
    // （チームを移ったスタッフの分が前のチームに届かないように）。複数のチームに
    // 入っていれば、それぞれのチームに数える。
    const staffTeams = await prisma.teamMembership.findMany({
      where: { userId: { in: [...new Set(pending.map((r) => r.staffUserId))] }, team: { companyId: company.id } },
      select: { userId: true, teamId: true },
    });
    const teamIdsByStaff = new Map<string, string[]>();
    for (const m of staffTeams) teamIdsByStaff.set(m.userId, [...(teamIdsByStaff.get(m.userId) ?? []), m.teamId]);
    const countByTeamId = new Map<string, number>();
    for (const r of pending) {
      for (const teamId of new Set(teamIdsByStaff.get(r.staffUserId) ?? [])) {
        countByTeamId.set(teamId, (countByTeamId.get(teamId) ?? 0) + 1);
      }
    }
    for (const [teamId, count] of countByTeamId) {
      const team = await prisma.team.findUnique({ where: { id: teamId }, select: { name: true, notificationEmail: true } });
      if (!team) continue;
      const label = `${company.name}（${team.name}）`;
      if (team.notificationEmail) {
        await sendShiftRequestDigestEmail(team.notificationEmail, label, count, await inboxUrl(company.id, team.notificationEmail, digestUrl));
      }
      // マネージャー/リーダーには、プッシュ通知を受け取れる端末があればプッシュで、
      // 無ければ本人のメールアドレスに送る（チームの通知メール未設定でも届くように）
      const managerIds = await teamManagerUserIds(teamId);
      const withPush = await prisma.pushSubscription.findMany({
        where: { userId: { in: managerIds } },
        select: { userId: true },
        distinct: ["userId"],
      });
      const pushIds = new Set(withPush.map((p) => p.userId));
      await sendPushToUsers([...pushIds], {
        title: "未確定のシフト希望があります",
        body: `${team.name}：${count}件`,
        url: digestUrl,
      });
      const mailTargets = await prisma.user.findMany({
        where: { id: { in: managerIds.filter((id) => !pushIds.has(id)) }, isProxy: false },
        select: { id: true, email: true },
      });
      for (const user of mailTargets) {
        if (user.email === team.notificationEmail) continue;
        await sendShiftRequestDigestEmail(user.email, label, count, await personalUrl(user.id, digestUrl));
      }
    }
  }
}

// メール・通知に出す勤務先。依頼主の現場のシフトは依頼主（未登録の依頼主は登録名）、
// それ以外は自社。以前はいつも自社（雇っている会社）の名前を出していたため、
// 依頼主の現場のシフトでも勤務先が自社の名前になっていた。
function shiftWorkplaceName(shift: {
  company: { name: string };
  companyRelationship: { proxyName: string | null; clientCompany: { name: string } | null } | null;
}) {
  return shift.companyRelationship?.clientCompany?.name ?? shift.companyRelationship?.proxyName ?? shift.company.name;
}

// ④勤務開始1時間前リマインド（終日シフトは当日朝6:00以降にリマインド）
// — 5〜10分おきのCronから呼ばれる想定だったが、実際にはGitHub Actionsの
// 高頻度スケジュールは公式に間引かれ、数時間おきにしか実行されないことが
// ある（実際にこれが原因で終日シフトの6:00リマインドが丸ごと届かない
// 事故が発生した）。「ちょうど◯分前/◯時ちょうど」という狭い時刻一致では
// その狭い窓をCronの実行タイミングが外れただけで通知が消えてしまうため、
// 「基準時刻を過ぎていて、まだ送っていなければ送る」という判定に緩めて
// いる。二重送信を避けるため、対象シフトにはreminderSentAtを記録する。
export async function runShiftStartReminders(now = new Date()) {
  const todayStr = new Date(now.getTime() + JST_OFFSET_MS).toISOString().slice(0, 10);
  const tomorrow = new Date(`${todayStr}T00:00:00.000Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);

  // 開始1時間前〜開始2時間後を対象にする。SupabaseのCronで5分おきに動くので、
  // 通常は開始の1時間前（〜55分前）に届く（以前は数時間おきにしか動かない
  // 前提で4時間前から送っていたため、8:00出勤に4:00に届いていた）。
  // 開始2時間を過ぎたら今更感があるので諦める。
  const REMIND_BEFORE_MS = 60 * 60 * 1000;
  const GIVE_UP_AFTER_MS = 2 * 60 * 60 * 1000;

  const candidates = await prisma.shift.findMany({
    where: {
      status: "CONFIRMED",
      isUndecided: false,
      isAllDay: false,
      startTime: { not: null },
      reminderSentAt: null,
      date: { gte: new Date(`${todayStr}T00:00:00.000Z`), lte: tomorrow },
    },
    include: { staff: true, company: true, publicRecruitment: true, companyRelationship: { include: { clientCompany: true } } },
  });

  for (const shift of candidates) {
    if (!shift.startTime) continue;
    const startAt = combineJstDateTime(shift.date, shift.startTime);
    const remindAt = new Date(startAt.getTime() - REMIND_BEFORE_MS);
    const giveUpAt = new Date(startAt.getTime() + GIVE_UP_AFTER_MS);
    if (now < remindAt || now > giveUpAt) continue;
    if (shift.staff.isProxy || shift.staff.shiftReminderOptOut) continue;

    await prisma.shift.update({ where: { id: shift.id }, data: { reminderSentAt: new Date() } });
    await sendShiftReminderEmail(shift.staff.email, {
      staffName: shift.staff.name,
      companyName: shiftWorkplaceName(shift),
      date: shift.date.toISOString().slice(0, 10),
      timeLabel: shiftTimeLabel(shift),
      taskLabel: shift.taskName,
      appUrl: await personalUrl(shift.staffUserId, "/staff/timecard?focus=today"),
      ...recruitmentEmailDetails(shift.publicRecruitment, shift.noteForStaff ? shift.note : null),
    });
    await sendPushToUser(shift.staffUserId, {
      title: "まもなくシフト開始です",
      body: `${shift.date.toISOString().slice(0, 10)} ${shiftTimeLabel(shift)}${shift.taskName ? " " + shift.taskName : ""}`,
      url: "/staff/timecard?focus=today",
    });
  }

  // 終日・時間未定のシフトは「開始時刻の◯時間前」という基準が使えないため、
  // 当日朝6:00以降ならいつでも対象にする（同じ理由で「6:00ちょうど」に固定
  // しない）。以前は時間未定のシフトがどちらの対象にも入らず、朝のリマインドが
  // 一切届いていなかった。
  const nowJstMinutesOfDay = Math.floor((now.getTime() + JST_OFFSET_MS) / 60000) % (24 * 60);
  if (nowJstMinutesOfDay >= 6 * 60) {
    const allDayCandidates = await prisma.shift.findMany({
      where: {
        status: "CONFIRMED",
        OR: [{ isAllDay: true }, { isUndecided: true }, { startTime: null }],
        reminderSentAt: null,
        date: { gte: new Date(`${todayStr}T00:00:00.000Z`), lt: tomorrow },
      },
      include: { staff: true, company: true, publicRecruitment: true, companyRelationship: { include: { clientCompany: true } } },
    });

    for (const shift of allDayCandidates) {
      if (shift.staff.isProxy || shift.staff.shiftReminderOptOut) continue;
      await prisma.shift.update({ where: { id: shift.id }, data: { reminderSentAt: new Date() } });
      await sendShiftReminderEmail(shift.staff.email, {
        staffName: shift.staff.name,
        companyName: shiftWorkplaceName(shift),
        date: shift.date.toISOString().slice(0, 10),
        timeLabel: shiftTimeLabel(shift),
        taskLabel: shift.taskName,
        appUrl: await personalUrl(shift.staffUserId, "/staff/timecard?focus=today"),
        isAllDay: true,
        ...recruitmentEmailDetails(shift.publicRecruitment, shift.noteForStaff ? shift.note : null),
      });
      await sendPushToUser(shift.staffUserId, {
        title: "本日のシフトがあります",
        body: `${shift.date.toISOString().slice(0, 10)} ${shiftTimeLabel(shift)}${shift.taskName ? " " + shift.taskName : ""}`,
        url: "/staff/timecard?focus=today",
      });
    }
  }
}

// 退勤から3時間たっても業務報告が出ていなければ、本人にプッシュ通知で
// 知らせる（1件につき1回だけ）。5分おきのリマインドと一緒に動かす。
// Cronが間引かれても拾えるよう「3時間を過ぎていて未送信なら送る」判定にし、
// 古すぎるもの（2日以上前の退勤）は今更なので対象外にする（初回の一斉送信も防ぐ）。
// 当日20時のリマインドと合わせて、未提出のプッシュは1シフトにつき1回だけ
// （どちらかが送ったらShift.reportReminderSentAtを付け、もう片方は送らない）。
export async function runUnsubmittedReportPushReminders() {
  const now = Date.now();
  const reports = await prisma.workReport.findMany({
    where: {
      submittedAt: null,
      submitReminderSentAt: null,
      clockOut: { lte: new Date(now - 3 * 60 * 60 * 1000), gte: new Date(now - 2 * 24 * 60 * 60 * 1000) },
      shift: { status: "CONFIRMED", reportReminderSentAt: null },
      staff: { isProxy: false },
    },
    include: { shift: { include: { company: true } } },
  });

  for (const report of reports) {
    await prisma.workReport.update({ where: { id: report.id }, data: { submitReminderSentAt: new Date() } });
    await prisma.shift.update({ where: { id: report.shiftId }, data: { reportReminderSentAt: new Date() } });
    await sendPushToUser(report.staffUserId, {
      title: "業務報告がまだ提出されていません",
      body: `${report.shift.date.toISOString().slice(0, 10)} ${report.shift.company.name}の業務報告を提出してください`,
      url: "/staff/timecard",
    });
  }
}

// 当日20時になっても業務報告が提出されていないシフトを、本人にプッシュ
// 通知で知らせる（メールは週1回のまとめだけにする）。退勤の打刻を忘れた日は
// 「退勤3時間後」のリマインドが動かないため、その取りこぼしをここで拾う。
// 「退勤3時間後」をすでに送ったシフトには送らない（未提出のプッシュは1シフト1回だけ）。
// Cronが間引かれても拾えるよう「20時を過ぎていて未送信なら送る」判定にし、
// 対象は当日分だけにする（翌日以降は週次のまとめメールに任せる）。
// まだ勤務中（終了予定が今より後）のシフトは対象外。
export async function runEveningUnsubmittedReminders(now = new Date()) {
  const nowJstMinutesOfDay = Math.floor((now.getTime() + JST_OFFSET_MS) / 60000) % (24 * 60);
  if (nowJstMinutesOfDay < 20 * 60) return;
  const nowHHMM = `${String(Math.floor(nowJstMinutesOfDay / 60)).padStart(2, "0")}:${String(nowJstMinutesOfDay % 60).padStart(2, "0")}`;
  const todayStr = new Date(now.getTime() + JST_OFFSET_MS).toISOString().slice(0, 10);
  const today = new Date(`${todayStr}T00:00:00.000Z`);
  // 日をまたぐ夜勤は終わるのが次の日なので、始まった日ではなく、終わった日の20時に知らせる
  const isOvernight = (s: { startTime: string | null; endTime: string | null; isAllDay: boolean; isUndecided: boolean }) =>
    Boolean(s.startTime && s.endTime && !s.isAllDay && !s.isUndecided && s.endTime < s.startTime);

  const shifts = await prisma.shift.findMany({
    where: {
      status: "CONFIRMED",
      date: { in: [new Date(today.getTime() - 24 * 3600e3), today] },
      reportReminderSentAt: null,
      staff: { isProxy: false },
      OR: [{ workReport: null }, { workReport: { submittedAt: null } }],
    },
    include: { staff: true, company: true },
  });

  const byStaff = new Map<string, { companyNames: Set<string>; shiftIds: string[] }>();
  for (const shift of shifts) {
    const startedToday = shift.date.getTime() === today.getTime();
    if (startedToday === isOvernight(shift)) continue;
    if (shift.endTime && !shift.isAllDay && !shift.isUndecided && shift.endTime > nowHHMM) continue;
    const entry = byStaff.get(shift.staffUserId) ?? { companyNames: new Set<string>(), shiftIds: [] };
    entry.companyNames.add(shift.company.name);
    entry.shiftIds.push(shift.id);
    byStaff.set(shift.staffUserId, entry);
  }

  for (const [staffUserId, entry] of byStaff) {
    await prisma.shift.updateMany({ where: { id: { in: entry.shiftIds } }, data: { reportReminderSentAt: new Date() } });
    const companies = Array.from(entry.companyNames).join("、");
    await sendPushToUser(staffUserId, {
      title: "今日の業務報告がまだ提出されていません",
      body: `${todayStr} ${companies}の業務報告を提出してください`,
      url: "/staff/timecard",
    });
  }
}

// ⑤未提出の業務報告リマインド（週次、スタッフ本人宛）— 出勤/退勤打刻済み
// なのに提出（submittedAt）まで済んでいないシフトをスタッフごとに集計する。
export async function runUnsubmittedWorkReportReminders() {
  // 今日のシフトは対象にしない（朝に送るので、まだ勤務前・勤務中のシフトまで「未提出」と
  // 数えてしまうため）。今日の分は退勤3時間後・20時のプッシュで知らせる。
  const todayStart = new Date(`${todayJst()}T00:00:00.000Z`);
  const shifts = await prisma.shift.findMany({
    where: {
      status: "CONFIRMED",
      date: { lt: todayStart },
      OR: [{ workReport: null }, { workReport: { submittedAt: null } }],
    },
    include: { staff: true },
  });

  const byStaff = new Map<string, { userId: string; email: string; name: string; count: number }>();
  for (const shift of shifts) {
    if (shift.staff.isProxy) continue;
    const entry = byStaff.get(shift.staffUserId) ?? { userId: shift.staffUserId, email: shift.staff.email, name: shift.staff.name, count: 0 };
    entry.count += 1;
    byStaff.set(shift.staffUserId, entry);
  }

  for (const { userId, email, name, count } of byStaff.values()) {
    await sendUnsubmittedWorkReportReminderEmail(email, name, count, await personalUrl(userId, "/staff/timecard"));
  }
}

// 契約書の同意待ちリマインド（週次、スタッフ本人宛）。
export async function runContractConsentReminders() {
  const pending = await prisma.staffContract.findMany({
    where: { status: "PENDING_CONSENT" },
    include: { staff: true, template: { include: { company: true } } },
  });

  const byStaff = new Map<string, { userId: string; email: string; name: string; companyNames: Set<string> }>();
  for (const contract of pending) {
    if (contract.staff.isProxy) continue;
    const entry = byStaff.get(contract.staffUserId) ?? {
      userId: contract.staffUserId,
      email: contract.staff.email,
      name: contract.staff.name,
      companyNames: new Set<string>(),
    };
    entry.companyNames.add(contract.template.company.name);
    byStaff.set(contract.staffUserId, entry);
  }

  for (const { userId, email, name, companyNames } of byStaff.values()) {
    await sendContractConsentReminderEmail(email, name, Array.from(companyNames), await personalUrl(userId, "/staff/contracts"));
  }
}

// 依頼主がオーダーを取り消して派遣元のスタッフのシフトが取り消された時、
// 派遣元（本部・通知先メール）に知らせる。
export async function notifyAgencyOfClientCancellation(params: {
  clientName: string;
  impacts: RecruitmentCancelImpact[];
}) {
  const byAgency = new Map<string, RecruitmentCancelImpact[]>();
  for (const impact of params.impacts) {
    const list = byAgency.get(impact.agencyCompanyId) ?? [];
    list.push(impact);
    byAgency.set(impact.agencyCompanyId, list);
  }

  for (const [agencyCompanyId, impacts] of byAgency) {
    const company = await prisma.company.findUnique({ where: { id: agencyCompanyId } });
    if (!company) continue;
    const lines = impacts.map((i) => {
      const fee =
        i.evaluation.kind === "fee"
          ? `（キャンセル料${i.evaluation.amount.toLocaleString()}円）`
          : i.evaluation.kind === "blocked"
            ? "（規定ではキャンセル不可）"
            : "";
      const handling = i.staffHandling === "HOLD" ? "（調整中：振り替えるか休みにするかを決めてください）" : "（休み）";
      return `${i.date.toISOString().slice(0, 10)} ${i.staffName}さん${i.taskName ? `・${i.taskName}` : ""}${fee}${handling}`;
    });
    const totalFee = impacts.reduce((sum, i) => sum + (i.evaluation.kind === "fee" ? i.evaluation.amount : 0), 0);
    if (company.notificationEmail) {
      await sendClientCancellationEmail(company.notificationEmail, {
        companyName: company.name,
        clientName: params.clientName,
        lines,
        totalFee,
        reviewUrl: await inboxUrl(company.id, company.notificationEmail, "/company/calendar"),
      });
    }
    await sendPushToUsers(await companyAdminUserIds(agencyCompanyId), {
      title: "依頼主がシフトを取り消しました",
      body: `${params.clientName}：${lines.join("、")}`,
      url: "/company/calendar",
    });
  }

  // スタッフには「休みにする」扱いの分だけ知らせる。「調整中」の分は派遣元が
  // 振り替え先を決めるまで知らせない（通知が来た時点で休みと勘違いさせないため）。
  for (const impact of params.impacts) {
    if (impact.staffHandling !== "RELEASE") continue;
    await notifyStaffShiftReleased({ staffUserId: impact.staffUserId, companyId: impact.agencyCompanyId, date: impact.date, workplaceName: params.clientName });
  }
}

function shiftDateLabel(date: Date) {
  return `${date.getUTCMonth() + 1}月${date.getUTCDate()}日（${WEEKDAY_JA[date.getUTCDay()]}）`;
}

// スタッフのホームの「お知らせ」に残し、プッシュ通知を送る（通知を受け取れる端末が無い人にはメール）。
// 黙ってシフトが消えたり変わったりして「あれ？」とならないように。
async function noticeStaffAboutShift(params: { staffUserId: string; companyId: string; title: string; message: string }) {
  const staff = await prisma.user.findUnique({ where: { id: params.staffUserId } });
  if (!staff || staff.isProxy) return;
  await prisma.staffNotice.create({ data: { companyId: params.companyId, staffUserId: params.staffUserId, message: params.message } });
  // プッシュが1台にでも届けばメールは送らない（二重にしない）。機種変更などで1台にも届かなかった時はメールで知らせる
  const delivered = await sendPushToUser(params.staffUserId, { title: params.title, body: params.message, url: "/staff" });
  if (delivered > 0) return;
  if (staff.email) {
    await sendStaffShiftNoticeEmail(staff.email, {
      staffName: staff.name,
      title: params.title,
      message: params.message,
      appUrl: await personalUrl(params.staffUserId, "/staff"),
    });
  }
}

// 業務報告を差し戻した・会社が直して確認をお願いしたことを、本人に知らせる（気づかないと承認と給料が止まるため）。
// 業務報告の画面とメニューの数字に出ているので、「お知らせ」には残さない。
export async function notifyStaffWorkReportReturned(workReportId: string, kind: "REJECTED" | "CORRECTED") {
  const report = await prisma.workReport.findUnique({
    where: { id: workReportId },
    include: { staff: true, shift: { select: { date: true } } },
  });
  if (!report || report.staff.isProxy) return;
  const day = `${report.shift.date.getUTCMonth() + 1}/${report.shift.date.getUTCDate()}`;
  const { title, message } =
    kind === "REJECTED"
      ? {
          title: "業務報告を直してください",
          message: `${day}の業務報告を直して、もう一度出してください。${report.rejectionReason ? `直す所：${report.rejectionReason.slice(0, 200)}` : ""}`,
        }
      : {
          title: "業務報告を確認してください",
          message: `${day}の業務報告が直されました${report.correctionSummary ? `（${report.correctionSummary}）` : ""}。合っているか確認してください。`,
        };
  const delivered = await sendPushToUser(report.staffUserId, { title, body: message, url: "/staff/timecard" });
  if (delivered > 0 || !report.staff.email) return;
  await sendStaffShiftNoticeEmail(report.staff.email, {
    staffName: report.staff.name,
    title,
    message,
    appUrl: await personalUrl(report.staffUserId, "/staff/timecard"),
    buttonLabel: "業務報告を開く",
  });
}

// 依頼主（本アカウント）がオーダーを出したら、取引のある派遣会社の本部に知らせる。何日分まとめて出しても1通。
// プッシュが1台にも届かなかった時は、会社の通知用メールアドレスへメールで送る。
export async function notifyAgenciesOfClientOrder(params: { clientCompanyId: string; title: string; dates: Date[] }) {
  const today = new Date(`${todayJst()}T00:00:00.000Z`);
  const dates = params.dates.filter((d) => d >= today).sort((a, b) => a.getTime() - b.getTime());
  if (dates.length === 0) return;
  const relationships = await prisma.companyRelationship.findMany({
    where: { clientCompanyId: params.clientCompanyId, status: "ACTIVE" },
    include: { agencyCompany: true, clientCompany: { select: { name: true } } },
  });
  const labels = dates.slice(0, 5).map((d) => `${d.getUTCMonth() + 1}/${d.getUTCDate()}`).join("・");
  const dateLabel = `${labels}${dates.length > 5 ? `など${dates.length}日分` : ""}`;
  const path = `/company/calendar?date=${dates[0].toISOString().slice(0, 10)}`;
  for (const { agencyCompany, clientCompany } of new Map(relationships.map((r) => [r.agencyCompanyId, r])).values()) {
    if (!agencyCompany) continue;
    const clientName = clientCompany?.name ?? "依頼主";
    const delivered = await sendPushToUsers(await companyAdminUserIds(agencyCompany.id), {
      title: "依頼主からオーダーが届きました",
      body: `${clientName}・${dateLabel} ${params.title}`,
      url: path,
    });
    if (delivered > 0 || !agencyCompany.notificationEmail) continue;
    await sendClientOrderEmail(agencyCompany.notificationEmail, {
      companyName: agencyCompany.name,
      clientName,
      dateLabel,
      title: params.title,
      reviewUrl: await inboxUrl(agencyCompany.id, agencyCompany.notificationEmail, path),
    });
  }
}

// シフトが無くなって休みになったことをスタッフ本人に知らせる。
export async function notifyStaffShiftReleased(params: { staffUserId: string; companyId: string; date: Date; workplaceName: string | null }) {
  await noticeStaffAboutShift({
    staffUserId: params.staffUserId,
    companyId: params.companyId,
    title: "シフトがなくなりました",
    message: `${shiftDateLabel(params.date)}${params.workplaceName ? `の${params.workplaceName}` : ""}のシフトはなくなりました（休み）。`,
  });
}

// まとめて取り消した時（契約の終了・配属解除）は、1通にまとめて知らせる
export async function notifyStaffShiftsReleased(params: { staffUserId: string; companyId: string; dates: Date[] }) {
  if (params.dates.length === 0) return;
  const labels = params.dates.slice(0, 5).map(shiftDateLabel).join("・");
  await noticeStaffAboutShift({
    staffUserId: params.staffUserId,
    companyId: params.companyId,
    title: "シフトがなくなりました",
    message: `${labels}${params.dates.length > 5 ? `など${params.dates.length}件` : ""}のシフトはなくなりました（休み）。`,
  });
}

// 勤務先を振り替えた（元の勤務先がキャンセルになった等）ことをスタッフ本人に知らせる
export async function notifyStaffWorkplaceChanged(params: {
  staffUserId: string;
  companyId: string;
  date: Date;
  fromName: string;
  toName: string;
  timeLabel: string;
}) {
  await noticeStaffAboutShift({
    staffUserId: params.staffUserId,
    companyId: params.companyId,
    title: "勤務先が変わりました",
    message: `${shiftDateLabel(params.date)}の勤務先が変わりました：${params.fromName} → ${params.toName}（${params.timeLabel}）`,
  });
}

const WEEKDAY_JA = ["日", "月", "火", "水", "木", "金", "土"];

// シフトの出勤時間が決まった・変わったことをスタッフ本人に知らせる。見逃すと
// 遅刻につながるため毎回送る。プッシュ通知を受け取れる端末が無い人には、
// 代わりにメールで送る。
export async function notifyStaffShiftTimeChanged(params: {
  shiftId: string;
  previous: { isAllDay: boolean; isUndecided: boolean; startTime: string | null; endTime: string | null };
}) {
  const shift = await prisma.shift.findUniqueOrThrow({
    where: { id: params.shiftId },
    include: { staff: true, company: true, companyRelationship: { include: { clientCompany: true } } },
  });
  if (shift.staff.isProxy) return;
  const dateLabel = `${shift.date.getUTCMonth() + 1}月${shift.date.getUTCDate()}日（${WEEKDAY_JA[shift.date.getUTCDay()]}）`;
  const workplace = shiftWorkplaceName(shift);
  const newLabel = shiftTimeLabel(shift);
  const previousLabel = shiftTimeLabel(params.previous);
  const decided = params.previous.isUndecided && !shift.isUndecided;
  const title = decided ? "出勤時間が決まりました" : "出勤時間が変わりました";
  const body = decided
    ? `${dateLabel}の${workplace}の出勤時間は ${newLabel} です。`
    : `${dateLabel}の${workplace}の出勤時間が ${previousLabel} から ${newLabel} に変わりました。`;

  // 通知を見逃しても後から確かめられるように、お知らせにも残す
  await prisma.staffNotice.create({ data: { companyId: shift.companyId, staffUserId: shift.staffUserId, message: body } });
  // プッシュが1台にでも届けばメールは送らない。1台にも届かなかった時はメールで知らせる
  const delivered = await sendPushToUser(shift.staffUserId, { title, body, url: "/staff" });
  if (delivered > 0) return;
  await sendShiftTimeChangedEmail(shift.staff.email, {
    staffName: shift.staff.name,
    title,
    intro: body,
    dateLabel,
    workplace,
    timeLabel: newLabel,
    previousTimeLabel: decided ? null : previousLabel,
    taskLabel: shift.taskName,
    appUrl: await personalUrl(shift.staffUserId, "/staff"),
  });
}

// 依頼主が、派遣会社の入れたシフトの出勤時間を入力・変更したことを派遣会社に知らせる
// （派遣会社が知らないうちに自社スタッフの時間が変わらないようにする）。
export async function notifyAgencyOfClientTimeChanges(
  changes: {
    shiftId: string;
    previous: { isAllDay: boolean; isUndecided: boolean; startTime: string | null; endTime: string | null };
  }[],
) {
  if (changes.length === 0) return;
  const shifts = await prisma.shift.findMany({
    where: { id: { in: changes.map((c) => c.shiftId) } },
    include: { staff: true, company: true, companyRelationship: { include: { clientCompany: true } } },
    orderBy: [{ date: "asc" }, { startTime: "asc" }],
  });
  const previousById = new Map(changes.map((c) => [c.shiftId, c.previous]));
  // まとめて入力した時も、派遣会社ごとに1通にまとめる
  const byAgency = new Map<string, typeof shifts>();
  for (const shift of shifts) {
    const list = byAgency.get(shift.companyId) ?? [];
    list.push(shift);
    byAgency.set(shift.companyId, list);
  }
  for (const [agencyCompanyId, list] of byAgency) {
    const company = list[0].company;
    const clientName = list[0].companyRelationship?.clientCompany?.name ?? "依頼主";
    const lines = list.map((shift) => {
      const dateLabel = `${shift.date.getUTCMonth() + 1}月${shift.date.getUTCDate()}日（${WEEKDAY_JA[shift.date.getUTCDay()]}）`;
      return `${dateLabel} ${shift.staff.name}さん${shift.taskName ? `・${shift.taskName}` : ""}：${shiftTimeLabel(previousById.get(shift.id)!)} → ${shiftTimeLabel(shift)}`;
    });
    if (company.notificationEmail) {
      await sendClientTimeChangeEmail(company.notificationEmail, {
        companyName: company.name,
        clientName,
        lines,
        reviewUrl: await inboxUrl(company.id, company.notificationEmail, "/company/calendar"),
      });
    }
    await sendPushToUsers(await companyAdminUserIds(agencyCompanyId), {
      title: "依頼主が出勤時間を変更しました",
      body: lines.length === 1 ? `${clientName}：${lines[0]}` : `${clientName}：${lines.length}名の出勤時間を変更しました（${lines[0]} ほか）`,
      url: "/company/calendar",
    });
  }
}

// 募集の「追加のお知らせ」を、通知すると選ばれた時だけ送る。プッシュ通知を
// 受け取れる端末が無い人には、代わりにメールで送る。
export async function notifyRecruitmentAnnouncement(params: {
  recipientIds: string[];
  heading: string;
  body: string;
}) {
  if (params.recipientIds.length === 0) return;
  const withPush = await prisma.pushSubscription.findMany({
    where: { userId: { in: params.recipientIds } },
    select: { userId: true },
    distinct: ["userId"],
  });
  const pushIds = new Set(withPush.map((p) => p.userId));
  await sendPushToUsers([...pushIds], {
    title: "募集のお知らせが追加されました",
    body: `${params.heading}：${params.body}`,
    url: "/staff",
  });
  const mailTargets = await prisma.user.findMany({
    where: { id: { in: params.recipientIds.filter((id) => !pushIds.has(id)) }, isProxy: false },
    select: { id: true, email: true, name: true },
  });
  for (const user of mailTargets) {
    await sendRecruitmentAnnouncementEmail(user.email, {
      staffName: user.name,
      heading: params.heading,
      body: params.body,
      appUrl: await personalUrl(user.id, "/staff"),
    });
  }
}

// 業務報告のまとめメール（1日1回）。5分おきのジョブから呼ばれ、会社が選んだ時刻
// （日本時間の「時」）になったら、前回のまとめ以降に届いた報告を一覧で送る。
// 宛先は今まで通り、チームに通知先メアドがあればそちら、無ければ会社の通知メールアドレス。
export async function runWorkReportDigests(now = new Date()) {
  const jstNow = new Date(now.getTime() + JST_OFFSET_MS);
  const hour = jstNow.getUTCHours();
  const slot = new Date(
    Date.UTC(jstNow.getUTCFullYear(), jstNow.getUTCMonth(), jstNow.getUTCDate(), hour) - JST_OFFSET_MS,
  );
  const companies = await prisma.company.findMany({
    where: {
      workReportDigestHour: hour,
      OR: [{ workReportDigestSentAt: null }, { workReportDigestSentAt: { lt: slot } }],
    },
    select: { id: true, name: true, notificationEmail: true, workReportDigestSentAt: true },
  });

  const { shiftsApprovedBy } = await import("@/lib/domain/workReports");
  for (const company of companies) {
    // 自社が承認する報告だけ（依頼主が承認する分は、依頼主のまとめに入る）
    const shift = shiftsApprovedBy(company.id);
    const since = company.workReportDigestSentAt ?? new Date(now.getTime() - 24 * 60 * 60 * 1000);
    // 先に送った印を付けて、5分おきのジョブが重なっても二重に送らないようにする
    const claimed = await prisma.company.updateMany({
      where: {
        id: company.id,
        OR: [{ workReportDigestSentAt: null }, { workReportDigestSentAt: { lt: slot } }],
      },
      data: { workReportDigestSentAt: now },
    });
    if (claimed.count === 0) continue;

    const [reports, pending] = await Promise.all([
      prisma.workReport.findMany({
        where: { submittedAt: { gt: since, lte: now }, shift },
        include: { staff: true, shift: { include: { team: true, companyRelationship: true } } },
        orderBy: [{ shift: { date: "asc" } }, { submittedAt: "asc" }],
      }),
      prisma.workReport.findMany({
        where: { submittedAt: { not: null }, approvalStatus: "PENDING", shift },
        select: {
          shift: {
            select: { date: true, companyId: true, team: { select: { notificationEmail: true } }, companyRelationship: { select: { reportApprovalTiming: true, clientCompanyId: true, invoiceClosingDay: true } } },
          },
        },
      }),
    ]).then(([all, allPending]) => {
      // 承認を「月末にまとめて」にしている仮の依頼主の、月の途中の分はまとめメールに入れない
      const today = todayJst();
      return [
        all.filter((r) => !isMonthlyApprovalDeferred(r.shift.companyRelationship, r.shift.date, today)),
        allPending.filter((p) => !isMonthlyApprovalDeferred(p.shift.companyRelationship, p.shift.date, today)),
      ] as const;
    });

    // チームの通知先は、自社のシフトの時だけ使う（依頼主として承認する分のチームは派遣会社のもの）
    const destinationOf = (s: { companyId: string; team: { notificationEmail: string | null } | null }) =>
      (s.companyId === company.id && s.team?.notificationEmail) || company.notificationEmail;
    const byDestination = new Map<string, typeof reports>();
    for (const r of reports) {
      const dest = destinationOf(r.shift);
      if (!dest) continue;
      byDestination.set(dest, [...(byDestination.get(dest) ?? []), r]);
    }
    for (const [dest, items] of byDestination) {
      // 未承認の報告が1件も無ければ送らない（全部承認済みなら知らせることが無い）
      const pendingCount = pending.filter((p) => destinationOf(p.shift) === dest).length;
      if (pendingCount === 0) continue;
      // まだ承認していない報告には、メールからそのまま承認できるリンクを付ける（7日間有効）
      const approveUrls = new Map<string, string>();
      for (const r of items) {
        if (r.approvalStatus !== "PENDING") continue;
        const token = generateToken();
        await prisma.accountActionToken.create({
          data: {
            tokenHash: hashToken(token),
            kind: "APPROVE_WORK_REPORT",
            workReportId: r.id,
            companyId: company.id,
            expiresAt: new Date(Date.now() + APPROVE_TOKEN_TTL_MS),
          },
        });
        approveUrls.set(r.id, absoluteUrl(`/email-actions/approve-work-report/${token}`));
      }
      await sendWorkReportDigestEmail(dest, {
        companyName: company.name,
        items: items.map((r) => ({
          approveUrl: approveUrls.get(r.id) ?? null,
          staffName: r.staff.name,
          date: r.shift.date.toISOString().slice(0, 10),
          timeLabel: reportTimeLabel(r, r.shift),
          outcomeLabel: reportOutcomeLabel(r),
          taskLabel: r.taskName ?? r.shift.taskName ?? "（未指定）",
          approved: r.approvalStatus === "APPROVED",
        })),
        pendingCount,
        reviewUrl: await inboxUrl(company.id, dest, "/company/settings?tab=workreports"),
      });
    }
    console.log(`[email-notif] work report digest company=${company.id} reports=${reports.length} destinations=${byDestination.size}`);
  }
}

// 給料明細（業務委託は支払明細）を発行したら、スタッフのアプリの「給料明細」に届いたことを
// お知らせとプッシュ通知で知らせる。2回目以降の発行（直して再発行）は「修正されました」。
export async function notifyStaffPayslipIssued(salarySlipId: string) {
  const slip = await prisma.salarySlip.findUnique({
    where: { id: salarySlipId },
    include: { company: { select: { name: true } }, _count: { select: { issues: true } } },
  });
  if (!slip) return;
  const [y, m] = slip.targetMonth.split("-").map(Number);
  const revised = slip._count.issues > 1;
  const title = revised ? "給料明細が修正されました" : "給料明細が届きました";
  const body = `${slip.company.name}の${y}年${m}月分`;
  await prisma.staffNotice.create({
    data: { companyId: slip.companyId, staffUserId: slip.staffUserId, message: `【${title}】\n${body}` },
  });
  await sendPushToUser(slip.staffUserId, { title, body, url: "/staff/payslips" });
}

// 会社が通知から請求書を開く時の行き先。支払明細から作った請求書はその支払明細の画面（中身・発行したPDF・直してほしい理由が見られる）、
// スタッフが作って出した請求書はその請求書の画面（まだ開いていない時はその月の一覧）
async function staffInvoiceCompanyUrl(invoice: { id: string; targetMonth: string; sourceSalarySlipId: string | null }) {
  const slip = invoice.sourceSalarySlipId
    ? await prisma.salarySlip.findUnique({ where: { id: invoice.sourceSalarySlipId }, select: { staffUserId: true, sequence: true, targetMonth: true } })
    : null;
  if (slip) return `/company/payroll?month=${slip.targetMonth}&staff=${slip.staffUserId}${slip.sequence > 1 ? `&seq=${slip.sequence}` : ""}`;
  return `/company/payroll?month=${invoice.targetMonth}&staffInvoice=${invoice.id}`;
}

// 業務委託のスタッフが請求書を提出したら、支払明細を発行できる人（本部の管理者・編集者と、
// そのスタッフのチームのマネージャー）にプッシュ通知する。金額は通知に載せない（開く時に1件分使うため）。
export async function notifyCompanyOfStaffInvoiceSubmitted(staffInvoiceId: string, resubmitted: boolean) {
  const invoice = await prisma.staffInvoice.findUnique({
    where: { id: staffInvoiceId },
    include: { staff: { select: { name: true } } },
  });
  if (!invoice) return;
  const teams = await prisma.teamMembership.findMany({
    where: { userId: invoice.staffUserId, team: { companyId: invoice.companyId } },
    select: { teamId: true },
  });
  const managers = await prisma.teamMembership.findMany({
    where: { teamId: { in: teams.map((t) => t.teamId) }, role: "TEAM_MANAGER" },
    select: { userId: true },
  });
  const targets = [...new Set([...(await companyAdminUserIds(invoice.companyId)), ...managers.map((m) => m.userId)])];
  const [y, m] = invoice.targetMonth.split("-").map(Number);
  await sendPushToUsers(targets, {
    title: resubmitted ? "直した請求書が届きました" : "請求書が届きました",
    body: `${invoice.staff.name}さんの${y}年${m}月分`,
    url: await staffInvoiceCompanyUrl(invoice),
  });
}

// 会社が業務委託のスタッフの請求書を承認・差し戻ししたら、本人にお知らせとプッシュ通知で知らせる
export async function notifyStaffInvoiceReviewed(staffInvoiceId: string) {
  const invoice = await prisma.staffInvoice.findUnique({
    where: { id: staffInvoiceId },
    include: { company: { select: { name: true } } },
  });
  if (!invoice || (invoice.status !== "APPROVED" && invoice.status !== "RETURNED")) return;
  const [y, m] = invoice.targetMonth.split("-").map(Number);
  const approved = invoice.status === "APPROVED";
  const title = approved ? "請求書が承認されました" : "請求書が差し戻されました";
  const body = `${invoice.company.name}の${y}年${m}月分${approved ? "" : `（理由：${invoice.returnReason ?? ""}）`}`;
  await prisma.staffNotice.create({
    data: {
      companyId: invoice.companyId,
      staffUserId: invoice.staffUserId,
      message: `【${title}】\n${body}${approved ? "" : "\n内容を確かめて、もう一度提出してください。"}`,
    },
  });
  await sendPushToUser(invoice.staffUserId, {
    title,
    body,
    url: `/staff/invoices?company=${invoice.companyId}&month=${invoice.targetMonth}`,
  });
}

// 会社が請求書の対象月を変えたら、本人に知らせる
export async function notifyStaffInvoiceMonthChanged(staffInvoiceId: string, fromMonth: string) {
  const invoice = await prisma.staffInvoice.findUnique({
    where: { id: staffInvoiceId },
    include: { company: { select: { name: true } } },
  });
  if (!invoice) return;
  const label = (month: string) => `${Number(month.slice(0, 4))}年${Number(month.slice(5, 7))}月分`;
  const title = "請求書の対象月が変わりました";
  const body = `${invoice.company.name}に出した${label(fromMonth)}の請求書を、会社が${label(invoice.targetMonth)}に変えました（金額は変わりません）`;
  await prisma.staffNotice.create({
    data: { companyId: invoice.companyId, staffUserId: invoice.staffUserId, message: `【${title}】\n${body}` },
  });
  await sendPushToUser(invoice.staffUserId, {
    title,
    body,
    url: `/staff/invoices?company=${invoice.companyId}&month=${invoice.targetMonth}&seq=${invoice.sequence}`,
  });
}

// 会社が業務委託のスタッフの請求書を作って確認を依頼したら、本人にお知らせとプッシュ通知で知らせる
export async function notifyStaffInvoiceRequested(staffInvoiceId: string) {
  const invoice = await prisma.staffInvoice.findUnique({
    where: { id: staffInvoiceId },
    include: { company: { select: { name: true } } },
  });
  if (!invoice || invoice.status !== "REQUESTED") return;
  const [y, m] = invoice.targetMonth.split("-").map(Number);
  const title = "請求書の確認をお願いします";
  const body = `${invoice.company.name}が${y}年${m}月分の請求書を${invoice.lastIssued ? "直しました" : "作りました"}`;
  await prisma.staffNotice.create({
    data: {
      companyId: invoice.companyId,
      staffUserId: invoice.staffUserId,
      message: `【${title}】\n${body}\n内容を確かめて、「この内容で発行する」を押してください。`,
    },
  });
  await sendPushToUser(invoice.staffUserId, {
    title,
    body,
    url: `/staff/invoices?company=${invoice.companyId}&month=${invoice.targetMonth}&seq=${invoice.sequence}`,
  });
}

// スタッフが会社の作った請求書を発行した・「直してほしい」と返したら、支払明細を発行できる人に知らせる
export async function notifyCompanyOfStaffInvoiceAnswered(staffInvoiceId: string, answer: "issued" | "fix") {
  const invoice = await prisma.staffInvoice.findUnique({
    where: { id: staffInvoiceId },
    include: { staff: { select: { name: true } } },
  });
  if (!invoice) return;
  const teams = await prisma.teamMembership.findMany({
    where: { userId: invoice.staffUserId, team: { companyId: invoice.companyId } },
    select: { teamId: true },
  });
  const managers = await prisma.teamMembership.findMany({
    where: { teamId: { in: teams.map((t) => t.teamId) }, role: "TEAM_MANAGER" },
    select: { userId: true },
  });
  const targets = [...new Set([...(await companyAdminUserIds(invoice.companyId)), ...managers.map((m) => m.userId)])];
  const [y, m] = invoice.targetMonth.split("-").map(Number);
  await sendPushToUsers(targets, {
    title: answer === "issued" ? "請求書が発行されました" : "請求書を直してほしいと返ってきました",
    body: `${invoice.staff.name}さんの${y}年${m}月分`,
    url: await staffInvoiceCompanyUrl(invoice),
  });
}
