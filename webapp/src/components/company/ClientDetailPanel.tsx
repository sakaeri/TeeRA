"use client";

import { StaffRateAlignNotice, TaskNameMergeModal, TaskNameSplitNotice } from "@/components/company/TaskNameMerge";
import { WorkReportDetailModal } from "@/components/company/WorkReportDetailModal";
import { StatNumber } from "@/components/company/StatNumber";
import { CLOSING_DAY_OPTIONS, closingDayLabel } from "@/lib/closingPeriod";
import { ROUNDING_MODE_LABEL, ROUNDING_UNIT_OPTIONS, roundingLabel, type TimeRoundingMode } from "@/lib/timeRounding";
import { RoundingSelect, rateRoundingLabel, roundingValue } from "@/components/company/RateRoundingPicker";
import { OvertimeFields, overtimeDraft, overtimeFromDraft, type OvertimeDraft } from "@/components/company/RateOvertimeEditor";
import { RateDetailRows, RateSettingSection } from "@/components/company/RateDetailRows";
import { overtimeLabel, type OvertimeRule } from "@/lib/overtime";
import { NoteAttachmentList, NoteAttachmentPicker } from "@/components/NoteAttachments";
import { GroupedNoteList, NoteTitleInput, noteTitles } from "@/components/company/GroupedNoteList";
import type { NoteAttachmentInput, NoteAttachmentView } from "@/lib/noteAttachments";
import { useEffect, useState, useTransition } from "react";
import { PdfLink } from "@/components/PdfLink";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  getClientMonthDetailAction,
  addRelationshipNoteAction,
  setRelationshipNoteTitleAction,
  deleteRelationshipNoteAction,
  updateRelationshipWorkplaceInfoAction,
  updateClientAddressPhoneAction,
  updateStaffAgencyTagAction,
  inviteClientUpgradeAction,
  inviteAgencyUpgradeAction,
  setClientTeamsAction,
  deleteCompanyRelationshipAction,
  unplaceStaffAction,
  inviteAgencyTaggedStaffAction,
  setRelationshipStatusAction,
  updateProxyNameAction,
  updateReportApprovalTimingAction,
  updateInvoiceClosingDayAction,
  updateBillingRoundingAction,
} from "@/app/company/actions";
import {
  addPlacementRateVersionAction,
  deletePlacementTaskNameAction,
  setPlacementRateRoundingAction,
  setPlacementRateOvertimeAction,
  setTaskCancelRulesAction,
} from "@/app/company/contracts/actions";
import { approveWorkReportsAction } from "@/app/company/workreports/actions";
import { todayJstParts, todayJst } from "@/lib/date";
import { CopyUrlField } from "@/components/CopyUrlField";
import { FutureShiftsNote } from "@/components/company/FutureShiftsNote";
import { ConfirmDialog } from "@/components/ConfirmDialog";

type CancelPolicy = "FREE" | "FEE_AFTER_DEADLINE" | "DENY_AFTER_DEADLINE" | "NOT_ALLOWED";

type CancelRule = {
  cancelPolicy: CancelPolicy;
  cancelDeadlineDaysBefore: number | null;
  cancelDeadlineTime: string | null;
  cancelFeeAmount: number | null;
  cancelStaffHandling: "HOLD" | "RELEASE";
  label: string;
};

type PlacementRate = {
  id: string;
  taskName: string;
  currentLabel: string;
  // 今日時点の単価が無い（未設定・終了）。単価を変えていない＝履歴が0件とは別
  unpriced: boolean;
  // 今の単価の種類（「変更」を開いた時に最初から選んでおく）
  currentWageType?: "HOURLY" | "DAILY" | "MONTHLY" | null;
  // 今の単価の金額（「変更」を開いた時に最初から入れておく）
  currentAmount?: number | null;
  currentHolidayAmount?: number | null;
  // 今の単価が「請求なし」（時間の丸め・残業は出さない）
  noCharge?: boolean;
  // 時給の時間の丸め（null＝依頼主の設定と同じ）
  rounding?: { minutes: number; mode: string } | null;
  // 残業（null＝残業なし）
  overtime?: OvertimeRule | null;
  versions: { id: string; label: string; effectiveFrom: string }[];
  // 業務内容ごとの例外（nullなら依頼主共通の規定に従う）
  cancelRule: CancelRule | null;
};

type RelationshipNote = {
  id: string;
  title: string | null;
  content: string;
  authorName: string;
  visibleToStaff: boolean;
  createdAt: string;
  attachments: NoteAttachmentView[];
};

type Placement = {
  staffUserId: string;
  staffName: string;
  active: boolean;
  startedAt: string;
  endedAt: string | null;
};

type ClientMonthDetail = {
  relationshipId: string;
  name: string;
  isProxy: boolean;
  reportApprovalTiming: string;
  invoiceClosingDay: number | null;
  // 請求書の時給の時間の丸め（null＝会社の給与と同じ）
  billingRounding?: { minutes: number; mode: string } | null;
  isOwner: boolean;
  canDeactivate: boolean;
  status: "ACTIVE" | "INACTIVE";
  workLocation: string | null;
  emergencyContact: string | null;
  clientAddress: string | null;
  clientPhoneNumber: string | null;
  historyCutoff: { year: number; month: number } | null;
  teams: { teamId: string; teamName: string }[];
  placements: Placement[];
  taggedStaff: { membershipId: string; userId: string; name: string }[];
  relationshipNotes: RelationshipNote[];
  workedHours: number;
  unapprovedCount: number;
  pendingReports: {
    workReportId: string;
    date: string;
    staffName: string;
    taskName: string | null;
    computedMinutes: number;
    outcome: string;
    clockIn: string | null;
    clockOut: string | null;
    comment: string | null;
  }[];
  invoiceTotal: number | null;
  clientCancelRule: CancelRule | null;
  placementRates: PlacementRate[];
  days: {
    shiftId: string;
    date: string;
    staffName: string;
    startTime: string | null;
    endTime: string | null;
    isAllDay: boolean;
    isUndecided: boolean;
    approvalStatus: string | null;
    outcome: string | null;
    reportedTimeLabel: string | null;
    taskName: string | null;
  }[];
};

const APPROVAL_PILL: Record<string, string> = {
  PENDING: "bg-amber-100 text-amber-800",
  APPROVED: "bg-sky-100 text-sky-800",
  REJECTED: "bg-rose-100 text-rose-800",
  NEEDS_CONFIRMATION: "bg-accent/20 text-accent",
};
const APPROVAL_LABEL: Record<string, string> = {
  PENDING: "未承認",
  APPROVED: "承認済み",
  REJECTED: "差戻し",
  NEEDS_CONFIRMATION: "要確認",
};

function timeLabel(d: ClientMonthDetail["days"][number]) {
  if (d.outcome === "ABSENT") return "欠勤";
  if (d.outcome === "CANCELLED_BY_EMPLOYER") return "勤務先キャンセル";
  if (d.reportedTimeLabel) return d.reportedTimeLabel;
  // 未提出は右の状態に出るので、時間の欄は空ける
  if (!d.approvalStatus) return "—";
  if (d.isUndecided) return "未定";
  if (d.isAllDay) return "終日";
  return `${d.startTime ?? "--:--"}〜${d.endTime ?? "--:--"}`;
}

