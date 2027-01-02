import { requireCompanyStaffRole, listMyMemberships } from "@/lib/auth/session";
import { paidLeaveAvailableForRequest } from "@/lib/domain/paidLeaveRequests";
import { allowedDesires } from "@/lib/requestDesire";
import { listStaffShiftsForMonth, listOwnPendingShiftRequests, listStaffReleasedShiftsForMonth } from "@/lib/domain/shifts";
import { listOwnShiftsNeedingReport } from "@/lib/domain/workReports";
import { listTaskNamesByWorkplace, listStaffWorkplacesByCompany } from "@/lib/domain/contracts";
import { listAllStaffNotices } from "@/lib/domain/notices";
import { todayJst, todayJstParts } from "@/lib/date";
import { StaffCalendarView } from "@/components/staff/StaffCalendarView";
import { StaffNoticesSection } from "@/components/staff/StaffNoticesSection";
import { RequiredDocumentsBanner } from "@/components/staff/RequiredDocumentsBanner";
import { listMyMissingDocuments } from "@/lib/domain/requiredDocuments";
import { TodayShiftPopup } from "@/components/staff/TodayShiftPopup";
import { isDone } from "@/lib/staffShiftStatus";
import { isMonthlyApproval } from "@/lib/reportApprovalTiming";
import { reportDisplay } from "@/lib/workReportDisplay";
import { allowanceText } from "@/lib/allowanceText";
import { staffAllowanceContext } from "@/lib/domain/allowances";

function formatJstTime(date: Date) {
  return new Intl.DateTimeFormat("ja-JP", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Tokyo",
  }).format(date);
}