export function ClientDetailPanel({
  relationshipId,
  kind,
  knownTaskNames,
  allTeams,
  onOpenStaff,
  onClose,
  initialTab,
}: {
  relationshipId: string;
  kind: "client" | "agency";
  knownTaskNames: string[];
  allTeams: { id: string; name: string }[];
  onOpenStaff: (userId: string) => void;
  onClose: () => void;
  initialTab?: "rates";
}) {
  const router = useRouter();
  const initToday = todayJstParts();
  const [year, setYear] = useState(initToday.year);
  const [month, setMonth] = useState(initToday.month);
  const [tab, setTab] = useState<"history" | "staff" | "rates" | "note" | "settings">(initialTab ?? "history");
  const [settingsSaved, setSettingsSaved] = useState(false);
  const [data, setData] = useState<ClientMonthDetail | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [pending, startTransition] = useTransition();
  const [upgradeUrl, setUpgradeUrl] = useState<string | null>(null);
  const [showAgencyInviteModal, setShowAgencyInviteModal] = useState(false);
  const [showNoteForm, setShowNoteForm] = useState(false);
  const [newNoteContent, setNewNoteContent] = useState("");
  const [newNoteTitle, setNewNoteTitle] = useState("");
  const [newNoteAttachments, setNewNoteAttachments] = useState<NoteAttachmentInput[]>([]);
  const [noteUploading, setNoteUploading] = useState(false);
  const [newNoteVisibleToStaff, setNewNoteVisibleToStaff] = useState(false);
  const [deleteNoteConfirmTarget, setDeleteNoteConfirmTarget] = useState<RelationshipNote | null>(null);
  const [teamSelection, setTeamSelection] = useState<Set<string>>(new Set());
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [showDeactivateConfirm, setShowDeactivateConfirm] = useState(false);
  const [showPlacementHistory, setShowPlacementHistory] = useState(false);
  const [cancelFuture, setCancelFuture] = useState(false);
  const [unplaceConfirmTarget, setUnplaceConfirmTarget] = useState<Placement | null>(null);
  const [untagConfirmTarget, setUntagConfirmTarget] = useState<{ membershipId: string; name: string } | null>(null);
  const [editingWorkplaceInfo, setEditingWorkplaceInfo] = useState(false);
  const [workLocationDraft, setWorkLocationDraft] = useState("");
  const [emergencyContactDraft, setEmergencyContactDraft] = useState("");
  const [editingAddressPhone, setEditingAddressPhone] = useState(false);
  const [addressDraft, setAddressDraft] = useState("");
  const [phoneDraft, setPhoneDraft] = useState("");
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);

  function startEditName() {
    setNameDraft(data?.name ?? "");
    setNameError(null);
    setEditingName(true);
  }

  function submitName() {
    if (!nameDraft.trim()) return;
    startTransition(async () => {
      const result = await updateProxyNameAction(relationshipId, nameDraft);
      if (result.error) {
        setNameError("変更できませんでした。");
        return;
      }
      setEditingName(false);
      await refresh();
    });
  }

  function startEditWorkplaceInfo() {
    setWorkLocationDraft(data?.workLocation ?? "");
    setEmergencyContactDraft(data?.emergencyContact ?? "");
    setEditingWorkplaceInfo(true);
  }

  function startEditAddressPhone() {
    setAddressDraft(data?.clientAddress ?? "");
    setPhoneDraft(data?.clientPhoneNumber ?? "");
    setEditingAddressPhone(true);
  }

  function submitAddressPhone() {
    startTransition(async () => {
      await updateClientAddressPhoneAction(relationshipId, { address: addressDraft, phoneNumber: phoneDraft });
      setEditingAddressPhone(false);
      await refresh();
    });
  }

  function submitWorkplaceInfo() {
    startTransition(async () => {
      await updateRelationshipWorkplaceInfoAction(relationshipId, workLocationDraft, emergencyContactDraft);
      setEditingWorkplaceInfo(false);
      await refresh();
    });
  }

  function submitUnplace() {
    const target = unplaceConfirmTarget;
    if (!target) return;
    setUnplaceConfirmTarget(null);
    startTransition(async () => {
      await unplaceStaffAction(relationshipId, target.staffUserId, cancelFuture);
      await refresh();
    });
  }

  function submitUntag() {
    const target = untagConfirmTarget;
    if (!target) return;
    setUntagConfirmTarget(null);
    startTransition(async () => {
      await updateStaffAgencyTagAction(target.membershipId, null);
      await refresh();
    });
  }

  function handleUpgrade() {
    startTransition(async () => {
      const url = kind === "client" ? await inviteClientUpgradeAction(relationshipId) : await inviteAgencyUpgradeAction(relationshipId);
      setUpgradeUrl(url);
    });
  }

  function submitDeleteRelationship() {
    setDeleteError(null);
    startTransition(async () => {
      const result = await deleteCompanyRelationshipAction(relationshipId);
      if (result?.error) {
        setDeleteError(
          result.error === "has_activity"
            ? "稼働実績があるため削除できません。"
            : result.error === "has_open_orders"
              ? "募集中のオーダーがあります。先にオーダーを取り下げてください。"
            : "削除できませんでした。",
        );
        setShowDeleteConfirm(false);
        return;
      }
      setShowDeleteConfirm(false);
      onClose();
      router.refresh();
    });
  }

  function submitDeactivate() {
    setShowDeactivateConfirm(false);
    startTransition(async () => {
      await setRelationshipStatusAction(relationshipId, "INACTIVE");
      await refresh();
    });
  }

  function reactivate() {
    startTransition(async () => {
      await setRelationshipStatusAction(relationshipId, "ACTIVE");
      await refresh();
    });
  }

  function refresh() {
    return getClientMonthDetailAction(relationshipId, year, month)
      .then((d) => {
        setData(d);
      })
      .catch(() => {
        setLoadError(true);
      });
  }

  // 業務報告の承認のタイミング（仮の依頼主だけ）。チームの紐付けと一緒に「編集」で変える
  const [approvalTiming, setApprovalTiming] = useState<"EACH" | "MONTHLY">("EACH");
  // タップした勤務の業務報告の詳細
  const [reportDetailShiftId, setReportDetailShiftId] = useState<string | null>(null);
  // 「未承認数」から開く、その月の未承認をまとめて承認する画面
  const [bulkApproveOpen, setBulkApproveOpen] = useState(false);
  // 請求書の締め日（""＝末日締め）
  const [closingDay, setClosingDay] = useState("");
  // 請求書の時給の時間の丸め（"same"＝会社の給与と同じ）
  const [roundingUnit, setRoundingUnit] = useState<string>("same");
  const [roundingMode, setRoundingMode] = useState<TimeRoundingMode>("DOWN");

  function startEditTeams(teams: ClientMonthDetail["teams"]) {
    setTeamSelection(new Set(teams.map((t) => t.teamId)));
    setApprovalTiming(data?.reportApprovalTiming === "MONTHLY" ? "MONTHLY" : "EACH");
    setClosingDay(data?.invoiceClosingDay ? String(data.invoiceClosingDay) : "");
    setRoundingUnit(data?.billingRounding ? String(data.billingRounding.minutes) : "same");
    setRoundingMode((data?.billingRounding?.mode as TimeRoundingMode | undefined) ?? "DOWN");
  }

  function submitTeams() {
    startTransition(async () => {
      await setClientTeamsAction(relationshipId, Array.from(teamSelection));
      if (data?.isProxy && data.reportApprovalTiming !== approvalTiming) {
        await updateReportApprovalTimingAction(relationshipId, approvalTiming);
      }
      const nextClosingDay = closingDay ? Number(closingDay) : null;
      if (data && (data.invoiceClosingDay ?? null) !== nextClosingDay) {
        await updateInvoiceClosingDayAction(relationshipId, nextClosingDay);
      }
      const nextRounding = roundingUnit === "same" ? null : { minutes: Number(roundingUnit), mode: Number(roundingUnit) > 1 ? roundingMode : "DOWN" };
      const prevRounding = data?.billingRounding ?? null;
      if (JSON.stringify(nextRounding) !== JSON.stringify(prevRounding ? { minutes: prevRounding.minutes, mode: prevRounding.mode } : null)) {
        await updateBillingRoundingAction(relationshipId, nextRounding);
      }
      await refresh();
      setSettingsSaved(true);
    });
  }

  useEffect(() => {
    let cancelled = false;
    getClientMonthDetailAction(relationshipId, year, month)
      .then((d) => {
        if (cancelled) return;
        setData(d);
      })
      .catch(() => {
        if (cancelled) return;
        setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [relationshipId, year, month]);

  function shiftMonth(delta: number) {
    const d = new Date(Date.UTC(year, month - 1 + delta, 1));
    const newYear = d.getUTCFullYear();
    const newMonth = d.getUTCMonth() + 1;
    const cutoff = data?.historyCutoff;
    if (cutoff && (newYear < cutoff.year || (newYear === cutoff.year && newMonth < cutoff.month))) {
      return;
    }
    setYear(newYear);
    setMonth(newMonth);
  }

  const atHistoryCutoff = Boolean(data?.historyCutoff && data.historyCutoff.year === year && data.historyCutoff.month === month);

  return (
    <div className="fixed inset-0 z-30 flex justify-end bg-black/30" onClick={onClose}>
      <div
        className="flex h-full w-full max-w-md flex-col overflow-y-auto bg-white px-6 pb-6 pt-[calc(1.5rem+env(safe-area-inset-top)*1.5)] shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <button type="button" onClick={onClose} className="mb-2 self-start text-sm text-muted">
          ← 閉じる
        </button>

        {!data ? (
          loadError ? (
            <p className="text-sm text-muted">この情報は表示できません（権限がないか、対象が見つかりません）。</p>
          ) : (
            <p className="text-sm text-muted">読み込み中…</p>
          )
        ) : (
          <>
            <div className="mb-3 flex items-start justify-between gap-2">
              {editingName ? (
                <div className="flex flex-1 flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={nameDraft}
                      onChange={(e) => setNameDraft(e.target.value)}
                      className="min-w-0 flex-1 rounded-lg border border-border px-2 py-1 text-lg font-bold"
                    />
                    <button
                      type="button"
                      disabled={pending || !nameDraft.trim()}
                      onClick={submitName}
                      className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-60"
                    >
                      保存
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingName(false)}
                      className="shrink-0 rounded-lg border border-border px-3 py-1.5 text-xs"
                    >
                      キャンセル
                    </button>
                  </div>
                  {nameError ? <p className="text-xs text-red-600">{nameError}</p> : null}
                </div>
              ) : (
                <h2 className="font-serif-jp text-xl font-bold">
                  {data.name}
                  {data.isProxy && data.isOwner ? (
                    <button
                      type="button"
                      onClick={startEditName}
                      aria-label="名称を変更"
                      className="ml-1.5 align-middle text-xs text-muted hover:text-primary"
                    >
                      <span className="inline-block scale-x-[-1]">✎</span>
                    </button>
                  ) : null}
                  {data.status === "INACTIVE" ? (
                    <span className="ml-2 rounded-full bg-gray-200 px-2 py-0.5 text-xs font-normal text-gray-600">連携終了済み</span>
                  ) : null}
                </h2>
              )}
              <div className="flex shrink-0 items-center gap-3">
                {data.canDeactivate ? (
                  data.status === "ACTIVE" ? (
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => setShowDeactivateConfirm(true)}
                      className="text-xs text-muted hover:text-red-600 disabled:opacity-60"
                    >
                      連携を終了する
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={pending}
                      onClick={reactivate}
                      className="text-xs text-primary hover:underline disabled:opacity-60"
                    >
                      連携を再開する
                    </button>
                  )
                ) : null}
                {/* 削除は仮アカウントの取引先だけ。本アカウントで連携している相手は「連携を終了する」で止める */}
                {data.isOwner && data.isProxy ? (
                  <button
                    type="button"
                    onClick={() => setShowDeleteConfirm(true)}
                    className="text-xs text-muted hover:text-red-600"
                  >
                    取引先情報を削除
                  </button>
                ) : null}
              </div>
            </div>

            {deleteError ? <p className="mb-3 text-xs text-red-600">{deleteError}</p> : null}

            {data.isProxy ? (
              <div className="mb-4 rounded-lg border border-accent/40 bg-accent/10 p-3 text-xs">
                {upgradeUrl ? (
                  <CopyUrlField url={upgradeUrl} size="sm" />
                ) : (
                  <div className="flex items-center justify-between gap-2">
                    <span>名前だけの登録です。招待URLを送ると、相手の会社もTeeRAを使えます。</span>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={handleUpgrade}
                      className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-60"
                    >
                      招待URLを発行する
                    </button>
                  </div>
                )}
              </div>
            ) : null}

            {kind === "client" ? (
              (
                <div className="mb-4 flex flex-wrap items-center gap-1">
                  {data.teams.length === 0 ? (
                    <span className="text-xs text-muted">紐づくチームなし</span>
                  ) : (
                    data.teams.map((t) => (
                      <span key={t.teamId} className="rounded-md bg-emerald-100 px-2 py-1 text-xs font-medium text-emerald-900">
                        {t.teamName}
                      </span>
                    ))
                  )}
                  {data.isProxy && data.reportApprovalTiming === "MONTHLY" ? (
                    <span className="rounded-md bg-amber-50 px-2 py-1 text-xs font-medium text-amber-900">業務報告は締め日にまとめて承認</span>
                  ) : null}
                  {data.invoiceClosingDay ? (
                    <span className="rounded-md bg-sky-50 px-2 py-1 text-xs font-medium text-sky-900">請求書：{closingDayLabel(data.invoiceClosingDay)}</span>
                  ) : null}
                  {data.billingRounding ? (
                    <span className="rounded-md bg-sky-50 px-2 py-1 text-xs font-medium text-sky-900" data-testid="client-billing-rounding">
                      請求の時給：{roundingLabel({ minutes: data.billingRounding.minutes, mode: data.billingRounding.mode as TimeRoundingMode })}
                    </span>
                  ) : null}
                </div>
              )
            ) : null}

            <div className="mb-4 flex shrink-0 gap-4 overflow-x-auto border-b border-border text-sm">
              <button
                type="button"
                onClick={() => setTab("history")}
                className={`shrink-0 whitespace-nowrap border-b-2 px-1 py-2 font-semibold ${tab === "history" ? "border-accent text-primary" : "border-transparent text-muted"}`}
              >
                稼働履歴
              </button>
              <button
                type="button"
                onClick={() => setTab("staff")}
                className={`shrink-0 whitespace-nowrap border-b-2 px-1 py-2 font-semibold ${tab === "staff" ? "border-accent text-primary" : "border-transparent text-muted"}`}
              >
                スタッフ一覧
              </button>
              {kind === "client" ? (
                <button
                  type="button"
                  onClick={() => setTab("rates")}
                  className={`shrink-0 whitespace-nowrap border-b-2 px-1 py-2 font-semibold ${tab === "rates" ? "border-accent text-primary" : "border-transparent text-muted"}`}
                >
                  単価
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setTab("note")}
                className={`shrink-0 whitespace-nowrap border-b-2 px-1 py-2 font-semibold ${tab === "note" ? "border-accent text-primary" : "border-transparent text-muted"}`}
              >
                社内メモ
              </button>
              {kind === "client" ? (
                <button
                  type="button"
                  onClick={() => {
                    startEditTeams(data.teams);
                    setSettingsSaved(false);
                    setTab("settings");
                  }}
                  className={`shrink-0 whitespace-nowrap border-b-2 px-1 py-2 font-semibold ${tab === "settings" ? "border-accent text-primary" : "border-transparent text-muted"}`}
                >
                  設定
                </button>
              ) : null}
            </div>

            {tab === "history" ? (
              <div>
                {atHistoryCutoff ? (
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-accent/10 px-3 py-2 text-xs text-primary">
                    <span>無料プランでは過去データの閲覧は直近3ヶ月までです。それ以前を見るにはプランのアップグレードが必要です。</span>
                    <Link href="/company/wallet" className="shrink-0 font-semibold underline whitespace-nowrap">
                      プランをアップグレードする
                    </Link>
                  </div>
                ) : null}
                <div className="mb-4 flex items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => shiftMonth(-1)}
                    disabled={atHistoryCutoff}
                    aria-label="前の月"
                    className="rounded-full p-2 text-muted hover:bg-background hover:text-primary disabled:cursor-not-allowed disabled:text-border disabled:hover:bg-transparent"
                  >
                    <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4">
                      <path d="M12.5 15L7.5 10L12.5 5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>
                  <span className="font-serif-jp text-lg font-bold">
                    {year}年{month}月
                  </span>
                  <button
                    type="button"
                    onClick={() => shiftMonth(1)}
                    aria-label="次の月"
                    className="rounded-full p-2 text-muted hover:bg-background hover:text-primary"
                  >
                    <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4">
                      <path d="M7.5 5L12.5 10L7.5 15" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>
                </div>

                <div
                  className={`mb-4 grid gap-2 text-center ${
                    kind === "client" || (kind === "agency" && data.isProxy) ? "grid-cols-3" : "grid-cols-2"
                  }`}
                >
                  <div className="rounded-lg border border-border px-2 py-3">
                    <p className="text-xs text-muted">稼働時間</p>
                    <StatNumber value={data.workedHours} unit="h" />
                  </div>
                  {data.pendingReports.length > 0 ? (
                    // 枠ごと押すと、その月の未承認をまとめて承認できる
                    <button
                      type="button"
                      onClick={() => setBulkApproveOpen(true)}
                      className="rounded-lg border border-border px-2 py-3 hover:border-primary"
                      data-testid="bulk-approve-open"
                    >
                      <p className="text-xs font-semibold text-primary">未承認数 ›</p>
                      <StatNumber value={data.unapprovedCount} unit="件" className="text-rose-600" />
                    </button>
                  ) : (
                    <div className="rounded-lg border border-border px-2 py-3">
                      <p className="text-xs text-muted">未承認数</p>
                      <StatNumber value={data.unapprovedCount} unit="件" className="text-rose-600" />
                    </div>
                  )}
                  {kind === "client" ? (
                    // ほかの2つと同じ形（見出し＋数字）にそろえ、枠ごと押すと請求書を開く（見出しの「›」で押せることを示す）
                    <button
                      type="button"
                      onClick={() =>
                        router.push(`/company/invoices?month=${year}-${String(month).padStart(2, "0")}&client=${relationshipId}`)
                      }
                      className="rounded-lg border border-border px-2 py-3 hover:border-primary"
                    >
                      <p className="text-xs font-semibold text-primary">請求明細 ›</p>
                      {data.invoiceTotal === null ? (
                        <p className="py-0.5 text-base font-bold text-muted">未作成</p>
                      ) : (
                        <StatNumber value={data.invoiceTotal} unit="円" />
                      )}
                    </button>
                  ) : null}
                  {kind === "agency" && data.isProxy ? (
                    <PdfLink
                      href={`/api/agency-relationships/${relationshipId}/performance-pdf?y=${year}&m=${month}`}
                      className="rounded-lg border border-border px-2 py-3 hover:border-primary"
                    >
                      <p className="text-xs font-semibold text-primary">実績PDF ›</p>
                      <p className="text-lg font-bold">PDF</p>
                    </PdfLink>
                  ) : null}
                </div>

                <ul className="flex flex-col gap-1">
                  {data.days.map((d) => (
                    <li key={d.shiftId} className="border-b border-border/50">
                      {/* スタッフの詳細と同じ並び（日付・スタッフ・時間・状態）。タップで業務報告の詳細を開く */}
                      <button
                        type="button"
                        onClick={() => setReportDetailShiftId(d.shiftId)}
                        className="grid w-full grid-cols-[44px_1fr_auto_64px] items-center gap-2 py-2.5 text-left text-xs hover:bg-background"
                      >
                        <span>{d.date.slice(5)}</span>
                        <span className="min-w-0">
                          <span className="block truncate font-medium">{d.staffName}</span>
                          {d.taskName ? (
                            <span className="block truncate text-[11px] text-muted">{d.taskName}</span>
                          ) : (
                            // 業務内容が無いと単価が決まらず請求書に載らないので、目立たせる（タップして直せる）
                            <span className="block truncate text-[11px] font-semibold text-amber-700" data-testid="missing-task-name">
                              業務内容なし
                            </span>
                          )}
                        </span>
                        <span className="whitespace-nowrap text-muted">{timeLabel(d)}</span>
                        {d.approvalStatus ? (
                          <span
                            className={`whitespace-nowrap rounded-md px-1.5 py-0.5 text-center font-semibold ${APPROVAL_PILL[d.approvalStatus]}`}
                          >
                            {APPROVAL_LABEL[d.approvalStatus]}
                          </span>
                        ) : (
                          <span className="whitespace-nowrap rounded-md bg-gray-100 px-1.5 py-0.5 text-center font-semibold text-gray-600">
                            未提出
                          </span>
                        )}
                      </button>
                    </li>
                  ))}
                  {data.days.length === 0 ? <p className="py-6 text-center text-sm text-muted">この月のシフトはありません。</p> : null}
                </ul>
              </div>
            ) : null}

            {tab === "staff" ? (
              <div>
                {kind === "agency" && data.isProxy ? (
                  <div>
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <p className="text-xs font-medium text-muted">この派遣会社のスタッフ</p>
                      <button
                        type="button"
                        onClick={() => setShowAgencyInviteModal(true)}
                        className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground"
                      >
                        ＋派遣スタッフを招待
                      </button>
                    </div>
                    <ul className="flex flex-col gap-1">
                      {data.taggedStaff.map((s) => (
                        <li
                          key={s.userId}
                          className="flex items-center justify-between gap-2 rounded-lg border border-border bg-background/40 px-3 py-2 text-sm"
                        >
                          <button type="button" onClick={() => onOpenStaff(s.userId)} className="flex-1 text-left hover:text-primary">
                            {s.name}
                          </button>
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() => setUntagConfirmTarget({ membershipId: s.membershipId, name: s.name })}
                            className="shrink-0 text-xs text-muted hover:text-red-600"
                          >
                            所属解除
                          </button>
                        </li>
                      ))}
                      {data.taggedStaff.length === 0 ? (
                        <p className="py-2 text-center text-xs text-muted">スタッフはまだいません。</p>
                      ) : null}
                    </ul>
                  </div>
                ) : (
                  <>
                    <p className="mb-2 text-xs font-medium text-muted">配属中スタッフ</p>
                    <ul className="flex flex-col gap-2">
                      {data.placements
                        .filter((p) => p.active)
                        .map((p) => (
                          <li key={p.staffUserId} className="flex items-center justify-between gap-2 rounded-lg border border-border text-sm hover:border-primary">
                            {/* 押すとスタッフ一覧のそのスタッフの詳細を開く */}
                            <button
                              type="button"
                              onClick={() => onOpenStaff(p.staffUserId)}
                              className="min-w-0 flex-1 p-3 text-left hover:text-primary"
                              data-testid="placement-staff"
                            >
                              {p.staffName}
                              <span className="ml-1 text-xs text-muted">（{p.startedAt}〜）</span>
                            </button>
                            <button
                              type="button"
                              disabled={pending}
                              onClick={() => {
                                setCancelFuture(false);
                                setUnplaceConfirmTarget(p);
                              }}
                              className="shrink-0 p-3 text-xs text-muted hover:text-red-600"
                            >
                              配属解除
                            </button>
                          </li>
                        ))}
                      {data.placements.filter((p) => p.active).length === 0 ? (
                        <p className="py-4 text-center text-sm text-muted">配属中のスタッフはいません。</p>
                      ) : null}
                    </ul>
                    {data.placements.some((p) => !p.active) ? (
                      <button
                        type="button"
                        onClick={() => setShowPlacementHistory((v) => !v)}
                        className="mt-2 text-xs text-muted hover:text-primary"
                      >
                        {showPlacementHistory ? "解除履歴を隠す" : "解除履歴を表示"}
                      </button>
                    ) : null}
                    {showPlacementHistory ? (
                      <ul className="mt-2 flex flex-col gap-2">
                        {data.placements
                          .filter((p) => !p.active)
                          .map((p) => (
                            <li key={`${p.staffUserId}-${p.endedAt}`}>
                              <button
                                type="button"
                                onClick={() => onOpenStaff(p.staffUserId)}
                                className="w-full rounded-lg border border-border bg-background/40 p-3 text-left text-xs text-muted hover:border-primary hover:text-primary"
                              >
                                {p.staffName}（{p.startedAt}〜{p.endedAt}・配属解除）
                              </button>
                            </li>
                          ))}
                      </ul>
                    ) : null}
                  </>
                )}
              </div>
            ) : null}

            {tab === "rates" ? (
              <PlacementRatesTab
                relationshipId={relationshipId}
                rates={data.placementRates}
                clientCancelRule={data.clientCancelRule}
                knownTaskNames={knownTaskNames}
                onChanged={refresh}
              />
            ) : null}

            {tab === "settings" && kind === "client" ? (
                <div className="flex flex-col rounded-lg border border-border bg-background/40 p-3" data-testid="client-settings">
                  <p className="mb-1 text-xs font-medium">紐づくチーム（複数選択可・シフト作成時に上に出す依頼主）</p>
                  <div className="mb-3 flex flex-col gap-1">
                    {allTeams.map((team) => (
                      <label key={team.id} className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={teamSelection.has(team.id)}
                          disabled={pending}
                          onChange={(e) =>
                            setTeamSelection((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(team.id);
                              else next.delete(team.id);
                              return next;
                            })
                          }
                        />
                        {team.name}
                      </label>
                    ))}
                    {allTeams.length === 0 ? <p className="text-xs text-muted">チームがまだありません。</p> : null}
                  </div>
                  <label className="mb-3 flex flex-col gap-1 text-xs">
                    <span className="font-medium">請求書の締め日（例：20日締めなら「11月分」は10/21〜11/20の勤務）</span>
                    <select
                      value={closingDay}
                      disabled={pending}
                      onChange={(e) => setClosingDay(e.target.value)}
                      aria-label="請求書の締め日"
                      className="rounded-lg border border-border bg-white px-3 py-2 text-sm"
                    >
                      {CLOSING_DAY_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="mb-3 flex flex-col gap-1 text-xs" data-testid="billing-rounding">
                    <span className="font-medium">請求書の時給の時間の丸め（1日の実働）</span>
                    <div className="flex gap-2">
                      <select
                        value={roundingUnit}
                        disabled={pending}
                        onChange={(e) => setRoundingUnit(e.target.value)}
                        aria-label="請求の丸めの単位"
                        className="rounded-lg border border-border bg-white px-3 py-2 text-sm"
                      >
                        <option value="same">給与と同じ（設定＞会社情報）</option>
                        {ROUNDING_UNIT_OPTIONS.map((u) => (
                          <option key={u} value={String(u)}>
                            {u === 1 ? "1分単位（丸めない）" : `${u}分単位`}
                          </option>
                        ))}
                      </select>
                      {roundingUnit !== "same" && Number(roundingUnit) > 1 ? (
                        <select
                          value={roundingMode}
                          disabled={pending}
                          onChange={(e) => setRoundingMode(e.target.value as TimeRoundingMode)}
                          aria-label="請求の丸め方"
                          className="rounded-lg border border-border bg-white px-3 py-2 text-sm"
                        >
                          {(Object.keys(ROUNDING_MODE_LABEL) as TimeRoundingMode[]).map((m) => (
                            <option key={m} value={m}>
                              {ROUNDING_MODE_LABEL[m]}
                            </option>
                          ))}
                        </select>
                      ) : null}
                    </div>
                    <span className="text-muted">スタッフの給料とは別に、この依頼主への請求だけ丸め方を変えられます。</span>
                  </div>
                  {data.isProxy ? (
                    <label className="mb-3 flex flex-col gap-1 text-xs">
                      <span className="font-medium">業務報告の承認（依頼主に確認するタイミング）</span>
                      <select
                        value={approvalTiming}
                        disabled={pending}
                        onChange={(e) => setApprovalTiming(e.target.value as "EACH" | "MONTHLY")}
                        className="rounded-lg border border-border bg-white px-3 py-2 text-sm"
                      >
                        <option value="EACH">その都度承認する</option>
                        <option value="MONTHLY">締め日にまとめて承認する（期間の途中はやること・通知に出さない）</option>
                      </select>
                    </label>
                  ) : null}
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={pending}
                      onClick={submitTeams}
                      className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-60"
                    >
                      保存
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        startEditTeams(data.teams);
                        setSettingsSaved(false);
                      }}
                      className="rounded-lg border border-border px-3 py-1.5 text-xs"
                    >
                      元に戻す
                    </button>
                    {settingsSaved ? <span className="self-center text-xs text-emerald-700">保存しました</span> : null}
                  </div>
                </div>
            ) : null}

            {tab === "note" ? (
              <div className="flex flex-col gap-4">
                {kind === "client" ? (
                  <div className="flex flex-col gap-3 border-b border-border/60 pb-4">
                    {editingWorkplaceInfo ? (
                      <div className="flex flex-col gap-2">
                        <label className="flex flex-col gap-1 text-xs">
                          <span className="text-muted">勤務地</span>
                          <input
                            type="text"
                            value={workLocationDraft}
                            onChange={(e) => setWorkLocationDraft(e.target.value)}
                            placeholder="例：東京都渋谷区1-2-3 ○○ビル3F"
                            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                          />
                        </label>
                        <label className="flex flex-col gap-1 text-xs">
                          <span className="text-muted">緊急連絡先</span>
                          <input
                            type="text"
                            value={emergencyContactDraft}
                            onChange={(e) => setEmergencyContactDraft(e.target.value)}
                            placeholder="例：現場責任者 090-1234-5678"
                            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                          />
                        </label>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            disabled={pending}
                            onClick={submitWorkplaceInfo}
                            className="rounded-lg bg-primary px-4 py-1.5 text-sm font-semibold text-primary-foreground disabled:opacity-60"
                          >
                            保存
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingWorkplaceInfo(false)}
                            className="rounded-lg border border-border px-4 py-1.5 text-sm"
                          >
                            キャンセル
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="rounded-lg border border-border p-3 text-sm">
                        <div className="flex flex-col gap-1">
                          <p>
                            <span className="text-xs font-semibold text-muted">勤務地：</span>
                            {data.workLocation || "未設定"}
                          </p>
                          <p>
                            <span className="text-xs font-semibold text-muted">緊急連絡先：</span>
                            {data.emergencyContact || "未設定"}
                          </p>
                        </div>
                        <button type="button" onClick={startEditWorkplaceInfo} className="mt-2 text-xs text-primary underline">
                          編集する
                        </button>
                      </div>
                    )}
                  </div>
                ) : null}

                {kind === "agency" ? (
                <div>
                  <div className="mb-2 rounded-lg border border-primary/40 bg-primary/5 p-3 text-sm">
                    {editingAddressPhone ? (
                      <div className="flex flex-col gap-2">
                        <label className="flex flex-col gap-1 text-xs">
                          住所
                          <input
                            type="text"
                            value={addressDraft}
                            onChange={(e) => setAddressDraft(e.target.value)}
                            className="rounded-lg border border-border px-2 py-1.5 text-sm"
                          />
                        </label>
                        <label className="flex flex-col gap-1 text-xs">
                          電話番号
                          <input
                            type="text"
                            value={phoneDraft}
                            onChange={(e) => setPhoneDraft(e.target.value)}
                            className="rounded-lg border border-border px-2 py-1.5 text-sm"
                          />
                        </label>
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingAddressPhone(false)}
                            className="rounded-lg border border-border px-3 py-1.5 text-xs"
                          >
                            キャンセル
                          </button>
                          <button
                            type="button"
                            disabled={pending}
                            onClick={submitAddressPhone}
                            className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-60"
                          >
                            保存する
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p>住所：{data.clientAddress || "未設定"}</p>
                          <p>電話番号：{data.clientPhoneNumber || "未設定"}</p>
                        </div>
                        <button
                          type="button"
                          onClick={startEditAddressPhone}
                          className="shrink-0 text-xs text-primary hover:underline"
                        >
                          編集
                        </button>
                      </div>
                    )}
                  </div>
                </div>
                ) : null}

                <div>
                  <div className="mb-2 flex items-center justify-end">
                    <button
                      type="button"
                      onClick={() => {
                        setNewNoteTitle("");
                        setShowNoteForm(true);
                      }}
                      className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground"
                    >
                      ＋メモ作成
                    </button>
                  </div>
                  <GroupedNoteList
                    notes={data.relationshipNotes}
                    pending={pending}
                    renderBody={(n) => (
                      <>
                        {n.visibleToStaff ? (
                          <span className="mb-1 inline-block rounded-full bg-accent/20 px-2 py-0.5 text-xs font-semibold text-accent">
                            スタッフに共有中
                          </span>
                        ) : null}
                        {n.content ? <p className="whitespace-pre-wrap wrap-anywhere">{n.content}</p> : null}
                        <NoteAttachmentList attachments={n.attachments} />
                      </>
                    )}
                    onDelete={(n) => setDeleteNoteConfirmTarget(n)}
                    onSetTitle={(targets, title) =>
                      startTransition(async () => {
                        for (const n of targets) await setRelationshipNoteTitleAction(n.id, title);
                        await refresh();
                      })
                    }
                    onContinue={(title) => {
                      setNewNoteTitle(title);
                      setShowNoteForm(true);
                    }}
                  />
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>

      {showDeleteConfirm ? (
        <ConfirmDialog
          message={
            data?.isProxy
              ? "この取引先情報を削除します。元に戻せません。よろしいですか？"
              : "この取引先との連携を解除します。相手企業との紐付けも解除され、元に戻せません。よろしいですか？"
          }
          confirmLabel="削除する"
          pending={pending}
          onConfirm={submitDeleteRelationship}
          onCancel={() => setShowDeleteConfirm(false)}
        />
      ) : null}

      {showDeactivateConfirm ? (
        <ConfirmDialog
          message="この連携を終了します。稼働実績は残りますが、以後シフト作成・求人経由での配属・スタッフ側の契約書ページなどの対象から外れます。あとで「連携を再開する」でいつでも元に戻せます。よろしいですか？"
          confirmLabel="終了する"
          pending={pending}
          onConfirm={submitDeactivate}
          onCancel={() => setShowDeactivateConfirm(false)}
        />
      ) : null}

      {unplaceConfirmTarget ? (
        <ConfirmDialog
          message={`${unplaceConfirmTarget.staffName}さんの配属を解除します。以後オーダーへの応募はできなくなります（シフト作成やオーダーへのアサインで再配属できます）。よろしいですか？`}
          extra={
            <FutureShiftsNote
              staffUserId={unplaceConfirmTarget.staffUserId}
              companyRelationshipId={relationshipId}
              checked={cancelFuture}
              onChange={setCancelFuture}
            />
          }
          confirmLabel="配属解除する"
          pending={pending}
          onConfirm={submitUnplace}
          onCancel={() => setUnplaceConfirmTarget(null)}
        />
      ) : null}

      {untagConfirmTarget ? (
        <ConfirmDialog
          message={`${untagConfirmTarget.name}さんの所属をこの派遣会社から外します。自社スタッフとしてはそのまま残ります。よろしいですか？`}
          confirmLabel="所属解除する"
          pending={pending}
          onConfirm={submitUntag}
          onCancel={() => setUntagConfirmTarget(null)}
        />
      ) : null}

      {deleteNoteConfirmTarget ? (
        <ConfirmDialog
          message="このメモを削除します。よろしいですか？"
          confirmLabel="削除する"
          pending={pending}
          onConfirm={() => {
            const target = deleteNoteConfirmTarget;
            startTransition(async () => {
              await deleteRelationshipNoteAction(target.id);
              await refresh();
            });
            setDeleteNoteConfirmTarget(null);
          }}
          onCancel={() => setDeleteNoteConfirmTarget(null)}
        />
      ) : null}

      {showNoteForm && data ? (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4"
          onClick={(e) => {
            e.stopPropagation();
            setShowNoteForm(false);
          }}
        >
          <div className="max-h-popup w-full overflow-y-auto max-w-sm rounded-2xl bg-white p-5 shadow-lg" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <h4 className="font-serif-jp text-base font-bold text-primary">メモを作成</h4>
              <button type="button" onClick={() => setShowNoteForm(false)} aria-label="閉じる" className="text-muted hover:text-primary">
                ✕
              </button>
            </div>
            <NoteTitleInput value={newNoteTitle} onChange={setNewNoteTitle} titles={noteTitles(data.relationshipNotes)} />
            <textarea
              value={newNoteContent}
              onChange={(e) => setNewNoteContent(e.target.value)}
              rows={5}
              placeholder="この取引先に関するメモを入力"
              className="w-full rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            />
            <NoteAttachmentPicker
              value={newNoteAttachments}
              onChange={setNewNoteAttachments}
              onUploadingChange={setNoteUploading}
            />
            {kind === "client" ? (
              <label className="mt-2 flex items-center gap-2 text-xs text-muted">
                <input
                  type="checkbox"
                  checked={newNoteVisibleToStaff}
                  onChange={(e) => setNewNoteVisibleToStaff(e.target.checked)}
                />
                スタッフにも共有する
              </label>
            ) : null}
            <button
              type="button"
              disabled={pending || noteUploading || (!newNoteContent.trim() && newNoteAttachments.length === 0)}
              onClick={() =>
                startTransition(async () => {
                  await addRelationshipNoteAction(
                    data.relationshipId,
                    newNoteContent,
                    newNoteVisibleToStaff,
                    newNoteAttachments,
                    newNoteTitle,
                  );
                  setNewNoteAttachments([]);
                  setNewNoteContent("");
                  setNewNoteTitle("");
                  setNewNoteVisibleToStaff(false);
                  setShowNoteForm(false);
                  await refresh();
                })
              }
              className="mt-3 w-full rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
            >
              作成
            </button>
          </div>
        </div>
      ) : null}

      {showAgencyInviteModal ? (
        <AgencyInviteModal
          relationshipId={relationshipId}
          agencyName={data?.name ?? ""}
          onClose={() => setShowAgencyInviteModal(false)}
        />
      ) : null}
      {reportDetailShiftId ? (
        <WorkReportDetailModal shiftId={reportDetailShiftId} onClose={() => setReportDetailShiftId(null)} onChanged={() => void refresh()} />
      ) : null}
      {bulkApproveOpen && data ? (
        <BulkApproveModal
          reports={data.pendingReports}
          onClose={() => setBulkApproveOpen(false)}
          onDone={() => {
            setBulkApproveOpen(false);
            void refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function AgencyInviteModal({
  relationshipId,
  agencyName,
  onClose,
}: {
  relationshipId: string;
  agencyName: string;
  onClose: () => void;
}) {
  const [pending, startTransition] = useTransition();
  const [url, setUrl] = useState<string | null>(null);

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4" onClick={onClose}>
      <div className="max-h-popup w-full overflow-y-auto max-w-md rounded-2xl bg-white p-6 shadow-lg" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between">
          <h3 className="font-serif-jp text-lg font-bold text-primary">派遣スタッフを招待する</h3>
          <button type="button" onClick={onClose} className="text-muted">
            ✕
          </button>
        </div>
        <p className="mb-4 text-sm text-muted">
          これは「{agencyName}」の派遣スタッフを招待するためのURLです。このURLを共有してください。1回のみ使用できます。開いた方はこの派遣会社のスタッフとして登録されます。
        </p>

        {!url ? (
          <button
            type="button"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                const generated = await inviteAgencyTaggedStaffAction(relationshipId);
                setUrl(generated);
              })
            }
            className="w-full rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
          >
            招待URLを発行する
          </button>
        ) : (
          <CopyUrlField url={url} />
        )}
      </div>
    </div>
  );
}

const WAGE_TYPE_OPTIONS: { value: "HOURLY" | "DAILY" | "MONTHLY"; label: string }[] = [
  { value: "HOURLY", label: "時給" },
  { value: "DAILY", label: "日給" },
  { value: "MONTHLY", label: "月給" },
];

const NEW_TASK_NAME_SENTINEL = "__new__";

// 単価は上書きしない — 編集は新しいバージョンを開始日付きで積む。削除は
// 承認済みの実績シフトで一度も参照されていないものだけ可能（間違い登録の
// 取消し用）。既に使われた単価は削除できず、そのまま残しておく。
function PlacementRatesTab({
  relationshipId,
  rates,
  clientCancelRule,
  knownTaskNames,
  onChanged,
}: {
  relationshipId: string;
  rates: PlacementRate[];
  clientCancelRule: CancelRule | null;
  knownTaskNames: string[];
  onChanged: () => Promise<void>;
}) {
  const [pending, startTransition] = useTransition();
  const [amendingId, setAmendingId] = useState<string | null>(null);
  const [amendWageType, setAmendWageType] = useState<"HOURLY" | "DAILY" | "MONTHLY">("HOURLY");
  const [amendAmount, setAmendAmount] = useState("");
  const [amendHolidayAmount, setAmendHolidayAmount] = useState("");
  const [amendEffectiveFrom, setAmendEffectiveFrom] = useState(todayJst());
  // 「請求なし」（研修など。0円として保存し、請求書に載せない）
  const [amendNoCharge, setAmendNoCharge] = useState(false);
  const [newNoCharge, setNewNoCharge] = useState(false);
  const [deleteError, setDeleteError] = useState<{ id: string; message: string } | null>(null);
  const [showNewForm, setShowNewForm] = useState(false);
  const [showMerge, setShowMerge] = useState(false);
  const [newTaskNameMode, setNewTaskNameMode] = useState<"pick" | "custom">("custom");
  const [newTaskName, setNewTaskName] = useState("");
  const [newWageType, setNewWageType] = useState<"HOURLY" | "DAILY" | "MONTHLY">("HOURLY");
  const [newAmount, setNewAmount] = useState("");
  const [newHolidayAmount, setNewHolidayAmount] = useState("");
  const [newEffectiveFrom, setNewEffectiveFrom] = useState(todayJst());
  const [newCancelDraft, setNewCancelDraft] = useState<CancelRuleDraft>(() => newTaskCancelRuleDraft(rates, clientCancelRule));
  // 「変更」の画面：単価と一緒に、時間の丸め・残業・キャンセル規定も変えて、まとめて保存する
  const [amendRounding, setAmendRounding] = useState("inherit");
  const [amendOvertime, setAmendOvertime] = useState<OvertimeDraft>(() => overtimeDraft(null));
  const [amendCancel, setAmendCancel] = useState<CancelRuleDraft | null>(null);
  const [amendAlsoSiblings, setAmendAlsoSiblings] = useState(true);
  const [amendError, setAmendError] = useState<string | null>(null);

  function openNewForm() {
    setShowNewForm(true);
    setNewCancelDraft(newTaskCancelRuleDraft(rates, clientCancelRule));
    setNewTaskName("");
    setNewTaskNameMode(knownTaskNames.length > 0 ? "pick" : "custom");
    setNewNoCharge(false);
  }

  const amendingRate = rates.find((r) => r.id === amendingId) ?? null;

  function startAmend(r: PlacementRate) {
    setAmendingId(r.id);
    setAmendWageType(r.currentWageType ?? "HOURLY");
    setAmendAmount(r.currentAmount ? String(r.currentAmount) : "");
    setAmendHolidayAmount(r.currentHolidayAmount ? String(r.currentHolidayAmount) : "");
    setAmendEffectiveFrom(todayJst());
    setAmendNoCharge(Boolean(r.noCharge));
    setAmendRounding(initialRounding(r));
    setAmendOvertime(overtimeDraft(r.overtime ?? null));
    setAmendCancel(existingTaskCancelRuleDraft(r, rates, clientCancelRule));
    setAmendAlsoSiblings(true);
    setAmendError(null);
  }

  function initialRounding(r: PlacementRate) {
    return r.rounding ? roundingValue("custom", r.rounding.minutes, r.rounding.mode) : "inherit";
  }

  // 「変更」の画面で、何を変えようとしているか
  function amendPlan(r: PlacementRate) {
    // 単価：請求なしに切り替えた時か、金額（土日祝だけでも）・種類・開始日を変えた時だけ新しい単価にする（開始日つきで履歴に残る）
    const amount = Number(amendAmount) || 0;
    const holiday = Number(amendHolidayAmount) || 0;
    const rateChanged = amendNoCharge
      ? !r.noCharge
      : amount > 0 &&
        (amount !== (r.currentAmount ?? 0) || holiday !== (r.currentHolidayAmount ?? 0) || amendWageType !== r.currentWageType || amendEffectiveFrom !== todayJst());
    // 平日の金額を消したまま・土日祝だけ入れたままでは保存しない
    const rateValid = amendNoCharge || amount > 0 || (!r.currentAmount && holiday === 0);
    const wageType = rateChanged ? (amendNoCharge ? null : amendWageType) : (r.currentWageType ?? null);
    const noCharge = rateChanged ? amendNoCharge : Boolean(r.noCharge);
    const showRounding = wageType === "HOURLY" && !noCharge;
    const showOvertime = (wageType === "HOURLY" || wageType === "DAILY") && !noCharge;
    const roundingChanged = showRounding && amendRounding !== initialRounding(r);
    const ot = overtimeFromDraft(amendOvertime, r.overtime ?? null);
    const overtimeChanged = showOvertime && ot.changed;
    const cancelRule = amendCancel ? cancelRuleFromDraft(amendCancel, rates, clientCancelRule) : null;
    const currentCancelKey = cancelRuleKey(effectiveCancelRule(r, clientCancelRule));
    const cancelChanged = cancelRule !== null && cancelRuleKey(cancelRule) !== currentCancelKey;
    // 今この業務内容と同じ規定のほかの業務内容（キャンセル規定を変える時、まとめて変えられる）
    const siblings =
      currentCancelKey === "none" ? [] : rates.filter((x) => x.id !== r.id && cancelRuleKey(effectiveCancelRule(x, clientCancelRule)) === currentCancelKey);
    const valid = rateValid && (!showOvertime || ot.valid) && cancelRule !== null;
    const changed = rateChanged || roundingChanged || overtimeChanged || cancelChanged;
    return { rateChanged, showRounding, showOvertime, roundingChanged, overtime: ot, overtimeChanged, cancelRule, cancelChanged, siblings, valid, changed };
  }

  function submitAmend(r: PlacementRate) {
    const plan = amendPlan(r);
    if (!plan.valid || !plan.changed) return;
    setAmendError(null);
    startTransition(async () => {
      try {
        if (plan.rateChanged) {
          await addPlacementRateVersionAction({
            companyRelationshipId: relationshipId,
            taskName: r.taskName,
            wageType: amendWageType,
            amount: amendNoCharge ? 0 : Number(amendAmount),
            holidayAmount: !amendNoCharge && Number(amendHolidayAmount) > 0 ? Number(amendHolidayAmount) : null,
            effectiveFrom: amendEffectiveFrom,
          });
        }
        if (plan.roundingChanged) await setPlacementRateRoundingAction(r.id, amendRounding);
        if (plan.overtimeChanged) await setPlacementRateOvertimeAction(r.id, plan.overtime.rule);
        if (plan.cancelChanged && plan.cancelRule) {
          const taskNames = [r.taskName, ...(amendAlsoSiblings ? plan.siblings.map((x) => x.taskName) : [])];
          await setTaskCancelRulesAction({ companyRelationshipId: relationshipId, taskNames, rule: plan.cancelRule });
        }
        setAmendingId(null);
        await onChanged();
      } catch {
        setAmendError("保存できませんでした。入力内容を確認してください。");
      }
    });
  }

  function submitDelete(r: PlacementRate) {
    setDeleteError(null);
    startTransition(async () => {
      try {
        await deletePlacementTaskNameAction(r.id);
        await onChanged();
      } catch {
        setDeleteError({ id: r.id, message: "この業務内容は請求計算の実績で使用されているため削除できません。" });
      }
    });
  }

  const newCancelRule = cancelRuleFromDraft(newCancelDraft, rates, clientCancelRule);

  function submitNewTask() {
    if (!newTaskName.trim() || (!newNoCharge && (!newAmount || Number(newAmount) <= 0)) || !newCancelRule) return;
    startTransition(async () => {
      await addPlacementRateVersionAction({
        companyRelationshipId: relationshipId,
        taskName: newTaskName.trim(),
        wageType: newWageType,
        amount: newNoCharge ? 0 : Number(newAmount),
        holidayAmount: !newNoCharge && Number(newHolidayAmount) > 0 ? Number(newHolidayAmount) : null,
        effectiveFrom: newEffectiveFrom,
      });
      await setTaskCancelRulesAction({ companyRelationshipId: relationshipId, taskNames: [newTaskName.trim()], rule: newCancelRule });
      setShowNewForm(false);
      setNewTaskName("");
      setNewAmount("");
      setNewHolidayAmount("");
      setNewEffectiveFrom(todayJst());
      await onChanged();
    });
  }

  return (
    <div className="flex flex-col gap-2">
      <TaskNameSplitNotice key={rates.map((r) => r.taskName).join("/")} relationshipId={relationshipId} onMerged={onChanged} />
      <StaffRateAlignNotice key={`align-${rates.map((r) => r.taskName).join("/")}`} relationshipId={relationshipId} onAligned={onChanged} />
      <div className="mb-1 mt-2 flex items-center justify-end gap-2">
        {rates.length > 0 ? (
          <button
            type="button"
            onClick={() => setShowMerge(true)}
            className="rounded-lg border border-primary/40 px-3 py-1.5 text-xs font-semibold text-primary"
          >
            業務内容をまとめる
          </button>
        ) : null}
        <button
          type="button"
          onClick={openNewForm}
          className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground"
        >
          ＋業務内容を追加
        </button>
      </div>
      {showMerge ? (
        <TaskNameMergeModal
          relationshipId={relationshipId}
          onClose={() => setShowMerge(false)}
          onMerged={async () => {
            setShowMerge(false);
            await onChanged();
          }}
        />
      ) : null}

      <ul className="flex flex-col gap-2">
        {rates.map((r) => (
          // 業務内容・今の単価と、丸め・残業・キャンセルを1項目1行で。変えるのは右上の「変更」から（履歴・削除もその中）
          <li key={r.id} className="rounded-lg border border-border p-3 text-sm" data-testid="client-rate-card">
            <div className="flex items-start justify-between gap-2">
              <span className="min-w-0">
                <span className="block font-medium">{r.taskName}</span>
                <span className={`mt-0.5 block text-base font-semibold ${r.unpriced ? "text-amber-700" : ""}`}>{r.currentLabel}</span>
              </span>
              <button
                type="button"
                onClick={() => startAmend(r)}
                className="shrink-0 rounded-md border border-primary/40 px-3 py-1 text-xs font-semibold text-primary hover:bg-primary/5"
              >
                変更
              </button>
            </div>
            <RateDetailRows
              rows={[
                ...(r.currentWageType === "HOURLY" && !r.noCharge
                  ? [{ label: "丸め", value: rateRoundingLabel(initialRounding(r), "依頼主の設定と同じ"), testId: "rate-rounding-row" }]
                  : []),
                ...((r.currentWageType === "HOURLY" || r.currentWageType === "DAILY") && !r.noCharge
                  ? [{ label: "残業", value: r.overtime ? overtimeLabel(r.overtime) : "なし", testId: "rate-overtime" }]
                  : []),
                {
                  label: "キャンセル",
                  value: (() => {
                    const rule = effectiveCancelRule(r, clientCancelRule);
                    return isNoCancelRule(rule) ? "なし" : rule!.label;
                  })(),
                  testId: "rate-cancel-rule",
                },
              ]}
            />
            {deleteError?.id === r.id ? <p className="mt-1 text-xs text-red-600">{deleteError.message}</p> : null}
          </li>
        ))}
        {rates.length === 0 ? <p className="py-6 text-center text-sm text-muted">業務内容が登録されていません。</p> : null}
      </ul>

      {amendingRate ? (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4"
          onClick={(e) => {
            e.stopPropagation();
            setAmendingId(null);
          }}
        >
          <div
            className="max-h-popup w-full overflow-y-auto max-w-sm rounded-2xl bg-white p-5 shadow-lg"
            onClick={(e) => e.stopPropagation()}
            data-testid="rate-settings-dialog"
          >
            {(() => {
              const r = amendingRate;
              const plan = amendPlan(r);
              return (
                <>
            <div className="mb-3 flex items-center justify-between">
              <h4 className="font-serif-jp text-base font-bold text-primary">{r.taskName}</h4>
              <button type="button" onClick={() => setAmendingId(null)} aria-label="閉じる" className="text-muted hover:text-primary">
                ✕
              </button>
            </div>
            <div className="flex flex-col gap-3">
            <RateSettingSection title="単価">
              <p className="mb-2 text-xs text-muted">
                今：<span className="font-semibold text-foreground">{r.currentLabel}</span>
              </p>
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex w-full items-center gap-1.5 text-xs font-semibold" data-testid="amend-no-charge">
                <input type="checkbox" checked={amendNoCharge} onChange={(e) => setAmendNoCharge(e.target.checked)} />
                請求なし（研修など。請求書に載せません）
              </label>
              {!amendNoCharge ? (
                <>
              <select
                value={amendWageType}
                onChange={(e) => setAmendWageType(e.target.value as "HOURLY" | "DAILY" | "MONTHLY")}
                className="rounded-lg border border-border px-2 py-2 text-sm"
              >
                {WAGE_TYPE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              <input
                type="number"
                min="1"
                value={amendAmount}
                onChange={(e) => setAmendAmount(e.target.value)}
                placeholder="金額"
                className="w-24 rounded-lg border border-border px-2 py-2 text-sm"
              />
              {/* 土日祝は別の金額にできる（空欄なら平日と同じ） */}
              <input
                type="number"
                min="1"
                value={amendHolidayAmount}
                onChange={(e) => setAmendHolidayAmount(e.target.value)}
                placeholder="土日祝（任意）"
                aria-label="土日祝の金額"
                className="w-28 rounded-lg border border-border px-2 py-2 text-sm"
              />
                </>
              ) : null}
              {!amendNoCharge || plan.rateChanged ? (
              <label className="flex flex-col gap-0.5 text-xs">
                <span className="text-muted">いつから</span>
                <input
                  type="date"
                  value={amendEffectiveFrom}
                  onChange={(e) => setAmendEffectiveFrom(e.target.value)}
                  className="rounded-lg border border-border px-2 py-2 text-sm text-foreground"
                />
              </label>
              ) : null}
            </div>
            </RateSettingSection>
            {plan.showRounding ? (
              <RateSettingSection title="時間の丸め">
                <RoundingSelect value={amendRounding} inheritLabel="依頼主の設定と同じ（設定タブ）" onChange={setAmendRounding} />
              </RateSettingSection>
            ) : null}
            {plan.showOvertime ? (
              <RateSettingSection title="残業">
                <OvertimeFields draft={amendOvertime} onChange={setAmendOvertime} />
              </RateSettingSection>
            ) : null}
            {amendCancel ? (
              <RateSettingSection title="キャンセル規定">
                <p className="mb-2 text-xs text-muted">依頼主がこの業務内容のオーダーを取り消した時の扱いです。キャンセル料は、請求書の「この月のキャンセル」に金額が入った状態で出ます。</p>
                <CancelRulePicker draft={amendCancel} onChange={setAmendCancel} sameOptions={sameCancelRuleOptions(rates, clientCancelRule, r.id)} />
                {plan.cancelChanged && plan.siblings.length > 0 ? (
                  <label className="mt-3 flex items-start gap-2 rounded-lg border border-accent/40 bg-accent/5 p-3 text-xs" data-testid="cancel-rule-also-siblings">
                    <input type="checkbox" checked={amendAlsoSiblings} onChange={(e) => setAmendAlsoSiblings(e.target.checked)} className="mt-0.5" />
                    <span>同じ規定の業務（{plan.siblings.map((x) => x.taskName).join("・")}）もまとめて変える</span>
                  </label>
                ) : null}
              </RateSettingSection>
            ) : null}
            </div>
            {amendError ? <p className="mt-2 text-xs text-red-600">{amendError}</p> : null}
            <button
              type="button"
              disabled={pending || !plan.valid || !plan.changed}
              onClick={() => submitAmend(r)}
              className="mt-4 w-full rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
            >
              保存
            </button>
                </>
              );
            })()}
            {amendingRate.versions.length > 0 ? (
              <>
                <p className="mt-4 text-xs font-semibold text-muted">履歴</p>
                <ul className="mt-1 flex flex-col text-xs text-muted" data-testid="rate-history">
                  {amendingRate.versions.map((v) => (
                    <li key={v.id} className="flex items-center justify-between border-t border-border/50 py-1">
                      <span>{v.effectiveFrom} 〜</span>
                      <span>{v.label}</span>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            <div className="mt-4 flex justify-end border-t border-border pt-3 text-xs">
              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  const r = amendingRate;
                  setAmendingId(null);
                  submitDelete(r);
                }}
                className="text-muted hover:text-red-600 disabled:opacity-60"
              >
                削除する
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {showNewForm ? (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4"
          onClick={(e) => {
            e.stopPropagation();
            setShowNewForm(false);
          }}
        >
          <div className="max-h-popup w-full overflow-y-auto max-w-sm rounded-2xl bg-white p-5 shadow-lg" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <h4 className="font-serif-jp text-base font-bold text-primary">業務内容を追加</h4>
              <button
                type="button"
                onClick={() => setShowNewForm(false)}
                aria-label="閉じる"
                className="text-muted hover:text-primary"
              >
                ✕
              </button>
            </div>
            <div className="flex flex-col gap-2">
              {newTaskNameMode === "pick" ? (
                <select
                  value={newTaskName}
                  onChange={(e) => {
                    if (e.target.value === NEW_TASK_NAME_SENTINEL) {
                      setNewTaskNameMode("custom");
                      setNewTaskName("");
                    } else {
                      setNewTaskName(e.target.value);
                    }
                  }}
                  className="rounded-lg border border-border px-3 py-2 text-sm"
                >
                  <option value="">業務内容を選択</option>
                  {knownTaskNames.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                  <option value={NEW_TASK_NAME_SENTINEL}>＋ 新しい業務内容を追加する</option>
                </select>
              ) : (
                <div className="flex flex-col gap-1">
                  <input
                    type="text"
                    value={newTaskName}
                    onChange={(e) => setNewTaskName(e.target.value)}
                    placeholder="業務内容（例：キャディ業務）"
                    className="rounded-lg border border-border px-3 py-2 text-sm"
                  />
                  {knownTaskNames.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        setNewTaskNameMode("pick");
                        setNewTaskName("");
                      }}
                      className="self-start text-xs text-muted hover:text-primary"
                    >
                      ← 既存の業務内容から選ぶ
                    </button>
                  ) : null}
                </div>
              )}
              <div className="flex flex-wrap items-end gap-2">
                <label className="flex w-full items-center gap-1.5 text-xs font-semibold" data-testid="new-no-charge">
                  <input type="checkbox" checked={newNoCharge} onChange={(e) => setNewNoCharge(e.target.checked)} />
                  請求なし（研修など。請求書に載せません）
                </label>
                {!newNoCharge ? (
                  <>
                <select
                  value={newWageType}
                  onChange={(e) => setNewWageType(e.target.value as "HOURLY" | "DAILY" | "MONTHLY")}
                  className="rounded-lg border border-border px-2 py-2 text-sm"
                >
                  {WAGE_TYPE_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min="1"
                  value={newAmount}
                  onChange={(e) => setNewAmount(e.target.value)}
                  placeholder="金額"
                  className="w-24 rounded-lg border border-border px-2 py-2 text-sm"
                />
                {/* 土日祝は別の金額にできる（空欄なら平日と同じ） */}
                <input
                  type="number"
                  min="1"
                  value={newHolidayAmount}
                  onChange={(e) => setNewHolidayAmount(e.target.value)}
                  placeholder="土日祝（任意）"
                  aria-label="土日祝の金額"
                  className="w-28 rounded-lg border border-border px-2 py-2 text-sm"
                />
                  </>
                ) : null}
                <label className="flex flex-col gap-0.5 text-xs">
                  <span className="text-muted">開始日</span>
                  <input
                    type="date"
                    value={newEffectiveFrom}
                    onChange={(e) => setNewEffectiveFrom(e.target.value)}
                    className="rounded-lg border border-border px-2 py-2 text-sm text-foreground"
                  />
                </label>
              </div>
              <div className="flex flex-col gap-1 border-t border-border/60 pt-2">
                <span className="text-xs font-semibold">キャンセル規定</span>
                <CancelRulePicker draft={newCancelDraft} onChange={setNewCancelDraft} sameOptions={sameCancelRuleOptions(rates, clientCancelRule)} />
              </div>
              <button
                type="button"
                disabled={pending || !newTaskName.trim() || (!newNoCharge && (!newAmount || Number(newAmount) <= 0)) || !newCancelRule}
                onClick={submitNewTask}
                className="self-start rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
              >
                追加
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

const CANCEL_POLICY_OPTIONS: { value: CancelPolicy; label: string }[] = [
  { value: "FREE", label: "いつでもキャンセルできる" },
  { value: "FEE_AFTER_DEADLINE", label: "締切を過ぎたらキャンセル料がかかる" },
  { value: "DENY_AFTER_DEADLINE", label: "締切を過ぎたらキャンセルできない" },
  { value: "NOT_ALLOWED", label: "キャンセルできない" },
];

// ---- キャンセル規定（業務内容ごと） ----
// 業務内容の追加と、単価のカードの「変更」の中で決める。
// 「◯◯と同じ」（同じ依頼主のほかの業務内容の規定を写す）／自由入力／規定なし から選ぶ

type CancelRuleValue = Omit<CancelRule, "label">;

type CancelRuleDraft = {
  // "none"｜"custom"｜"same:<業務内容のid>"
  mode: string;
  policy: CancelPolicy;
  daysBefore: string;
  time: string;
  fee: string;
  staffHandling: "HOLD" | "RELEASE";
};

const NO_CANCEL_RULE: CancelRuleValue = {
  cancelPolicy: "FREE",
  cancelDeadlineDaysBefore: null,
  cancelDeadlineTime: null,
  cancelFeeAmount: null,
  cancelStaffHandling: "HOLD",
};

// その業務内容に効いている規定（業務内容ごとの規定が無ければ、以前の依頼主共通の規定）
function effectiveCancelRule(rate: PlacementRate, clientRule: CancelRule | null): CancelRule | null {
  return rate.cancelRule ?? clientRule;
}

function isNoCancelRule(rule: CancelRuleValue | null) {
  return !rule || (rule.cancelPolicy === "FREE" && rule.cancelStaffHandling === "HOLD");
}

// 規定の中身が同じかを見るための目印
function cancelRuleKey(rule: CancelRuleValue | null) {
  if (isNoCancelRule(rule)) return "none";
  const r = rule!;
  return [r.cancelPolicy, r.cancelDeadlineDaysBefore ?? "", r.cancelDeadlineTime ?? "", r.cancelFeeAmount ?? "", r.cancelStaffHandling].join("|");
}

function toCancelRuleValue(rule: CancelRule): CancelRuleValue {
  return {
    cancelPolicy: rule.cancelPolicy,
    cancelDeadlineDaysBefore: rule.cancelDeadlineDaysBefore,
    cancelDeadlineTime: rule.cancelDeadlineTime,
    cancelFeeAmount: rule.cancelFeeAmount,
    cancelStaffHandling: rule.cancelStaffHandling,
  };
}

// 「◯◯と同じ」の候補（規定のある業務内容。同じ規定は1つにまとめる）
function sameCancelRuleOptions(rates: PlacementRate[], clientRule: CancelRule | null, exceptId?: string) {
  const seen = new Set<string>();
  const options: { rateId: string; label: string; key: string }[] = [];
  for (const r of rates) {
    if (r.id === exceptId) continue;
    const rule = effectiveCancelRule(r, clientRule);
    const key = cancelRuleKey(rule);
    if (key === "none" || seen.has(key)) continue;
    seen.add(key);
    options.push({ rateId: r.id, key, label: `${r.taskName}と同じ（${rule!.label}）` });
  }
  return options;
}

function cancelRuleDraft(mode: string, rule: CancelRuleValue | null): CancelRuleDraft {
  return {
    mode,
    policy: rule && rule.cancelPolicy !== "FREE" ? rule.cancelPolicy : "FEE_AFTER_DEADLINE",
    daysBefore: String(rule?.cancelDeadlineDaysBefore ?? 1),
    time: rule?.cancelDeadlineTime ?? "18:00",
    fee: rule?.cancelFeeAmount ? String(rule.cancelFeeAmount) : "",
    staffHandling: rule?.cancelStaffHandling ?? "HOLD",
  };
}

// 新しく追加する業務内容：この依頼主でいちばん多く使っている規定を「◯◯と同じ」で選んでおく（無ければ規定なし）
function newTaskCancelRuleDraft(rates: PlacementRate[], clientRule: CancelRule | null): CancelRuleDraft {
  const counts = new Map<string, { count: number; rateId: string }>();
  for (const r of rates) {
    const key = cancelRuleKey(effectiveCancelRule(r, clientRule));
    if (key === "none") continue;
    const c = counts.get(key);
    counts.set(key, { count: (c?.count ?? 0) + 1, rateId: c?.rateId ?? r.id });
  }
  const top = Array.from(counts.values()).sort((a, b) => b.count - a.count)[0];
  if (top) return cancelRuleDraft(`same:${top.rateId}`, null);
  if (clientRule && !isNoCancelRule(clientRule)) return cancelRuleDraft("custom", clientRule);
  return cancelRuleDraft("none", null);
}

// 今の業務内容の規定を開く：ほかの業務内容と同じなら「◯◯と同じ」、違えば自由入力に今の内容を入れておく
function existingTaskCancelRuleDraft(rate: PlacementRate, rates: PlacementRate[], clientRule: CancelRule | null): CancelRuleDraft {
  const current = effectiveCancelRule(rate, clientRule);
  const key = cancelRuleKey(current);
  if (key === "none") return cancelRuleDraft("none", current);
  const same = sameCancelRuleOptions(rates, clientRule, rate.id).find((o) => o.key === key);
  return cancelRuleDraft(same ? `same:${same.rateId}` : "custom", current);
}

// 選んだ内容を保存する規定にする（入力が足りなければnull）
function cancelRuleFromDraft(draft: CancelRuleDraft, rates: PlacementRate[], clientRule: CancelRule | null): CancelRuleValue | null {
  if (draft.mode === "none") return NO_CANCEL_RULE;
  if (draft.mode.startsWith("same:")) {
    const rate = rates.find((r) => r.id === draft.mode.slice(5));
    const rule = rate ? effectiveCancelRule(rate, clientRule) : null;
    return rule ? toCancelRuleValue(rule) : null;
  }
  const needsDeadline = draft.policy === "FEE_AFTER_DEADLINE" || draft.policy === "DENY_AFTER_DEADLINE";
  if (needsDeadline && (draft.daysBefore === "" || Number(draft.daysBefore) < 0 || !draft.time)) return null;
  if (draft.policy === "FEE_AFTER_DEADLINE" && !(Number(draft.fee) > 0)) return null;
  return {
    cancelPolicy: draft.policy,
    cancelDeadlineDaysBefore: needsDeadline ? Number(draft.daysBefore) : null,
    cancelDeadlineTime: needsDeadline ? draft.time : null,
    cancelFeeAmount: draft.policy === "FEE_AFTER_DEADLINE" ? Number(draft.fee) : null,
    cancelStaffHandling: draft.policy === "NOT_ALLOWED" ? "HOLD" : draft.staffHandling,
  };
}

function CancelRulePicker({
  draft,
  onChange,
  sameOptions,
}: {
  draft: CancelRuleDraft;
  onChange: (draft: CancelRuleDraft) => void;
  sameOptions: { rateId: string; label: string }[];
}) {
  const set = (patch: Partial<CancelRuleDraft>) => onChange({ ...draft, ...patch });
  const needsDeadline = draft.policy === "FEE_AFTER_DEADLINE" || draft.policy === "DENY_AFTER_DEADLINE";
  return (
    <div className="flex flex-col gap-2 text-sm" data-testid="cancel-rule-picker">
      <select
        aria-label="キャンセル規定"
        value={draft.mode}
        onChange={(e) => set({ mode: e.target.value })}
        className="rounded-lg border border-border px-3 py-2 text-sm"
      >
        {sameOptions.map((o) => (
          <option key={o.rateId} value={`same:${o.rateId}`}>
            {o.label}
          </option>
        ))}
        <option value="custom">自由入力</option>
        <option value="none">規定なし（いつでもキャンセルできる）</option>
      </select>
      {draft.mode === "custom" ? (
        <div className="flex flex-col gap-2 rounded-lg border border-border bg-background/40 p-3">
          <select
            aria-label="キャンセルの扱い"
            value={draft.policy}
            onChange={(e) => set({ policy: e.target.value as CancelPolicy })}
            className="rounded-lg border border-border bg-white px-3 py-2"
          >
            {CANCEL_POLICY_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          {needsDeadline ? (
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex flex-col gap-0.5 text-xs">
                <span className="text-muted">締切（勤務日の◯日前）</span>
                <input
                  type="number"
                  min="0"
                  value={draft.daysBefore}
                  onChange={(e) => set({ daysBefore: e.target.value })}
                  className="w-20 rounded-lg border border-border bg-white px-2 py-2 text-sm"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-xs">
                <span className="text-muted">時刻</span>
                <input
                  type="time"
                  value={draft.time}
                  onChange={(e) => set({ time: e.target.value })}
                  className="rounded-lg border border-border bg-white px-2 py-2 text-sm"
                />
              </label>
              <span className="pb-2 text-xs text-muted">まで（0日前＝勤務日当日）</span>
            </div>
          ) : null}
          {draft.policy === "FEE_AFTER_DEADLINE" ? (
            <label className="flex flex-col gap-0.5 text-xs">
              <span className="text-muted">キャンセル料（1人あたり・円）</span>
              <input
                type="number"
                min="1"
                value={draft.fee}
                onChange={(e) => set({ fee: e.target.value })}
                aria-label="キャンセル料（1人あたり・円）"
                className="w-32 rounded-lg border border-border bg-white px-2 py-2 text-sm"
              />
            </label>
          ) : null}
          {draft.policy !== "NOT_ALLOWED" ? (
            <label className="flex flex-col gap-0.5 text-xs">
              <span className="text-muted">取り消された時のスタッフの扱い</span>
              <select
                value={draft.staffHandling}
                onChange={(e) => set({ staffHandling: e.target.value as "HOLD" | "RELEASE" })}
                className="rounded-lg border border-border bg-white px-3 py-2 text-sm"
              >
                <option value="HOLD">調整中にする（自社で振り替えるか休みにするかを決める）</option>
                <option value="RELEASE">そのまま休みにする（スタッフに通知する）</option>
              </select>
            </label>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

// 依頼主詳細の「未承認数」から開く：その月の承認待ちの業務報告を✅で選んでまとめて承認する
// （「締め日にまとめて承認」の依頼主でも、締め日を待たずに承認できる）
function BulkApproveModal({
  reports,
  onClose,
  onDone,
}: {
  reports: ClientMonthDetail["pendingReports"];
  onClose: () => void;
  onDone: () => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(reports.map((r) => r.workReportId)));
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const allChecked = selected.size === reports.length;
  // 全文を開いているコメント
  const [openComment, setOpenComment] = useState<string | null>(null);

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-label="まとめて承認"
        className="flex max-h-popup w-full max-w-md flex-col rounded-2xl bg-white p-5 shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-1 flex items-center justify-between">
          <h3 className="font-serif-jp text-lg font-bold text-primary">まとめて承認</h3>
          <button type="button" onClick={onClose} aria-label="閉じる" className="text-muted hover:text-primary">
            ✕
          </button>
        </div>
        <p className="mb-3 text-xs text-muted">承認待ちの業務報告です。外したいものは✅を外してください。</p>
        <label className="mb-2 flex items-center gap-2 text-xs text-muted">
          <input
            type="checkbox"
            checked={allChecked}
            onChange={() => setSelected(allChecked ? new Set() : new Set(reports.map((r) => r.workReportId)))}
          />
          すべて選ぶ
        </label>
        <ul className="flex-1 divide-y divide-border overflow-y-auto rounded-xl border border-border" data-testid="bulk-approve-list">
          {reports.map((r) => (
            // 行のどこを押しても✅を付け外しできる（小さい四角を狙って押さなくていいように）
            <li
              key={r.workReportId}
              role="checkbox"
              aria-checked={selected.has(r.workReportId)}
              aria-label={`${r.date} ${r.staffName}`}
              tabIndex={0}
              onClick={() => toggle(r.workReportId)}
              onKeyDown={(e) => {
                if (e.key === " " || e.key === "Enter") {
                  e.preventDefault();
                  toggle(r.workReportId);
                }
              }}
              className={`flex cursor-pointer select-none items-start gap-3 px-3 py-2.5 text-sm ${
                selected.has(r.workReportId) ? "bg-primary/5" : "opacity-60"
              }`}
              data-testid="bulk-approve-row"
            >
              <input
                type="checkbox"
                checked={selected.has(r.workReportId)}
                readOnly
                tabIndex={-1}
                aria-hidden="true"
                className="pointer-events-none mt-1 h-5 w-5 shrink-0"
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate">
                    <span className="mr-2 text-xs text-muted">{r.date.slice(5).replace("-", "/")}</span>
                    {r.staffName}
                  </span>
                  {/* 出勤〜退勤の時刻。実働はその下に（時刻だけだと実働なのか時刻なのか分からないため） */}
                  <span className="shrink-0 text-xs">
                    {r.outcome === "WORKED"
                      ? `${r.clockIn ?? "--:--"}〜${r.clockOut ?? "--:--"}`
                      : r.outcome === "ABSENT"
                        ? "欠勤"
                        : "勤務先キャンセル"}
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-2 text-xs text-muted">
                  <span className="truncate">{r.taskName ?? ""}</span>
                  {r.outcome === "WORKED" ? (
                    <span className="shrink-0">
                      実働 {Math.floor(r.computedMinutes / 60)}時間{String(r.computedMinutes % 60).padStart(2, "0")}分
                    </span>
                  ) : null}
                </div>
                {/* スタッフのコメント（備考）。長い時は1行で切り、押すと全文 */}
                {r.comment ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      // コメントを開くだけで、✅は付け外ししない
                      e.stopPropagation();
                      setOpenComment(openComment === r.workReportId ? null : r.workReportId);
                    }}
                    className={`mt-1 block w-full text-left text-xs text-amber-800 ${openComment === r.workReportId ? "whitespace-pre-wrap break-words" : "truncate"}`}
                    data-testid="bulk-approve-comment"
                  >
                    💬 {r.comment}
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
        {error ? <p className="mt-2 text-xs text-red-600">{error}</p> : null}
        <button
          type="button"
          disabled={pending || selected.size === 0}
          onClick={() =>
            startTransition(async () => {
              setError(null);
              const result = await approveWorkReportsAction(Array.from(selected));
              if (result.approved < selected.size) {
                setError(`${selected.size - result.approved}件は承認できませんでした（既に処理済みなど）。閉じて画面を確認してください。`);
                return;
              }
              onDone();
            })
          }
          className="mt-3 w-full rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-60"
        >
          まとめて承認（{selected.size}件）
        </button>
      </div>
    </div>
  );
}