export default async function StaffHomePage({
  searchParams,
}: PageProps<"/staff">) {
  const { userId } = await requireCompanyStaffRole();
  const sp = await searchParams;

  const today = todayJstParts();
  const year = Number(sp.y) || today.year;
  const month = Number(sp.m) || today.month;

  // お知らせの「カレンダーで見る」から：その日の詳細を最初から開く
  const monthPrefix = `${year}-${String(month).padStart(2, "0")}-`;
  const startDay = typeof sp.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sp.day) && sp.day.startsWith(monthPrefix) ? sp.day : null;

  const myMemberships = await listMyMemberships(userId);
  const companyIds = myMemberships.map((m) => m.companyId);
  // 休み希望を有給で取れる日数（雇用の人で付与されて残りがある会社だけ1以上）
  const paidLeaveByCompany = new Map(await Promise.all(myMemberships.map(async (m) => [m.companyId, await paidLeaveAvailableForRequest(m.companyId, userId)] as const)));

  // 契約の画面の「使う」から：有給が選ばれた休み希望の画面を最初から開く
  const paidLeaveFor =
    sp.request === "paid-leave"
      ? (myMemberships.find(
          (m) => m.companyId === sp.company && allowedDesires(m.allowedRequestDesire).includes("OFF") && (paidLeaveByCompany.get(m.companyId)?.available ?? 0) > 0,
        )?.companyId ?? null)
      : null;

  const [shifts, pendingRequests, notices, shiftsNeedingReport, taskNamesByWorkplace, missingDocuments, workplacesByCompany, releasedShifts] = await Promise.all([
    listStaffShiftsForMonth({ staffUserId: userId, companyIds, year, month }),
    listOwnPendingShiftRequests({ staffUserId: userId, companyIds }),
    listAllStaffNotices(userId, { unreadOnly: true }),
    listOwnShiftsNeedingReport(userId, companyIds),
    listTaskNamesByWorkplace(companyIds, userId),
    listMyMissingDocuments(userId),
    // 業務報告のポップアップでも勤務先を選び直せるように（「内容が違う」から直す時など）
    listStaffWorkplacesByCompany(userId, companyIds),
    // 会社がシフトを解除して休みになった日（黙って消えないようにカレンダーに残す）
    listStaffReleasedShiftsForMonth({ staffUserId: userId, companyIds, year, month }),
  ]);

  // カレンダー画面の「本日の出退勤」カード用 — 今日の分でまだ対応が
  // 済んでいないシフトだけ（対応済みは今まで通りタイムカードのページの
  // 履歴側で見る）。
  const todayStr = todayJst();
  // 今日の分に加え、前日以前の未提出も出す（日付が変わると前日の未提出に
  // 気付く場所がなかったため）。
  const allowanceCtx = await staffAllowanceContext(companyIds, [...new Set([...shiftsNeedingReport, ...shifts].map((s) => s.id))], userId);
  const popupCandidates = shiftsNeedingReport
    .filter((s) => s.date.toISOString().slice(0, 10) <= todayStr)
    .map((s) => ({
      id: s.id,
      workReportId: s.workReport?.id ?? null,
      date: s.date.toISOString().slice(0, 10),
      companyId: s.companyId,
      companyName: s.company.name,
      workplaceName: s.companyRelationship?.clientCompany?.name ?? s.companyRelationship?.proxyName ?? null,
      // 業務報告のページと同じ項目をそろえる（無いと勤務先の選び直し・勤務先ごとの業務内容が出ない）
      companyRelationshipId: s.companyRelationshipId,
      workplaceChangedFrom: s.workReport?.workplaceChangedFrom ?? null,
      monthlyApproval: isMonthlyApproval(s.companyRelationship),
      startTime: s.startTime,
      endTime: s.endTime,
      taskName: s.workReport?.taskName ?? s.taskName,
      clockIn: s.workReport?.clockIn?.toISOString() ?? null,
      clockOut: s.workReport?.clockOut?.toISOString() ?? null,
      clockInTime: s.workReport?.clockIn ? formatJstTime(s.workReport.clockIn) : null,
      clockOutTime: s.workReport?.clockOut ? formatJstTime(s.workReport.clockOut) : null,
      breakMinutes: s.workReport?.breakMinutes ?? 0,
      comment: s.workReport?.comment ?? null,
      outcome: s.workReport?.outcome ?? null,
      approvalStatus: s.workReport?.approvalStatus ?? null,
      rejectionReason: s.workReport?.rejectionReason ?? null,
      computedMinutes: s.workReport?.computedMinutes ?? 0,
      submittedAt: s.workReport?.submittedAt?.toISOString() ?? null,
      allowances: allowanceCtx.byShift.get(s.id) ?? [],
      allowanceOptions: allowanceCtx.optionsFor(s.companyId, s.companyRelationshipId),
    }))
    .filter((s) => !isDone(s));
  const todayShifts = popupCandidates.filter((s) => s.date === todayStr);
  const pastUnsubmitted = popupCandidates.filter((s) => s.date < todayStr);
  // 前日以前の分は多いとポップアップが長くなるので3件まで（残りはタイムカードへ）
  const PAST_IN_POPUP = 3;

  // 1件のShiftRequestが複数日をまとめて持っているため、カレンダー表示用に
  // 「1日=1行」へ展開する。過去日は会社側が対応し忘れていてもマッチしよう
  // がなく無意味なので、会社側の一覧（ShiftRequestsSection）と同じく
  // 除外する（会社の回答待ち表示がスタッフ側にだけ残り続けないように）。
  const requestRows = pendingRequests
    .flatMap((r) =>
      r.dates.map((d) => ({
        id: `${r.id}-${d.toISOString().slice(0, 10)}`,
        requestId: r.id,
        acknowledged: r.acknowledgedAt !== null,
        date: d.toISOString().slice(0, 10),
        companyId: r.companyId,
        companyName: r.company.name,
        desire: r.desire,
        status: r.status,
        note: r.note,
        usePaidLeave: r.usePaidLeave,
      })),
    )
    .filter((r) => r.date >= todayStr);

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col bg-white px-1 pb-24 pt-2 sm:block sm:bg-transparent sm:px-6 sm:py-10">
      <RequiredDocumentsBanner items={missingDocuments} />
      <StaffNoticesSection notices={notices} />
      {/* 有給の「使う」やお知らせから来た時は、その画面だけを出す */}
      {paidLeaveFor || startDay ? null : <TodayShiftPopup
        shifts={[...todayShifts, ...pastUnsubmitted.slice(0, PAST_IN_POPUP)]}
        moreUnsubmittedCount={Math.max(pastUnsubmitted.length - PAST_IN_POPUP, 0)}
        taskNamesByWorkplace={taskNamesByWorkplace}
        workplacesByCompany={workplacesByCompany}
      />}
      <StaffCalendarView
        startPaidLeaveFor={paidLeaveFor}
        startDay={startDay}
        year={year}
        month={month}
        companies={myMemberships.map((m) => ({
          id: m.companyId,
          name: m.companyName,
          allowedRequestDesire: m.allowedRequestDesire,
          paidLeaveAvailable: paidLeaveByCompany.get(m.companyId)?.available ?? 0,
        }))}
        releasedShifts={releasedShifts}
        shifts={shifts.map((s) => {
          const report = reportDisplay(s.workReport);
          return {
            id: s.id,
            date: s.date.toISOString().slice(0, 10),
            companyId: s.companyId,
            companyName: s.company.name,
            workplaceName: s.companyRelationship?.clientCompany?.name ?? s.companyRelationship?.proxyName ?? null,
            startTime: s.startTime,
            endTime: s.endTime,
            isAllDay: s.isAllDay,
            isUndecided: s.isUndecided,
            // 提出済みの報告の状態（未提出ならnull）。打刻した時点でapprovalStatusは
            // PENDINGになるため、提出したかどうかはreportDisplayで判定する
            approvalStatus: report.approvalStatus,
            outcome: report.outcome,
            reportedTimeLabel: report.reportedTimeLabel,
            workedMinutes: s.workReport?.computedMinutes ?? 0,
            breakMinutes: s.workReport?.breakMinutes ?? 0,
            rejectionReason: report.approvalStatus === "REJECTED" ? (s.workReport?.rejectionReason ?? null) : null,
            clockedOut: Boolean(s.workReport?.clockOut),
            taskName: report.reportedTaskName ?? s.taskName ?? s.workReport?.taskName ?? null,
            status: s.status,
            // 会社がシフトを作る時に書いた「スタッフへの備考」か、募集から入ったシフトなら募集の備考。追加のお知らせも出す
            note: (s.noteForStaff ? s.note : null) ?? s.publicRecruitment?.note ?? null,
            allowanceLabel: allowanceText(allowanceCtx.byShift.get(s.id) ?? []),
            announcements: (s.publicRecruitment?.announcements ?? []).map((a) => ({
              id: a.id,
              body: a.body,
              createdAt: a.createdAt.toISOString(),
            })),
          };
        })}
        pendingRequests={requestRows}
        // 「まとめて報告」の対象（前日以前で、まだ一度も出していない報告）の件数
        bulkReportCount={popupCandidates.filter((s) => s.date < todayStr && !s.submittedAt && !s.rejectionReason).length}
        // 「＋」のメニューに出す、業務報告がまだのシフト（今日の分と前日以前の未提出）
        reportShifts={popupCandidates.map((s) => ({
          id: s.id,
          date: s.date,
          label: s.workplaceName ?? s.companyName,
          startTime: s.startTime,
          endTime: s.endTime,
        }))}
      />
    </main>
  );
}
