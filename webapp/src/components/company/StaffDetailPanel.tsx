"use client";

import { EMPTY_NAME, NameFields, isNameComplete } from "@/components/NameFields";
import { RoundingSelect, rateRoundingLabel, roundingValue } from "@/components/company/RateRoundingPicker";
import { setFollowsBaseWageAction } from "@/app/company/payroll/actions";
import { OvertimeFields, overtimeDraft, overtimeFromDraft, type OvertimeDraft } from "@/components/company/RateOvertimeEditor";
import { RateDetailRows, RateSettingSection } from "@/components/company/RateDetailRows";
import { overtimeLabel, type OvertimeRule } from "@/lib/overtime";

import { BulkCompanyEntryModal, PastWorkModal } from "@/components/company/CompanyReportEntry";
import { StatNumber } from "@/components/company/StatNumber";
import { NoteAttachmentList, NoteAttachmentPicker } from "@/components/NoteAttachments";
import { GroupedNoteList, NoteTitleInput, noteTitles } from "@/components/company/GroupedNoteList";
import type { NoteAttachmentInput, NoteAttachmentView } from "@/lib/noteAttachments";
import { useEffect, useRef, useState, useTransition } from "react";
import { InfoPopupButton } from "@/components/InfoPopupButton";
import { WorkReportDetailModal } from "@/components/company/WorkReportDetailModal";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  getStaffMonthDetailAction,
  addStaffNoteAction,
  setStaffNoteTitleAction,
  deleteStaffNoteAction,
  createCompanyAnnouncementAction,
  updateCompanyAnnouncementAction,
  deleteCompanyAnnouncementAction,
  inviteProxyUpgradeAction,
  updateStaffIdDocumentAction,
  updateStaffBankInfoAction,
  updateStaffProfileAction,
  setStaffTeamsAction,
  deleteStaffAction,
  setStaffHireDateAction,
  setStaffAllowedRequestDesireAction,
  grantStaffPaidLeaveAction,
  adjustStaffPaidLeaveBalanceAction,
  updateStaffAddressPhoneAction,
} from "@/app/company/actions";
import {
  addStaffTaskRateVersionAction,
  setStaffTaskRateRoundingAction,
  setStaffTaskRateOvertimeAction,
  deleteStaffTaskRateAction,
  alignStaffRateNameAction,
  deleteStaffTaskRateVersionAction,
  moveStaffTaskRateVersionAction,
  moveStaffTaskRateStartAction,
  listApprovedWorkDatesAction,
  endStaffTaskRateAction,
  updateStaffContractWageAction,
  endStaffContractAction,
  listPlacementTaskNamesByWorkplaceAction,
} from "@/app/company/contracts/actions";
import { isWholeDays } from "@/lib/paidLeaveDays";
import { todayJstParts, todayJst } from "@/lib/date";
import { lastUsableDay, twoYearsAfter } from "@/lib/paidLeaveLots";
import { ALLOWED_REQUEST_DESIRE_OPTIONS, normalizeAllowedRequestDesire } from "@/lib/requestDesire";
import { CopyUrlField } from "@/components/CopyUrlField";
import { FutureShiftsNote } from "@/components/company/FutureShiftsNote";
import { ImageDropzone } from "@/components/ImageDropzone";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  TemplateModal,
  ChooseBaseTemplateModal,
  AssignOrCustomizeModal,
  GenerateOrUploadChoiceModal,
  UploadContractModal,
  UploadOnlyContractDetail,
  type Template,
  type UploadOnlyTemplate,
  type ConsentRecord,
} from "@/components/company/ContractsView";

const WAGE_TYPE_LABEL: Record<string, string> = { HOURLY: "時給", DAILY: "日給", MONTHLY: "月給" };

type StaffTaskRate = {
  id: string;
  taskName: string;
  companyRelationshipId: string | null;
  workplaceLabel: string;
  currentLabel: string;
  ended?: boolean;
  // 単価が一度も入っていない行（シフトから自動で作られた名前だけの行）
  unpriced?: boolean;
  // 取引先の業務内容に無い名前の時の、そろえる先
  alignTo?: string | null;
  // 今の単価の種類（「変更」を開いた時に最初から選んでおく）
  currentWageType?: "HOURLY" | "DAILY" | "MONTHLY" | null;
  // 今の単価の金額（「変更」を開いた時に最初から入れておく）
  currentAmount?: number | null;
  currentHolidayAmount?: number | null;
  // 時給の時間の丸め（COMPANY＝会社の基本設定と同じ／CLIENT＝依頼主の同じ業務内容と同じ／CUSTOM）
  rounding?: { source: string; minutes: number | null; mode: string | null };
  // 残業（null＝残業なし）
  overtime?: OvertimeRule | null;
  // 単価の開始日より前の勤務（その分は基本給で計算されている）
  workedBeforeStart?: { count: number; earliest: string | null };
  // 取引先の業務内容（名前がずれている時に、そろえる先を選ぶ）
  clientTaskNames?: string[];
  versions: { id: string; label: string; effectiveFrom: string }[];
};

type ClientOption = { id: string; name: string };

// 業務内容を追加の画面で、勤務先をまだ選んでいない状態
const UNSELECTED_WORKPLACE = "__unselected__";
// スタッフの単価を勤務先（依頼主）ごとにまとめる。依頼主は名前順、「社内」は一番下
function groupRatesByWorkplace<T extends { companyRelationshipId: string | null; workplaceLabel: string; taskName: string }>(rates: T[]) {
  const groups = new Map<string, { key: string; label: string; rates: T[] }>();
  for (const r of rates) {
    const key = r.companyRelationshipId ?? "";
    const g = groups.get(key) ?? { key: key || "any", label: r.workplaceLabel, rates: [] };
    g.rates.push(r);
    groups.set(key, g);
  }
  return [...groups.entries()]
    .sort(([a, ga], [b, gb]) => (a === "" ? 1 : b === "" ? -1 : ga.label.localeCompare(gb.label, "ja")))
    .map(([, g]) => g);
}

// 業務内容の選択肢の「＋ 新しい業務内容」
const NEW_TASK_SENTINEL = "__new_task__";

type StaffNote = {
  id: string;
  title: string | null;
  content: string;
  authorName: string;
  createdAt: string;
  sortAt: string;
  attachments: NoteAttachmentView[];
};

type SentNotice = {
  id: string;
  title: string;
  body: string;
  sentOn: string;
  sentAt: string;
  read: boolean;
  attachments: NoteAttachmentView[];
  announcementId: string | null;
  attachmentInputs: NoteAttachmentInput[];
  recipientCount: number;
  edited: boolean;
};

type StaffMonthDetail = {
  membershipId: string;
  name: string;
  isProxy: boolean;
  canEditName: boolean;
  allowedRequestDesire: string;
  viaAgencyRelationshipId: string | null;
  viaAgencyRelationshipName: string | null;
  currentAddress: string | null;
  currentPhoneNumber: string | null;
  historyCutoff: { year: number; month: number } | null;
  staffNotes: StaffNote[];
  sentNotices: SentNotice[];
  canSendNotice: boolean;
  teams: { teamId: string; teamName: string; role: "TEAM_MANAGER" | "TEAM_LEADER" | "TEAM_MEMBER" }[];
  monthlyHours: number;
  daysWorked: number;
  salarySlipNet: number | null;
  workedClientIds: string[];
  paidLeave: {
    hireDate: string | null;
    hireDateProvisional?: boolean;
    balance: number;
    nextGrantDate: string | null;
    grantSoon?: boolean;
    suggestion?: PaidLeaveSuggestionView | null;
    // もうすぐ期限が切れる分
    expiring: { days: number; lastDay: string } | null;
    events: {
      id: string;
      type: "GRANT" | "USE" | "ADJUST" | "SKIP" | "EXPIRE";
      days: number;
      balanceAfter: number;
      note: string | null;
      createdByName: string;
      createdAt: string;
      // 付与・増やした分を最後に使える日
      lastDay: string | null;
    }[];
  };
  idDocumentFrontUrl: string | null;
  idDocumentBackUrl: string | null;
  idDocumentHistory: { id: string; side: string; url: string; createdAt: string }[];
  bankInfo: {
    bankName: string;
    branchName: string;
    accountType: string;
    accountNumber: string;
    accountHolderName: string;
  };
  contracts: {
    id: string;
    title: string;
    status: string;
    wageType: "HOURLY" | "DAILY" | "MONTHLY";
    wageAmount: number;
    wageLabel: string;
    employmentTypeLabel: string;
    // 業務委託の契約（有給休暇の対象外）
    isContractor?: boolean;
    jobDescription: string;
    workplaceName: string;
    contractStartDate: string;
    contractEndDate: string | null;
    noticeGivenAt: string | null;
    wageVersions: { id: string; label: string; effectiveFrom: string }[];
    templateDetail: Template;
    uploadedDocumentUrl: string | null;
    isUploadOnly: boolean;
    consentedAt: string | null;
    partyName: string | null;
    partyAddress: string | null;
    partyPhoneNumber: string | null;
    consentRecord: ConsentRecord | null;
  }[];
  taskRates: StaffTaskRate[];
  days: {
    shiftId: string;
    date: string;
    startTime: string | null;
    endTime: string | null;
    isAllDay: boolean;
    isUndecided: boolean;
    approvalStatus: string | null;
    outcome: string | null;
    actualStartTime: string | null;
    actualEndTime: string | null;
    comment: string | null;
    taskName: string | null;
    workplaceLabel: string;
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
const CONTRACT_STATUS_LABEL: Record<string, string> = {
  ACTIVE: "確認済み",
  PENDING_CONSENT: "確認待ち",
  ENDED: "終了",
};

function actualTimeLabel(d: StaffMonthDetail["days"][number]) {
  if (d.outcome === "ABSENT") return "欠勤";
  if (d.outcome === "CANCELLED_BY_EMPLOYER") return "勤務先キャンセル";
  if (!d.actualStartTime && !d.actualEndTime) return "—";
  return `${d.actualStartTime ?? "--:--"}〜${d.actualEndTime ?? "--:--"}`;
}

// 有給休暇の法定の目安（サーバーで入社日・勤務の記録から計算）
type PaidLeaveSuggestionView = {
  grantDate: string;
  computedFromHire: boolean;
  days: number;
  service: string;
  basis: "NORMAL" | "PROPORTIONAL" | "TOO_FEW";
  workDays: number;
  annualDays: number;
  weeklyHours: number;
  periodLabel: string;
  partialRecord: boolean;
  nextAfter: string;
};

// 有給休暇の「＋付与する」を開いたときの次回付与予定日の初期値提案
// （前回の予定日の1年後）。空欄なら提案しない — 手動で決めてもらう。
function addOneYear(dateStr: string | null): string {
  if (!dateStr) return "";
  const d = new Date(`${dateStr}T00:00:00.000Z`);
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d.toISOString().slice(0, 10);
}

// 業務内容単価タブの「勤務先」選択肢を、このスタッフが実際にシフト実績の
// ある依頼主が上に来るよう並び替える（絞り込みはしない — まだ一度も
// 働いていない依頼主向けに先回りで単価を登録しておきたい場面もあるため）。
function sortClientsByWorkedFirst(clients: ClientOption[], workedClientIds: string[]): ClientOption[] {
  const worked = new Set(workedClientIds);
  return [...clients].sort((a, b) => Number(worked.has(b.id)) - Number(worked.has(a.id)));
}

export function StaffDetailPanel({
  userId,
  companyName,
  clients,
  contractTemplates,
  uploadOnlyTemplates,
  canCreateTemplate,
  allTeams,
  initialTab,
  onClose,
}: {
  userId: string;
  companyName: string;
  clients: ClientOption[];
  contractTemplates: Template[];
  uploadOnlyTemplates: UploadOnlyTemplate[];
  canCreateTemplate: boolean;
  // 業務内容の候補は、単価を追加する画面で勤務先ごとに読み込むようにしたので使わない（呼び出し側との互換のため残す）
  knownTaskNames?: string[];
  allTeams: { id: string; name: string }[];
  initialTab?: "contracts";
  onClose: () => void;
}) {
  const router = useRouter();
  const initToday = todayJstParts();
  const [year, setYear] = useState(initToday.year);
  const [month, setMonth] = useState(initToday.month);
  const [tab, setTab] = useState<"history" | "contracts" | "rates" | "note">(initialTab ?? "history");
  const [data, setData] = useState<StaffMonthDetail | null>(null);
  const [reportDetailShiftId, setReportDetailShiftId] = useState<string | null>(null);
  // 会社が代わりに入力：未提出の勤務をまとめて／シフトが無い過去の勤務を追加
  const [bulkEntryOpen, setBulkEntryOpen] = useState(false);
  const [pastWorkOpen, setPastWorkOpen] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [showNoteForm, setShowNoteForm] = useState(false);
  const [showNoticeForm, setShowNoticeForm] = useState(false);
  // お知らせを送る直前にあったお知らせ。送った直後の（ここに無い）お知らせだけ開いて出す
  const [noticeIdsBeforeSend, setNoticeIdsBeforeSend] = useState<Set<string> | null>(null);
  const [editingNotice, setEditingNotice] = useState<SentNotice | null>(null);
  const [deleteNoticeTarget, setDeleteNoticeTarget] = useState<SentNotice | null>(null);
  const [newNoteContent, setNewNoteContent] = useState("");
  const [newNoteTitle, setNewNoteTitle] = useState("");
  const [newNoteAttachments, setNewNoteAttachments] = useState<NoteAttachmentInput[]>([]);
  const [noteUploading, setNoteUploading] = useState(false);
  const [hireDateInput, setHireDateInput] = useState("");
  const [editingHireDate, setEditingHireDate] = useState(false);
  const [showGrantForm, setShowGrantForm] = useState(false);
  const [grantDaysInput, setGrantDaysInput] = useState("");
  const [grantNextDateInput, setGrantNextDateInput] = useState("");
  const [showAdjustForm, setShowAdjustForm] = useState(false);
  const [adjustDeltaInput, setAdjustDeltaInput] = useState("");
  // 訂正の向き。iPhoneの数字キーボードにはマイナスが無いので、
  // 符号は入力させずに「減らす／増やす」で選ぶ（初期値は減らす）。
  const [adjustDirection, setAdjustDirection] = useState<"minus" | "plus">("minus");
  const [adjustNoteInput, setAdjustNoteInput] = useState("");
  // 増やす分を最後に使える日（最初は今日から2年）
  const [adjustLastDay, setAdjustLastDay] = useState("");
  const [deleteNoteConfirmTarget, setDeleteNoteConfirmTarget] = useState<StaffNote | null>(null);
  const [editingAddressPhone, setEditingAddressPhone] = useState(false);
  const [addressDraft, setAddressDraft] = useState("");
  const [phoneDraft, setPhoneDraft] = useState("");
  const [pending, startTransition] = useTransition();
  const [upgradeUrl, setUpgradeUrl] = useState<string | null>(null);
  const [upgradeError, setUpgradeError] = useState<string | null>(null);
  const [editingContractId, setEditingContractId] = useState<string | null>(null);
  const [editWageAmount, setEditWageAmount] = useState("");
  const [editWageEffectiveFrom, setEditWageEffectiveFrom] = useState(todayJst());
  const [editWageError, setEditWageError] = useState<string | null>(null);
  const [detailContractId, setDetailContractId] = useState<string | null>(null);
  const [editingIdDocument, setEditingIdDocument] = useState(false);
  const [showGenerateChoose, setShowGenerateChoose] = useState(false);
  const [generateMode, setGenerateMode] = useState<"generate" | "upload" | null>(null);
  const [generateBaseTemplate, setGenerateBaseTemplate] = useState<Template | null>(null);
  const [generateCustomize, setGenerateCustomize] = useState(false);
  const [showUploadGuidance, setShowUploadGuidance] = useState(false);
  const [showContractHistory, setShowContractHistory] = useState(false);
  const [showPaidLeaveHistory, setShowPaidLeaveHistory] = useState(false);
  // 有給休暇の欄を開いているか（スタッフごと。選んでいなければ、付与日が近い時だけ開く）
  const [paidLeaveOpenBy, setPaidLeaveOpenBy] = useState<Record<string, boolean>>({});
  const [showIdDocumentHistory, setShowIdDocumentHistory] = useState(false);
  const [editingTeams, setEditingTeams] = useState(false);
  const [teamSelection, setTeamSelection] = useState<Set<string>>(new Set());
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [editingProfile, setEditingProfile] = useState(false);
  const [profileNameDraft, setProfileNameDraft] = useState(EMPTY_NAME);
  const [profileError, setProfileError] = useState<string | null>(null);

  function startEditProfile() {
    setProfileNameDraft(EMPTY_NAME);
    setProfileError(null);
    setEditingProfile(true);
  }

  function submitProfile(membershipId: string) {
    if (!isNameComplete(profileNameDraft)) return;
    startTransition(async () => {
      try {
        await updateStaffProfileAction(membershipId, profileNameDraft);
        setEditingProfile(false);
        await refresh();
      } catch {
        setProfileError("変更できませんでした。");
      }
    });
  }

  function startEditAddressPhone() {
    setAddressDraft(data?.currentAddress ?? "");
    setPhoneDraft(data?.currentPhoneNumber ?? "");
    setEditingAddressPhone(true);
  }

  function submitAddressPhone(membershipId: string) {
    startTransition(async () => {
      await updateStaffAddressPhoneAction(membershipId, { address: addressDraft, phoneNumber: phoneDraft });
      setEditingAddressPhone(false);
      await refresh();
    });
  }

  function endGenerateFlow() {
    setShowGenerateChoose(false);
    setGenerateMode(null);
    setGenerateBaseTemplate(null);
    setGenerateCustomize(false);
    refresh();
  }

  const [cancelFuture, setCancelFuture] = useState(false);
  const [endingContract, setEndingContract] = useState<{ id: string; title: string } | null>(null);
  const [endNoticeDate, setEndNoticeDate] = useState(todayJst());

  function submitEndContract() {
    if (!endingContract) return;
    const staffContractId = endingContract.id;
    startTransition(async () => {
      await endStaffContractAction(staffContractId, endNoticeDate || null, cancelFuture);
      setEndingContract(null);
      await refresh();
    });
  }
  const [editingBankInfo, setEditingBankInfo] = useState(false);
  const [bankName, setBankName] = useState("");
  const [branchName, setBranchName] = useState("");
  const [accountType, setAccountType] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [accountHolderName, setAccountHolderName] = useState("");

  function startEditBankInfo(info: StaffMonthDetail["bankInfo"]) {
    setBankName(info.bankName);
    setBranchName(info.branchName);
    setAccountType(info.accountType);
    setAccountNumber(info.accountNumber);
    setAccountHolderName(info.accountHolderName);
    setEditingBankInfo(true);
  }

  function submitBankInfo(membershipId: string) {
    startTransition(async () => {
      await updateStaffBankInfoAction(membershipId, {
        bankName,
        branchName,
        accountType,
        accountNumber,
        accountHolderName,
      });
      setEditingBankInfo(false);
      await refresh();
    });
  }

  function uploadIdDocument(membershipId: string, side: "front" | "back", url: string) {
    startTransition(async () => {
      await updateStaffIdDocumentAction(membershipId, side, url);
      await refresh();
    });
  }

  function startEditWage(c: StaffMonthDetail["contracts"][number]) {
    setEditingContractId(c.id);
    setEditWageAmount(String(c.wageAmount));
    setEditWageEffectiveFrom(todayJst());
    setEditWageError(null);
  }

  function submitEditWage(c: StaffMonthDetail["contracts"][number]) {
    if (!editWageAmount || Number(editWageAmount) <= 0) return;
    setEditWageError(null);
    startTransition(async () => {
      const result = await updateStaffContractWageAction(c.id, Number(editWageAmount), editWageEffectiveFrom);
      if (result?.error) {
        setEditWageError(
          result.error === "monthly_wage_requires_month_start"
            ? "月給は月初（1日）からのみ改定できます。"
            : result.error === "invalid_wage_amount"
              ? "賃金は1円以上で入力してください。"
              : "保存に失敗しました。",
        );
        return;
      }
      setEditingContractId(null);
      await refresh();
    });
  }

  function handleUpgrade() {
    setUpgradeError(null);
    startTransition(async () => {
      try {
        const url = await inviteProxyUpgradeAction(userId);
        setUpgradeUrl(url);
      } catch {
        setUpgradeError("招待URLを発行できませんでした。自分が管理しているチームのメンバーか確認してください。");
      }
    });
  }

  // マネージャー/リーダーの役職を持つチームはここでは編集不可（チェック
  // 済み・操作不可で表示 — 権限の付け外しは設定＞チーム管理で行う）。
  function startEditTeams(teams: StaffMonthDetail["teams"]) {
    setTeamSelection(new Set(teams.map((t) => t.teamId)));
    setEditingTeams(true);
  }

  function submitTeams() {
    startTransition(async () => {
      await setStaffTeamsAction(userId, Array.from(teamSelection));
      setEditingTeams(false);
      await refresh();
    });
  }

  function submitDeleteStaff() {
    setDeleteError(null);
    startTransition(async () => {
      const result = await deleteStaffAction(userId);
      if (result?.error) {
        setDeleteError(
          result.error === "has_shifts"
            ? "稼働実績があるため削除できません。"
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

  function refresh() {
    return getStaffMonthDetailAction(userId, year, month)
      .then((d) => {
        setData(d);
      })
      .catch(() => {
        setLoadError(true);
      });
  }

  useEffect(() => {
    let cancelled = false;
    getStaffMonthDetailAction(userId, year, month)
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
  }, [userId, year, month]);

  const [syncedHireDate, setSyncedHireDate] = useState<string | null>(null);
  if ((data?.paidLeave.hireDate ?? null) !== syncedHireDate) {
    setSyncedHireDate(data?.paidLeave.hireDate ?? null);
    setHireDateInput(data?.paidLeave.hireDate ?? "");
    setEditingHireDate(false);
  }

  function submitHireDate(membershipId: string) {
    startTransition(async () => {
      await setStaffHireDateAction(membershipId, hireDateInput || null);
      setEditingHireDate(false);
      await refresh();
    });
  }

  // 訂正の日数：1日単位で、減らす時は残日数まで
  function adjustDaysValid(balance: number) {
    const days = Number(adjustDeltaInput);
    return isWholeDays(days) && (adjustDirection === "plus" || days <= balance);
  }

  function submitGrant(membershipId: string) {
    const days = Number(grantDaysInput);
    if (!days || !isWholeDays(days)) return;
    startTransition(async () => {
      await grantStaffPaidLeaveAction(membershipId, days, grantNextDateInput || null);
      setGrantDaysInput("");
      setGrantNextDateInput("");
      setShowGrantForm(false);
      await refresh();
    });
  }

  // 「＋付与する」を開く。日数は法定の目安、その次の付与予定日は入社日から計算した日（入社日が無ければ前回の予定日の1年後）を
  // 最初から入れておく（どちらも書き換えられる）
  function openGrantForm(pl: { nextGrantDate: string | null; suggestion?: PaidLeaveSuggestionView | null }) {
    setGrantDaysInput(pl.suggestion && pl.suggestion.days > 0 ? String(pl.suggestion.days) : "");
    setGrantNextDateInput(pl.suggestion ? pl.suggestion.nextAfter : addOneYear(pl.nextGrantDate));
    setShowGrantForm(true);
  }

  // 「＋付与する」は正の日数の追加専用（間違って多く/少なく付与した場合の
  // 訂正はできない）。こちらは正負どちらのdeltaも受け付ける訂正専用の
  // フォーム — 履歴には「訂正」として記録される（PAID_LEAVE_EVENT_LABEL）。
  function submitAdjust(membershipId: string) {
    const days = Math.abs(Number(adjustDeltaInput));
    if (!days) return;
    const delta = adjustDirection === "minus" ? -days : days;
    startTransition(async () => {
      await adjustStaffPaidLeaveBalanceAction(membershipId, delta, adjustNoteInput || undefined, delta > 0 ? adjustLastDay || undefined : undefined);
      setAdjustDeltaInput("");
      setAdjustNoteInput("");
      setAdjustDirection("minus");
      setShowAdjustForm(false);
      await refresh();
    });
  }

  const PAID_LEAVE_EVENT_LABEL: Record<string, string> = { GRANT: "付与", USE: "使用", ADJUST: "訂正", SKIP: "見送り", EXPIRE: "期限切れ" };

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
            {editingProfile ? (
              <div className="mb-3 flex flex-col gap-2 rounded-lg border border-border bg-background/40 p-3">
                <p className="text-xs text-muted">今の氏名：{data.name}</p>
                <NameFields value={profileNameDraft} onChange={setProfileNameDraft} autoFocus />
                {profileError ? <p className="text-xs text-red-600">{profileError}</p> : null}
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={pending || !isNameComplete(profileNameDraft)}
                    onClick={() => submitProfile(data.membershipId)}
                    className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-60"
                  >
                    保存
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingProfile(false)}
                    className="rounded-lg border border-border px-3 py-1.5 text-xs"
                  >
                    キャンセル
                  </button>
                </div>
              </div>
            ) : (
              <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <div className="flex items-center gap-1.5">
                  <h2 className="font-serif-jp text-xl font-bold">{data.name}</h2>
                  {data.canEditName ? (
                    <button
                      type="button"
                      onClick={startEditProfile}
                      aria-label="氏名・連絡先を編集"
                      className="text-xs text-muted hover:text-primary"
                    >
                      <span className="inline-block scale-x-[-1]">✎</span>
                    </button>
                  ) : (
                    <span className="text-xs text-muted">氏名は本人がアカウント設定で変更できます</span>
                  )}
                </div>
                {data.isProxy ? (
                  <button
                    type="button"
                    onClick={() => setShowDeleteConfirm(true)}
                    className="shrink-0 text-xs text-muted hover:text-red-600"
                  >
                    スタッフ情報を削除
                  </button>
                ) : null}
              </div>
            )}

            {deleteError ? <p className="mb-3 text-xs text-red-600">{deleteError}</p> : null}

            {data.isProxy ? (
              <div className="mb-4 rounded-lg border border-accent/40 bg-accent/10 p-3 text-xs">
                {upgradeUrl ? (
                  <CopyUrlField url={upgradeUrl} size="sm" />
                ) : (
                  <div className="flex items-center justify-between gap-2">
                    <span>名前だけの登録です。招待URLを送ると、本人もTeeRAを使えます。</span>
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
                {upgradeError ? <p className="mt-2 text-red-600">{upgradeError}</p> : null}
              </div>
            ) : null}

            {!editingTeams ? (
              <div className="mb-4 flex flex-wrap items-center gap-1">
                {data.teams.length === 0 ? (
                  <span className="text-xs text-muted">チーム未所属</span>
                ) : (
                  data.teams.map((t) => (
                    <span key={t.teamId} className="rounded-md bg-emerald-100 px-2 py-1 text-xs font-medium text-emerald-900">
                      {t.teamName}
                      {t.role !== "TEAM_MEMBER" ? (t.role === "TEAM_MANAGER" ? "（マネージャー）" : "（リーダー）") : ""}
                    </span>
                  ))
                )}
                <button
                  type="button"
                  onClick={() => startEditTeams(data.teams)}
                  aria-label="チーム所属を編集"
                  className="ml-1 text-xs text-muted hover:text-primary"
                >
                  <span className="inline-block scale-x-[-1]">✎</span> 編集
                </button>
              </div>
            ) : (
              <div className="mb-4 rounded-lg border border-border bg-background/40 p-3">
                <p className="mb-2 text-xs text-muted">氏名：{data.name}</p>
                <p className="mb-1 text-xs font-medium">所属チーム（複数選択可）</p>
                <div className="mb-3 flex flex-col gap-1">
                  {allTeams.map((team) => {
                    const current = data.teams.find((t) => t.teamId === team.id);
                    const locked = current ? current.role !== "TEAM_MEMBER" : false;
                    return (
                      <label key={team.id} className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={teamSelection.has(team.id)}
                          disabled={pending || locked}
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
                        {locked ? (
                          <span className="text-xs text-muted">
                            （{current!.role === "TEAM_MANAGER" ? "マネージャー" : "リーダー"}・設定＞チーム管理で変更）
                          </span>
                        ) : null}
                      </label>
                    );
                  })}
                  {allTeams.length === 0 ? <p className="text-xs text-muted">チームがまだありません。</p> : null}
                </div>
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
                    onClick={() => setEditingTeams(false)}
                    className="rounded-lg border border-border px-3 py-1.5 text-xs"
                  >
                    キャンセル
                  </button>
                </div>
              </div>
            )}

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
                onClick={() => setTab("contracts")}
                className={`shrink-0 whitespace-nowrap border-b-2 px-1 py-2 font-semibold ${tab === "contracts" ? "border-accent text-primary" : "border-transparent text-muted"}`}
              >
                契約書管理
              </button>
              <button
                type="button"
                onClick={() => setTab("rates")}
                className={`shrink-0 whitespace-nowrap border-b-2 px-1 py-2 font-semibold ${tab === "rates" ? "border-accent text-primary" : "border-transparent text-muted"}`}
              >
                業務内容単価
              </button>
              <button
                type="button"
                onClick={() => setTab("note")}
                className={`shrink-0 whitespace-nowrap border-b-2 px-1 py-2 font-semibold ${tab === "note" ? "border-accent text-primary" : "border-transparent text-muted"}`}
              >
                社内メモ
              </button>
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

                <div className="mb-4 grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-lg border border-border px-2 py-3">
                    <p className="text-xs text-muted">稼働時間</p>
                    <StatNumber value={data.monthlyHours} unit="h" />
                  </div>
                  <div className="rounded-lg border border-border px-2 py-3">
                    <p className="text-xs text-muted">出勤日数</p>
                    <StatNumber value={data.daysWorked} unit="日" />
                  </div>
                  {/* ほかの2つと同じ形（見出し＋数字）・同じ高さにそろえ、枠ごと押すと給料明細を開く（見出しの「›」で押せることを示す） */}
                  <button
                    type="button"
                    onClick={() => router.push(`/company/payroll?month=${year}-${String(month).padStart(2, "0")}&staff=${userId}`)}
                    className="rounded-lg border border-border px-2 py-3 hover:border-primary"
                  >
                    <p className="text-xs font-semibold text-primary">給料明細 ›</p>
                    {data.salarySlipNet === null ? (
                      <p className="py-0.5 text-base font-bold text-muted">未計算</p>
                    ) : (
                      <StatNumber value={data.salarySlipNet} unit="円" />
                    )}
                  </button>
                </div>

                {/* スタッフが出していない勤務・シフトが無い過去の勤務を、会社が代わりに入力する（入力と同時に承認済み） */}
                <div className="mb-2 flex flex-wrap justify-end gap-2 text-xs">
                  {data.days.some((d) => !d.approvalStatus && !d.outcome && d.date <= todayJst()) ? (
                    <button
                      type="button"
                      onClick={() => setBulkEntryOpen(true)}
                      className="rounded-md border border-primary/40 px-2.5 py-1 font-semibold text-primary"
                      data-testid="open-bulk-entry"
                    >
                      未提出の勤務をまとめて入力
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => setPastWorkOpen(true)}
                    className="rounded-md border border-primary/40 px-2.5 py-1 font-semibold text-primary"
                    data-testid="open-past-work"
                  >
                    ＋過去の勤務を追加
                  </button>
                </div>
                {bulkEntryOpen ? (
                  <BulkCompanyEntryModal
                    days={data.days
                      .filter((d) => !d.approvalStatus && !d.outcome && d.date <= todayJst())
                      .map((d) => ({
                        shiftId: d.shiftId,
                        date: d.date,
                        startTime: d.startTime,
                        endTime: d.endTime,
                        workplaceLabel: d.workplaceLabel,
                        taskName: d.taskName,
                      }))}
                    onClose={() => setBulkEntryOpen(false)}
                    onDone={() => void refresh()}
                  />
                ) : null}
                {pastWorkOpen ? <PastWorkModal staffUserId={userId} onClose={() => setPastWorkOpen(false)} onDone={() => void refresh()} /> : null}
                <ul className="flex flex-col gap-1">
                  {data.days.map((d) => (
                    <li key={d.shiftId} className="border-b border-border/50">
                    {/* タップで業務報告の詳細（差戻し理由・経緯など）を開く */}
                    <button
                      type="button"
                      onClick={() => setReportDetailShiftId(d.shiftId)}
                      className="grid w-full grid-cols-[44px_1fr_auto_64px] items-center gap-2 py-2.5 text-left text-xs hover:bg-background"
                    >
                      <span>{d.date.slice(5)}</span>
                      <span className="min-w-0" title={`${d.workplaceLabel}${d.taskName ? `（${d.taskName}）` : ""}`}>
                        <span className="block truncate font-medium">{d.workplaceLabel}</span>
                        {d.taskName ? (
                          <span className="block truncate text-[11px] text-muted">{d.taskName}</span>
                        ) : d.workplaceLabel !== "社内" && d.workplaceLabel !== "自社" ? (
                          // 依頼主の現場で業務内容が無いと単価が決まらず請求書に載らないので、目立たせる
                          <span className="block truncate text-[11px] font-semibold text-amber-700">業務内容なし</span>
                        ) : null}
                      </span>
                      <span className="whitespace-nowrap text-muted">{actualTimeLabel(d)}</span>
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
                      {d.comment ? (
                        <p className="col-span-4 -mt-0.5 break-words text-[11px] text-muted">💬 {d.comment}</p>
                      ) : null}
                    </button>
                    </li>
                  ))}
                  {data.days.length === 0 ? <p className="py-6 text-center text-sm text-muted">この月のシフトはありません。</p> : null}
                </ul>
              </div>
            ) : null}

            {tab === "contracts" ? (
              <div className="flex flex-col gap-4">
                {(() => {
                  const currentContracts = data.contracts.filter((c) => c.status !== "ENDED");
                  // 過去の契約は、署名（同意／署名済み書面のアップロード）まで済んだものだけ。
                  // 間違えて送って署名しないまま終わった契約書は出さない（残っていると揉めるため）
                  const pastContracts = data.contracts.filter((c) => c.status === "ENDED" && (c.consentedAt || c.uploadedDocumentUrl));
                  return (
                    <div className="flex flex-col gap-2">
                      <div className="flex items-center justify-between">
                        <p className="text-xs text-muted">現在の契約</p>
                        <button
                          type="button"
                          onClick={() => setShowGenerateChoose(true)}
                          className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground"
                        >
                          ＋契約書を追加
                        </button>
                      </div>
                      <ul className="flex flex-col gap-2">
                        {currentContracts.map((c) => (
                          <li key={c.id} className="rounded-lg border border-border p-3 text-sm">
                            <p className="font-semibold">{c.title}</p>
                            <p className="text-muted">
                              {c.workplaceName} ／ {c.wageLabel}
                            </p>
                            <p className="text-xs text-muted">
                              契約期間: {c.contractStartDate} 〜 {c.contractEndDate ?? "期間の定めなし"}
                            </p>
                            <div className="mt-1 flex items-center justify-between">
                              <p className="text-xs text-muted">
                                {CONTRACT_STATUS_LABEL[c.status] ?? c.status}
                                {c.uploadedDocumentUrl ? "（書面アップロード）" : ""}
                              </p>
                              <div className="flex items-center gap-3">
                                <button
                                  type="button"
                                  onClick={() => setDetailContractId(c.id)}
                                  className="text-xs text-primary hover:underline"
                                >
                                  詳細確認
                                </button>
                                <button
                                  type="button"
                                  disabled={pending}
                                  onClick={() => {
                                    setEndNoticeDate(todayJst());
                                    setCancelFuture(false);
                                    setEndingContract({ id: c.id, title: c.title });
                                  }}
                                  className="text-xs text-muted hover:text-red-600 disabled:opacity-60"
                                >
                                  終了する
                                </button>
                              </div>
                            </div>
                          </li>
                        ))}
                        {currentContracts.length === 0 ? (
                          <p className="py-6 text-center text-sm text-muted">契約書はありません。</p>
                        ) : null}
                      </ul>

                      {pastContracts.length > 0 ? (
                        <div>
                          <button
                            type="button"
                            onClick={() => setShowContractHistory((v) => !v)}
                            className="text-xs text-muted hover:text-primary"
                          >
                            {showContractHistory ? "▲ 過去の契約を閉じる" : `▼ 過去の契約（${pastContracts.length}件）`}
                          </button>
                          {showContractHistory ? (
                            <ul className="mt-2 flex flex-col gap-2">
                              {pastContracts.map((c) => (
                                <li key={c.id} className="rounded-lg border border-border/60 bg-background/40 p-3 text-sm">
                                  <p className="font-semibold">{c.title}</p>
                                  <p className="text-muted">
                                    {c.workplaceName} ／ {c.wageLabel}
                                  </p>
                                  <p className="text-xs text-muted">
                                    契約期間: {c.contractStartDate} 〜 {c.contractEndDate ?? "期間の定めなし"}
                                  </p>
                                  {c.noticeGivenAt ? (
                                    <p className="text-xs text-muted">予告日: {c.noticeGivenAt}</p>
                                  ) : null}
                                  <div className="mt-1 flex items-center justify-between">
                                    <p className="text-xs text-muted">{CONTRACT_STATUS_LABEL[c.status] ?? c.status}</p>
                                    <button
                                      type="button"
                                      onClick={() => setDetailContractId(c.id)}
                                      className="text-xs text-primary hover:underline"
                                    >
                                      詳細確認
                                    </button>
                                  </div>
                                </li>
                              ))}
                            </ul>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  );
                })()}

                <AllowedRequestDesireSetting
                  key={data.membershipId}
                  membershipId={data.membershipId}
                  initial={normalizeAllowedRequestDesire(data.allowedRequestDesire)}
                />

                {(() => {
                  // 有給休暇は雇用の契約の人のもの。業務委託の契約だけの人には出さない（記録が残っている人は見られるように残す）
                  const pl = data.paidLeave;
                  const hasRecord = pl.balance !== 0 || pl.events.length > 0 || Boolean(pl.hireDate) || Boolean(pl.nextGrantDate);
                  const contractorOnly = data.contracts.length > 0 && data.contracts.every((c) => c.isContractor);
                  if (contractorOnly && !hasRecord) return null;
                  // ふだんは1行にたたむ。次の付与日が30日以内（過ぎている時も）なら開いておく
                  const open = paidLeaveOpenBy[data.membershipId] ?? Boolean(pl.grantSoon);
                  return (
                    <div className="rounded-lg border border-border p-3 text-sm" data-testid="paid-leave-card">
                      <button
                        type="button"
                        aria-expanded={open}
                        onClick={() => setPaidLeaveOpenBy((m) => ({ ...m, [data.membershipId]: !open }))}
                        className="flex w-full items-center justify-between gap-2 text-left"
                      >
                        <span className="min-w-0">
                          <span className="font-semibold">有給休暇</span>
                          <span className="ml-2 text-xs text-muted">
                            残{pl.balance}日・次回付与 {pl.nextGrantDate ?? pl.suggestion?.grantDate ?? "未設定"}
                          </span>
                        </span>
                        <span aria-hidden className={`shrink-0 text-muted transition-transform ${open ? "rotate-90" : ""}`}>
                          ›
                        </span>
                      </button>
                      {open ? (
                        <>
                  {data.paidLeave.hireDate && !editingHireDate ? (
                    <div className="mt-3 flex items-center gap-2 text-sm">
                      <span className="text-xs text-muted">{data.paidLeave.hireDateProvisional ? "入社日（仮）" : "入社日"}</span>
                      <span data-testid="hire-date-display">{data.paidLeave.hireDate}</span>
                      <button
                        type="button"
                        onClick={() => {
                          setHireDateInput(data.paidLeave.hireDate ?? "");
                          setEditingHireDate(true);
                        }}
                        aria-label="入社日を変更"
                        className="text-xs text-primary underline-offset-2 hover:underline"
                      >
                        変更
                      </button>
                    </div>
                  ) : (
                    <div className="mt-3 flex items-end gap-3">
                      <label className="flex flex-col gap-1 text-xs">
                        入社日
                        <input
                          type="date"
                          value={hireDateInput}
                          onChange={(e) => setHireDateInput(e.target.value)}
                          className="w-40 rounded-lg border border-border bg-white px-2 py-1.5 text-sm"
                          aria-label="入社日"
                        />
                      </label>
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => submitHireDate(data.membershipId)}
                        className="rounded-lg border border-primary px-3 py-1.5 text-xs text-primary disabled:opacity-60"
                      >
                        保存
                      </button>
                      {data.paidLeave.hireDate ? (
                        <button
                          type="button"
                          onClick={() => {
                            setHireDateInput(data.paidLeave.hireDate ?? "");
                            setEditingHireDate(false);
                          }}
                          className="px-1 py-1.5 text-xs text-muted hover:text-primary"
                        >
                          キャンセル
                        </button>
                      ) : null}
                    </div>
                  )}

                  <div className="mt-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm">残日数: {data.paidLeave.balance}日</p>
                      {data.paidLeave.expiring ? (
                        <p className="text-xs text-amber-800" data-testid="paid-leave-expiring">
                          {data.paidLeave.expiring.days}日は{data.paidLeave.expiring.lastDay}まで
                        </p>
                      ) : null}
                      <p className="text-xs text-muted" data-testid="paid-leave-next-date">
                        次回付与予定日: {data.paidLeave.nextGrantDate ?? data.paidLeave.suggestion?.grantDate ?? "未設定"}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => openGrantForm(data.paidLeave)}
                      className="shrink-0 whitespace-nowrap rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground"
                    >
                      ＋付与する
                    </button>
                  </div>

                  <div className="mt-2 flex justify-end">
                    <button
                      type="button"
                      onClick={() => {
                        setAdjustLastDay(lastUsableDay(twoYearsAfter(new Date(`${todayJst()}T00:00:00.000Z`))));
                        setShowAdjustForm(true);
                      }}
                      className="text-xs text-muted hover:text-primary"
                    >
                      残日数を訂正する
                    </button>
                  </div>

                  {data.paidLeave.events.length > 0 ? (
                    <div className="mt-3">
                      <button
                        type="button"
                        onClick={() => setShowPaidLeaveHistory((v) => !v)}
                        className="text-xs text-muted hover:text-primary"
                      >
                        {showPaidLeaveHistory ? "▲ 付与・使用履歴を閉じる" : `▼ 付与・使用履歴（${data.paidLeave.events.length}件）`}
                      </button>
                      {showPaidLeaveHistory ? (
                        <ul className="mt-2 flex flex-col gap-2">
                          {data.paidLeave.events.map((e) => (
                            <li key={e.id} className="rounded-lg border border-border/60 bg-background/40 p-3 text-xs">
                              <div className="flex items-center justify-between">
                                <span className="font-semibold">
                                  {e.type === "EXPIRE" && e.days > 0 ? "期限切れの取り消し" : PAID_LEAVE_EVENT_LABEL[e.type]} {e.days > 0 ? `+${e.days}` : e.days}日
                                </span>
                                <span className="text-muted">残 {e.balanceAfter}日</span>
                              </div>
                              <div className="mt-1 text-muted">
                                {e.createdAt} {e.createdByName}
                                {e.lastDay ? `／${e.lastDay}まで` : ""}
                                {e.note ? `／${e.note}` : ""}
                              </div>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  ) : null}
                        </>
                      ) : null}
                    </div>
                  );
                })()}

                <div className="rounded-lg border border-border p-3 text-sm">
                  <div className="flex items-center justify-between">
                    <p className="font-semibold">本人確認書類</p>
                    <button
                      type="button"
                      onClick={() => setEditingIdDocument(true)}
                      className="text-xs text-primary hover:underline"
                    >
                      アップロード
                    </button>
                  </div>
                  <div className="mt-1 flex flex-col gap-1">
                    {(["front", "back"] as const).map((side) => {
                      const url = side === "front" ? data.idDocumentFrontUrl : data.idDocumentBackUrl;
                      return (
                        <div key={side} className="flex items-center justify-between text-xs">
                          <span className="text-muted">{side === "front" ? "表面" : "裏面"}</span>
                          {url ? (
                            <a href={url} target="_blank" rel="noreferrer" className="text-primary hover:underline">
                              📎 画像を見る
                            </a>
                          ) : (
                            <span className="rounded-md bg-gray-100 px-1.5 py-0.5 font-semibold text-gray-600">未提出</span>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {data.idDocumentHistory.length > 0 ? (
                    <div className="mt-3">
                      <button
                        type="button"
                        onClick={() => setShowIdDocumentHistory((v) => !v)}
                        className="text-xs text-muted hover:text-primary"
                      >
                        {showIdDocumentHistory
                          ? "▲ 過去の提出履歴を閉じる"
                          : `▼ 過去の提出履歴（${data.idDocumentHistory.length}件）`}
                      </button>
                      {showIdDocumentHistory ? (
                        <ul className="mt-2 flex flex-col gap-1">
                          {data.idDocumentHistory.map((h) => (
                            <li key={h.id} className="flex items-center justify-between text-xs text-muted">
                              <span>
                                {h.side === "front" ? "表面" : "裏面"}／{h.createdAt.slice(0, 10)}まで提出されていたもの
                              </span>
                              <a href={h.url} target="_blank" rel="noreferrer" className="text-primary hover:underline">
                                📎 画像を見る
                              </a>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                <div className="rounded-lg border border-border p-3 text-sm">
                  <div className="flex items-center justify-between">
                    <p className="font-semibold">振込先情報</p>
                    <button
                      type="button"
                      onClick={() => startEditBankInfo(data.bankInfo)}
                      className="text-xs text-primary hover:underline"
                    >
                      {data.bankInfo.bankName ? "編集" : "登録"}
                    </button>
                  </div>
                  {data.bankInfo.bankName ? (
                    <div className="mt-1 flex flex-col gap-0.5 text-xs text-muted">
                      <span>
                        {data.bankInfo.bankName} {data.bankInfo.branchName}（{data.bankInfo.accountType}）
                      </span>
                      <span>口座番号: {data.bankInfo.accountNumber}</span>
                      <span>口座名義: {data.bankInfo.accountHolderName}</span>
                    </div>
                  ) : (
                    <p className="mt-1 text-xs text-muted">未設定</p>
                  )}
                </div>
              </div>
            ) : null}

            {tab === "rates" ? (
              <StaffTaskRatesTab
                userId={userId}
                rates={data.taskRates}
                clients={sortClientsByWorkedFirst(clients, data.workedClientIds)}
                onChanged={refresh}
                baseContract={data.contracts.find((c) => c.status === "ACTIVE") ?? null}
                onEditBaseWage={startEditWage}
              />
            ) : null}

            {tab === "note" ? (
              <div className="flex flex-col gap-2">
                <div className="rounded-lg border border-primary/40 bg-primary/5 p-3 text-sm">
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
                          onClick={() => submitAddressPhone(data.membershipId)}
                          className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-60"
                        >
                          保存する
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p>住所：{data.currentAddress || "未設定"}</p>
                        <p>電話番号：{data.currentPhoneNumber || "未設定"}</p>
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
                <div className="flex items-center justify-end gap-2">
                  {data.canSendNotice && !data.isProxy ? (
                    <button
                      type="button"
                      onClick={() => {
                        setNoticeIdsBeforeSend(new Set(data.sentNotices.map((n) => n.id)));
                        setShowNoticeForm(true);
                      }}
                      className="shrink-0 whitespace-nowrap rounded-lg border border-primary bg-white px-3 py-1.5 text-xs font-semibold text-primary"
                    >
                      ＋お知らせを送る
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => {
                      setNewNoteTitle("");
                      setShowNoteForm(true);
                    }}
                    className="shrink-0 whitespace-nowrap rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground"
                  >
                    ＋メモ作成
                  </button>
                </div>
                <GroupedNoteList
                  notes={data.staffNotes}
                  extraItems={data.sentNotices.map((n) => ({ id: n.id, date: n.sentAt, node: (
                      <SentNoticeCard
                        notice={n}
                        defaultOpen={noticeIdsBeforeSend !== null && !noticeIdsBeforeSend.has(n.id)}
                        canEdit={data.canSendNotice && Boolean(n.announcementId)}
                        onEdit={() => setEditingNotice(n)}
                      />
                    ),
                  }))}
                  emptyText="メモ・お知らせはまだありません。"
                  pending={pending}
                  renderBody={(n) => (
                    <>
                      {n.content ? <p className="whitespace-pre-wrap wrap-anywhere">{n.content}</p> : null}
                      <NoteAttachmentList attachments={n.attachments} />
                    </>
                  )}
                  onDelete={(n) => setDeleteNoteConfirmTarget(n)}
                  onSetTitle={(targets, title) =>
                    startTransition(async () => {
                      for (const n of targets) await setStaffNoteTitleAction(n.id, title);
                      await refresh();
                    })
                  }
                  onContinue={(title) => {
                    setNewNoteTitle(title);
                    setShowNoteForm(true);
                  }}
                />
                {showNoticeForm ? (
                  <SendNoticeModal staffUserId={userId} onClose={() => setShowNoticeForm(false)} onSent={refresh} />
                ) : null}
                {editingNotice ? (
                  <SendNoticeModal
                    staffUserId={userId}
                    editing={editingNotice}
                    onClose={() => setEditingNotice(null)}
                    onSent={refresh}
                    onDelete={() => {
                      setDeleteNoticeTarget(editingNotice);
                      setEditingNotice(null);
                    }}
                  />
                ) : null}
                {deleteNoticeTarget ? (
                  <ConfirmDialog
                    message={
                      deleteNoticeTarget.recipientCount > 1
                        ? `このお知らせを削除します。一緒に送ったほかの${deleteNoticeTarget.recipientCount - 1}人のお知らせからも消えます。よろしいですか？`
                        : "このお知らせを削除します。本人のお知らせからも消えます。よろしいですか？"
                    }
                    confirmLabel="削除する"
                    pending={pending}
                    onConfirm={() => {
                      const target = deleteNoticeTarget;
                      setDeleteNoticeTarget(null);
                      if (!target.announcementId) return;
                      const announcementId = target.announcementId;
                      startTransition(async () => {
                        await deleteCompanyAnnouncementAction(announcementId);
                        await refresh();
                      });
                    }}
                    onCancel={() => setDeleteNoticeTarget(null)}
                  />
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </div>

      {deleteNoteConfirmTarget ? (
        <ConfirmDialog
          message="このメモを削除します。よろしいですか？"
          confirmLabel="削除する"
          pending={pending}
          onConfirm={() => {
            const target = deleteNoteConfirmTarget;
            startTransition(async () => {
              await deleteStaffNoteAction(target.id);
              await refresh();
            });
            setDeleteNoteConfirmTarget(null);
          }}
          onCancel={() => setDeleteNoteConfirmTarget(null)}
        />
      ) : null}

      {showDeleteConfirm ? (
        <ConfirmDialog
          message="このスタッフ情報を削除します。元に戻せません。よろしいですか？"
          confirmLabel="削除する"
          pending={pending}
          onConfirm={submitDeleteStaff}
          onCancel={() => setShowDeleteConfirm(false)}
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
            <NoteTitleInput value={newNoteTitle} onChange={setNewNoteTitle} titles={noteTitles(data.staffNotes)} />
            <textarea
              value={newNoteContent}
              onChange={(e) => setNewNoteContent(e.target.value)}
              rows={5}
              placeholder="このスタッフに関するメモを入力"
              className="w-full rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            />
            <NoteAttachmentPicker
              value={newNoteAttachments}
              onChange={setNewNoteAttachments}
              onUploadingChange={setNoteUploading}
            />
            <button
              type="button"
              disabled={pending || noteUploading || (!newNoteContent.trim() && newNoteAttachments.length === 0)}
              onClick={() =>
                startTransition(async () => {
                  await addStaffNoteAction(data.membershipId, newNoteContent, newNoteAttachments, newNoteTitle);
                  setNewNoteAttachments([]);
                  setNewNoteContent("");
                  setNewNoteTitle("");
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

      {showGrantForm && data ? (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4"
          onClick={(e) => {
            e.stopPropagation();
            setShowGrantForm(false);
          }}
        >
          <div className="max-h-popup w-full overflow-y-auto max-w-sm rounded-2xl bg-white p-5 shadow-lg" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <h4 className="font-serif-jp text-base font-bold text-primary">有給休暇を付与</h4>
              <button type="button" onClick={() => setShowGrantForm(false)} aria-label="閉じる" className="text-muted hover:text-primary">
                ✕
              </button>
            </div>
            <div className="flex flex-col gap-3">
              {data.paidLeave.nextGrantDate || data.paidLeave.suggestion ? (
                <p className="rounded-lg bg-background px-3 py-2 text-xs" data-testid="grant-current-scheduled">
                  今回の付与（予定日 {data.paidLeave.nextGrantDate ?? data.paidLeave.suggestion?.grantDate}）
                </p>
              ) : null}
              {data.paidLeave.suggestion ? <PaidLeaveStatutoryHint s={data.paidLeave.suggestion} /> : null}
              <label className="flex flex-col gap-1 text-xs">
                付与日数
                <ClearableInput type="number" value={grantDaysInput} onChange={setGrantDaysInput} placeholder="日数を入力" testId="grant-days" />
                {grantDaysInput && !isWholeDays(Number(grantDaysInput)) ? <span className="text-[11px] text-red-600">1日単位で入れてください</span> : null}
              </label>
              <label className="flex flex-col gap-1 text-xs">
                {data.paidLeave.nextGrantDate || data.paidLeave.suggestion ? "その次の付与予定日（自動で提案・変更可）" : "次回付与予定日（変更可）"}
                <ClearableInput type="date" value={grantNextDateInput} onChange={setGrantNextDateInput} testId="grant-next-date" />
              </label>
            </div>
            <button
              type="button"
              disabled={pending || !(Number(grantDaysInput) > 0 && isWholeDays(Number(grantDaysInput)))}
              onClick={() => submitGrant(data.membershipId)}
              className="mt-3 w-full rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
            >
              付与する
            </button>
          </div>
        </div>
      ) : null}

      {showAdjustForm && data ? (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4"
          onClick={(e) => {
            e.stopPropagation();
            setShowAdjustForm(false);
          }}
        >
          <div className="max-h-popup w-full overflow-y-auto max-w-sm rounded-2xl bg-white p-5 shadow-lg" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <h4 className="font-serif-jp text-base font-bold text-primary">有給休暇の残日数を訂正</h4>
              <button type="button" onClick={() => setShowAdjustForm(false)} aria-label="閉じる" className="text-muted hover:text-primary">
                ✕
              </button>
            </div>
            <div className="flex flex-col gap-3">
              <div role="radiogroup" aria-label="訂正の向き" className="grid grid-cols-2 gap-1 rounded-lg bg-background p-1">
                {(
                  [
                    ["minus", "減らす"],
                    ["plus", "増やす"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={adjustDirection === value}
                    onClick={() => setAdjustDirection(value)}
                    className={`rounded-md px-3 py-1.5 text-sm ${
                      adjustDirection === value ? "bg-white font-semibold text-primary shadow-sm" : "text-muted"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <label className="flex flex-col gap-1 text-xs">
                日数
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  step={1}
                  value={adjustDeltaInput}
                  onChange={(e) => setAdjustDeltaInput(e.target.value.replace("-", ""))}
                  placeholder="例: 1"
                  className="rounded-lg border border-border px-3 py-2 text-sm"
                />
              </label>
              {Number(adjustDeltaInput) > 0 ? (
                <p className="text-xs text-muted" data-testid="adjust-preview">
                  残 {data.paidLeave.balance}日 → {data.paidLeave.balance + (adjustDirection === "minus" ? -1 : 1) * Math.abs(Number(adjustDeltaInput))}日
                </p>
              ) : null}
              {adjustDeltaInput && !adjustDaysValid(data.paidLeave.balance) ? (
                <p className="text-xs text-red-600" data-testid="adjust-error">
                  {isWholeDays(Number(adjustDeltaInput)) ? "残日数より多くは減らせません" : "1日単位で入れてください"}
                </p>
              ) : null}
              {adjustDirection === "plus" ? (
                <label className="flex flex-col gap-1 text-xs">
                  使える期限
                  <input
                    type="date"
                    value={adjustLastDay}
                    min={todayJst()}
                    onChange={(e) => setAdjustLastDay(e.target.value)}
                    data-testid="adjust-last-day"
                    className="rounded-lg border border-border px-3 py-2 text-sm"
                  />
                </label>
              ) : null}
              <label className="flex flex-col gap-1 text-xs">
                メモ（任意）
                <input
                  type="text"
                  value={adjustNoteInput}
                  onChange={(e) => setAdjustNoteInput(e.target.value)}
                  placeholder="訂正の理由など"
                  className="rounded-lg border border-border px-3 py-2 text-sm"
                />
              </label>
            </div>
            <button
              type="button"
              disabled={pending || !(Number(adjustDeltaInput) > 0) || !adjustDaysValid(data.paidLeave.balance) || (adjustDirection === "plus" && adjustLastDay !== "" && adjustLastDay < todayJst())}
              onClick={() => submitAdjust(data.membershipId)}
              className="mt-3 w-full rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
            >
              訂正する
            </button>
          </div>
        </div>
      ) : null}

      {editingContractId && data ? (
        (() => {
          const editingContract = data.contracts.find((c) => c.id === editingContractId);
          if (!editingContract) return null;
          return (
            <div
              className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4"
              onClick={(e) => {
                e.stopPropagation();
                setEditingContractId(null);
              }}
            >
              <div className="max-h-popup w-full overflow-y-auto max-w-sm rounded-2xl bg-white p-5 shadow-lg" onClick={(e) => e.stopPropagation()}>
                <div className="mb-3 flex items-center justify-between">
                  <h4 className="font-serif-jp text-base font-bold text-primary">基本給を改定（{editingContract.title}）</h4>
                  <button
                    type="button"
                    onClick={() => setEditingContractId(null)}
                    aria-label="閉じる"
                    className="text-muted hover:text-primary"
                  >
                    ✕
                  </button>
                </div>
                <p className="mb-2 text-xs text-muted">
                  同意の結び直しは不要です。保存すると即座に反映され、スタッフにはお知らせが届きます。
                </p>
                <div className="flex flex-wrap items-end gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-sm">{WAGE_TYPE_OPTIONS.find((o) => o.value === editingContract.wageType)?.label}</span>
                    <input
                      type="number"
                      min="1"
                      value={editWageAmount}
                      onChange={(e) => setEditWageAmount(e.target.value)}
                      placeholder="金額"
                      className="w-28 rounded-lg border border-border px-2 py-2 text-sm"
                    />
                    <span className="text-sm text-muted">円</span>
                  </div>
                  <label className="flex flex-col gap-0.5 text-xs">
                    <span className="text-muted">開始日</span>
                    <input
                      type="date"
                      value={editWageEffectiveFrom}
                      onChange={(e) => setEditWageEffectiveFrom(e.target.value)}
                      className="rounded-lg border border-border px-2 py-2 text-sm text-foreground"
                    />
                  </label>
                </div>
                {editingContract.wageType === "MONTHLY" ? (
                  <p className="mt-1 text-xs text-muted">月給は月初（1日）からのみ改定できます。</p>
                ) : null}
                {editWageError ? <p className="mt-1 text-xs text-red-600">{editWageError}</p> : null}
                <button
                  type="button"
                  disabled={pending || !editWageAmount || Number(editWageAmount) <= 0}
                  onClick={() => submitEditWage(editingContract)}
                  className="mt-3 self-start rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
                >
                  保存
                </button>
              </div>
            </div>
          );
        })()
      ) : null}

      {detailContractId && data
        ? (() => {
            const detailContract = data.contracts.find((c) => c.id === detailContractId);
            if (!detailContract) return null;
            if (detailContract.isUploadOnly) {
              return (
                <UploadOnlyContractDetail
                  staffName={data.name}
                  contract={{
                    employmentTypeLabel: detailContract.employmentTypeLabel,
                    jobDescription: detailContract.jobDescription,
                    wageLabel: detailContract.wageLabel,
                    contractStartDate: detailContract.contractStartDate,
                    uploadedDocumentUrl: detailContract.uploadedDocumentUrl,
                  }}
                  onClose={() => setDetailContractId(null)}
                />
              );
            }
            return (
              <TemplateModal
                readOnly
                companyName={companyName}
                clients={clients}
                editingTemplate={detailContract.templateDetail}
                viewingStaff={{
                  name: detailContract.partyName || data.name,
                  address: detailContract.partyAddress ?? undefined,
                  phoneNumber: detailContract.partyPhoneNumber ?? undefined,
                  consentedAt: detailContract.consentedAt,
                }}
                pdfUrl={`/api/contracts/${detailContract.id}/pdf`}
                consentRecord={detailContract.consentRecord}
                onClose={() => setDetailContractId(null)}
              />
            );
          })()
        : null}

      {endingContract ? (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4"
          onClick={(e) => {
            e.stopPropagation();
            setEndingContract(null);
          }}
        >
          <div className="max-h-popup w-full overflow-y-auto max-w-sm rounded-2xl bg-white p-5 shadow-lg" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <h4 className="font-serif-jp text-base font-bold text-primary">契約を終了する</h4>
              <button
                type="button"
                onClick={() => setEndingContract(null)}
                aria-label="閉じる"
                className="text-muted hover:text-primary"
              >
                ✕
              </button>
            </div>
            <p className="text-sm">「{endingContract.title}」を終了します。</p>
            <p className="mt-1 text-xs text-muted">
              解雇・雇止め・業務委託契約の中途解除などは、契約の種類によって法律上30日前の予告が必要になる場合があります（本アプリは法律要件の判定は行いません。要件については社労士・弁護士等にご確認ください）。
            </p>
            <label className="mt-3 flex flex-col gap-0.5 text-xs text-muted">
              本人へ通知した日
              <input
                type="date"
                value={endNoticeDate}
                onChange={(e) => setEndNoticeDate(e.target.value)}
                className="rounded-lg border border-border px-2 py-2 text-sm"
              />
            </label>
            <div className="mt-3 empty:hidden">
              <FutureShiftsNote staffUserId={userId} endingContractId={endingContract.id} checked={cancelFuture} onChange={setCancelFuture} />
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEndingContract(null)}
                className="rounded-lg border border-border px-4 py-2 text-sm"
              >
                キャンセル
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={submitEndContract}
                className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
              >
                終了する
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {showGenerateChoose && !generateMode && data ? (
        <GenerateOrUploadChoiceModal
          staffName={data.name}
          onGenerate={() => setGenerateMode("generate")}
          onUpload={() => setGenerateMode("upload")}
          onClose={() => setShowGenerateChoose(false)}
        />
      ) : null}
      {showGenerateChoose && generateMode === "generate" && !generateBaseTemplate && data ? (
        <ChooseBaseTemplateModal
          staffName={data.name}
          templates={contractTemplates}
          clients={clients}
          companyName={companyName}
          canCreateTemplate={canCreateTemplate}
          existingContractCount={data.contracts.filter((c) => c.status !== "ENDED").length}
          onNext={(t) => setGenerateBaseTemplate(t)}
          onClose={() => setShowGenerateChoose(false)}
        />
      ) : null}
      {showGenerateChoose && generateMode === "generate" && generateBaseTemplate && !generateCustomize && data ? (
        <AssignOrCustomizeModal
          staffName={data.name}
          staffUserId={userId}
          template={generateBaseTemplate}
          onAssigned={endGenerateFlow}
          onCustomize={() => setGenerateCustomize(true)}
          onClose={endGenerateFlow}
        />
      ) : null}
      {showGenerateChoose && generateMode === "generate" && generateBaseTemplate && generateCustomize && data ? (
        <TemplateModal
          companyName={companyName}
          clients={clients}
          editingTemplate={generateBaseTemplate}
          generateForStaff={{ userId, name: data.name }}
          onClose={endGenerateFlow}
        />
      ) : null}
      {showGenerateChoose && generateMode === "upload" && data ? (
        <UploadContractModal
          staffName={data.name}
          staffUserId={userId}
          uploadOnlyTemplates={uploadOnlyTemplates}
          onDone={() => {
            setShowGenerateChoose(false);
            setGenerateMode(null);
            setShowUploadGuidance(true);
            refresh();
          }}
          onClose={endGenerateFlow}
        />
      ) : null}

      {showUploadGuidance && data ? (
        <div
          className="fixed inset-0 z-30 flex items-center justify-center bg-black/30 p-4"
          onClick={() => setShowUploadGuidance(false)}
        >
          <div className="max-h-popup w-full overflow-y-auto max-w-sm rounded-2xl bg-white p-5 shadow-lg" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <h4 className="font-serif-jp text-base font-bold text-primary">契約書を保存しました</h4>
              <button
                type="button"
                onClick={() => setShowUploadGuidance(false)}
                aria-label="閉じる"
                className="text-muted hover:text-primary"
              >
                ✕
              </button>
            </div>
            <p className="mb-3 text-sm text-muted">
              続けて、以下の項目を今すぐ入力しますか？（後からいつでも入力できます）
            </p>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowUploadGuidance(false);
                  if (data) openGrantForm(data.paidLeave);
                }}
                className="w-full rounded-lg border border-border px-4 py-2 text-left text-sm font-semibold text-primary hover:border-primary"
              >
                有給休暇を付与する
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowUploadGuidance(false);
                  setEditingIdDocument(true);
                }}
                className="w-full rounded-lg border border-border px-4 py-2 text-left text-sm font-semibold text-primary hover:border-primary"
              >
                本人確認書類をアップロードする
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowUploadGuidance(false);
                  startEditBankInfo(data.bankInfo);
                }}
                className="w-full rounded-lg border border-border px-4 py-2 text-left text-sm font-semibold text-primary hover:border-primary"
              >
                振込先情報を入力する
              </button>
              <p className="text-xs text-muted">
                業務内容ごとの単価は「業務内容単価」タブから追加できます。
              </p>
            </div>
          </div>
        </div>
      ) : null}

      {editingIdDocument && data ? (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4"
          onClick={(e) => {
            e.stopPropagation();
            setEditingIdDocument(false);
          }}
        >
          <div className="max-h-popup w-full overflow-y-auto max-w-sm rounded-2xl bg-white p-5 shadow-lg" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <h4 className="font-serif-jp text-base font-bold text-primary">本人確認書類をアップロード</h4>
              <button
                type="button"
                onClick={() => setEditingIdDocument(false)}
                aria-label="閉じる"
                className="text-muted hover:text-primary"
              >
                ✕
              </button>
            </div>
            {data.idDocumentFrontUrl || data.idDocumentBackUrl ? (
              <p className="mb-3 text-xs text-muted">再アップロードする場合のみ画像をクリックしてください</p>
            ) : null}
            <div className="flex justify-center gap-6">
              <div className="w-32">
                <ImageDropzone
                  label="表面"
                  imageUrl={data.idDocumentFrontUrl ?? ""}
                  onChange={(url) => uploadIdDocument(data.membershipId, "front", url)}
                />
              </div>
              <div className="w-32">
                <ImageDropzone
                  label="裏面"
                  imageUrl={data.idDocumentBackUrl ?? ""}
                  onChange={(url) => uploadIdDocument(data.membershipId, "back", url)}
                />
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {editingBankInfo && data ? (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4"
          onClick={(e) => {
            e.stopPropagation();
            setEditingBankInfo(false);
          }}
        >
          <div className="max-h-popup w-full overflow-y-auto max-w-sm rounded-2xl bg-white p-5 shadow-lg" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <h4 className="font-serif-jp text-base font-bold text-primary">振込先情報を編集</h4>
              <button type="button" onClick={() => setEditingBankInfo(false)} aria-label="閉じる" className="text-muted hover:text-primary">
                ✕
              </button>
            </div>
            <div className="flex flex-col gap-2">
              <label className="flex flex-col gap-0.5 text-xs">
                <span className="text-muted">銀行名</span>
                <input
                  type="text"
                  value={bankName}
                  onChange={(e) => setBankName(e.target.value)}
                  className="rounded-lg border border-border px-2 py-2 text-sm text-foreground"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-xs">
                <span className="text-muted">支店名</span>
                <input
                  type="text"
                  value={branchName}
                  onChange={(e) => setBranchName(e.target.value)}
                  className="rounded-lg border border-border px-2 py-2 text-sm text-foreground"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-xs">
                <span className="text-muted">口座種別</span>
                <select
                  value={accountType}
                  onChange={(e) => setAccountType(e.target.value)}
                  className="rounded-lg border border-border px-2 py-2 text-sm text-foreground"
                >
                  <option value="">未選択</option>
                  <option value="普通">普通</option>
                  <option value="当座">当座</option>
                </select>
              </label>
              <label className="flex flex-col gap-0.5 text-xs">
                <span className="text-muted">口座番号</span>
                <input
                  type="text"
                  value={accountNumber}
                  onChange={(e) => setAccountNumber(e.target.value)}
                  className="rounded-lg border border-border px-2 py-2 text-sm text-foreground"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-xs">
                <span className="text-muted">口座名義</span>
                <input
                  type="text"
                  value={accountHolderName}
                  onChange={(e) => setAccountHolderName(e.target.value)}
                  className="rounded-lg border border-border px-2 py-2 text-sm text-foreground"
                />
              </label>
            </div>
            <button
              type="button"
              disabled={pending}
              onClick={() => submitBankInfo(data.membershipId)}
              className="mt-3 self-start rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
            >
              保存
            </button>
          </div>
        </div>
      ) : null}
      {reportDetailShiftId ? (
        <WorkReportDetailModal shiftId={reportDetailShiftId} onClose={() => setReportDetailShiftId(null)} onChanged={() => void refresh()} />
      ) : null}
    </div>
  );
}

const WAGE_TYPE_OPTIONS: { value: "HOURLY" | "DAILY" | "MONTHLY"; label: string }[] = [
  { value: "HOURLY", label: "時給" },
  { value: "DAILY", label: "日給" },
  { value: "MONTHLY", label: "月給" },
];

// 単価は上書きしない — 編集は新しいバージョンを開始日付きで積む。削除は
// 承認済みの実績シフトで一度も参照されていないものだけ可能（間違い登録の
// 取消し用）。既に使われた単価は削除できず、そのまま残しておく。
function StaffTaskRatesTab({
  userId,
  rates,
  clients,
  onChanged,
  baseContract,
  onEditBaseWage,
}: {
  userId: string;
  rates: StaffTaskRate[];
  clients: ClientOption[];
  onChanged: () => Promise<void>;
  baseContract: StaffMonthDetail["contracts"][number] | null;
  onEditBaseWage: (c: StaffMonthDetail["contracts"][number]) => void;
}) {
  const [pending, startTransition] = useTransition();
  const [baseHistoryOpen, setBaseHistoryOpen] = useState(false);
  const [unpricedOpen, setUnpricedOpen] = useState(false);
  const [amendingId, setAmendingId] = useState<string | null>(null);
  // 「変更」の画面：単価と一緒に、時間の丸め・残業も変えて、まとめて保存する
  const [amendRounding, setAmendRounding] = useState("inherit");
  const [amendOvertime, setAmendOvertime] = useState<OvertimeDraft>(() => overtimeDraft(null));
  const [amendError, setAmendError] = useState<string | null>(null);
  const [amendWageType, setAmendWageType] = useState<"HOURLY" | "DAILY" | "MONTHLY">("HOURLY");
  const [amendAmount, setAmendAmount] = useState("");
  const [amendHolidayAmount, setAmendHolidayAmount] = useState("");
  const [amendEffectiveFrom, setAmendEffectiveFrom] = useState(todayJst());
  const [deleteError, setDeleteError] = useState<{ id: string; message: string } | null>(null);
  const [deleteConfirmTarget, setDeleteConfirmTarget] = useState<StaffTaskRate | null>(null);
  // 「終了」：この日以降は契約書の基本給で計算する（再契約で前の単価を使わないときなど）
  const [endingRate, setEndingRate] = useState<StaffTaskRate | null>(null);
  const [endDate, setEndDate] = useState(todayJst());
  const [showNewForm, setShowNewForm] = useState(false);
  const [newTaskName, setNewTaskName] = useState("");
  const [newTaskCustom, setNewTaskCustom] = useState(false);
  const [newCompanyRelationshipId, setNewCompanyRelationshipId] = useState("");
  const [newWageType, setNewWageType] = useState<"HOURLY" | "DAILY" | "MONTHLY">("HOURLY");
  const [newAmount, setNewAmount] = useState("");
  const [newHolidayAmount, setNewHolidayAmount] = useState("");
  const [newEffectiveFrom, setNewEffectiveFrom] = useState(todayJst());
  // 追加する業務内容での承認済みの勤務日（開始日より前の分が基本給になるのを知らせる）
  const [newWorkDates, setNewWorkDates] = useState<{ key: string | null; dates: string[] }>({ key: null, dates: [] });
  // 履歴の開始日を直している行と、その日付・失敗した時の理由
  const [movingVersionId, setMovingVersionId] = useState<string | null>(null);
  const [movingVersionFrom, setMovingVersionFrom] = useState("");
  const [versionError, setVersionError] = useState<string | null>(null);
  // 取引先の業務内容にない名前の単価を、選んだ名前にそろえる
  const [alignChoice, setAlignChoice] = useState<Record<string, string>>({});
  const defaultWageType = baseContract?.wageType === "DAILY" ? "DAILY" : "HOURLY";

  // 勤務先ごとに単価へ登録されている業務内容（キーは勤務先のID、社内は ""）。追加の画面を開いた時に読み込む
  const [placementTaskNames, setPlacementTaskNames] = useState<Record<string, string[]> | null>(null);
  function openNewForm() {
    setShowNewForm(true);
    setNewTaskName("");
    setNewTaskCustom(false);
    // 勤務先は最初は未選択（勤務先 → 業務内容 → 単価 の順に選んでもらう）
    setNewCompanyRelationshipId(UNSELECTED_WORKPLACE);
    setPlacementTaskNames(null);
    listPlacementTaskNamesByWorkplaceAction()
      .then(setPlacementTaskNames)
      .catch(() => setPlacementTaskNames({}));
    setNewWageType(defaultWageType);
    setNewAmount("");
    setNewHolidayAmount("");
    setNewEffectiveFrom(todayJst());
  }

  const amendingRate = rates.find((r) => r.id === amendingId) ?? null;
  // 選んだ勤務先の単価に登録されている業務内容のうち、このスタッフにまだ単価が無いもの
  const registeredForWorkplace =
    placementTaskNames && newCompanyRelationshipId !== UNSELECTED_WORKPLACE ? (placementTaskNames[newCompanyRelationshipId] ?? []) : [];
  const newTaskOptions =
    placementTaskNames === null
      ? null
      : registeredForWorkplace.filter(
          // 単価の入っていない行（たたんである名前だけの行）しか無い業務内容は選べるようにする（選ぶとその行に単価が入る）
          (name) => !rates.some((r) => r.taskName === name && (r.companyRelationshipId ?? "") === newCompanyRelationshipId && !r.unpriced),
        );
  // 勤務先に無い業務内容（研修など）を、ここで新しく入れる時（取引先の単価にも単価未設定で登録される）
  const showNewTaskInput = newTaskCustom || (newTaskOptions !== null && newTaskOptions.length === 0);

  function startAmend(r: StaffTaskRate) {
    setAmendingId(r.id);
    // 今の単価と同じ種類を選んでおく（日給なのに時給で入れてしまわないように）
    setAmendWageType(r.currentWageType ?? defaultWageType);
    setMovingVersionId(null);
    setVersionError(null);
    setAmendAmount(r.currentAmount ? String(r.currentAmount) : "");
    setAmendHolidayAmount(r.currentHolidayAmount ? String(r.currentHolidayAmount) : "");
    setAmendEffectiveFrom(todayJst());
    setAmendRounding(initialRounding(r));
    setAmendOvertime(overtimeDraft(r.overtime ?? null));
    setAmendError(null);
  }

  function initialRounding(r: StaffTaskRate) {
    return r.rounding?.source === "CUSTOM"
      ? roundingValue("custom", r.rounding.minutes, r.rounding.mode)
      : r.rounding?.source === "CLIENT"
        ? "client"
        : "inherit";
  }

  // 「変更」の画面で、何を変えようとしているか（単価は金額・種類・開始日を変えた時だけ、開始日つきで新しい単価にする）
  function amendPlan(r: StaffTaskRate) {
    const amount = Number(amendAmount) || 0;
    const holiday = Number(amendHolidayAmount) || 0;
    const rateChanged =
      amount > 0 &&
      (amount !== (r.currentAmount ?? 0) || holiday !== (r.currentHolidayAmount ?? 0) || amendWageType !== r.currentWageType || amendEffectiveFrom !== todayJst());
    // 平日の金額を消したまま・土日祝だけ入れたままでは保存しない
    const rateValid = amount > 0 || (!r.currentAmount && holiday === 0);
    const wageType = rateChanged ? amendWageType : (r.currentWageType ?? null);
    const showRounding = wageType === "HOURLY";
    const showOvertime = wageType === "HOURLY" || wageType === "DAILY";
    const roundingChanged = showRounding && amendRounding !== initialRounding(r);
    const ot = overtimeFromDraft(amendOvertime, r.overtime ?? null);
    const overtimeChanged = showOvertime && ot.changed;
    const valid = rateValid && (!showOvertime || ot.valid);
    return { rateChanged, showRounding, showOvertime, roundingChanged, overtime: ot, overtimeChanged, valid, changed: rateChanged || roundingChanged || overtimeChanged };
  }

  function submitAmend(r: StaffTaskRate) {
    const plan = amendPlan(r);
    if (!plan.valid || !plan.changed) return;
    setAmendError(null);
    startTransition(async () => {
      try {
        if (plan.rateChanged) {
          await addStaffTaskRateVersionAction({
            staffUserId: userId,
            taskName: r.taskName,
            companyRelationshipId: r.companyRelationshipId ?? undefined,
            wageType: amendWageType,
            amount: Number(amendAmount),
            holidayAmount: Number(amendHolidayAmount) > 0 ? Number(amendHolidayAmount) : null,
            effectiveFrom: amendEffectiveFrom,
          });
        }
        if (plan.roundingChanged) await setStaffTaskRateRoundingAction(r.id, amendRounding);
        if (plan.overtimeChanged) await setStaffTaskRateOvertimeAction(r.id, plan.overtime.rule);
        setAmendingId(null);
        await onChanged();
      } catch {
        setAmendError("保存できませんでした。入力内容を確認してください。");
      }
    });
  }

  function submitDelete(r: StaffTaskRate) {
    setDeleteError(null);
    startTransition(async () => {
      try {
        await deleteStaffTaskRateAction(r.id);
        await onChanged();
      } catch {
        setDeleteError({ id: r.id, message: "この業務内容は給料計算の実績で使用されているため削除できません。" });
      }
    });
  }

  function submitEnd(r: StaffTaskRate) {
    startTransition(async () => {
      await endStaffTaskRateAction(r.id, endDate);
      setEndingRate(null);
      await onChanged();
    });
  }

  function moveVersion(r: StaffTaskRate, versionId: string, newFrom: string) {
    setVersionError(null);
    startTransition(async () => {
      const res = await moveStaffTaskRateVersionAction(r.id, versionId, newFrom);
      if (res.status === "error") {
        setVersionError(res.reason);
        return;
      }
      setMovingVersionId(null);
      await onChanged();
    });
  }

  function deleteVersion(r: StaffTaskRate, versionId: string, label: string) {
    if (!confirm(`履歴の「${label}」を消します。この期間は、ほかの履歴（無ければ基本給）で計算し直されます。よろしいですか？`)) return;
    setVersionError(null);
    startTransition(async () => {
      const res = await deleteStaffTaskRateVersionAction(r.id, versionId);
      if (res.status === "error") {
        setVersionError(res.reason);
        return;
      }
      await onChanged();
    });
  }

  function startFromEarliest(r: StaffTaskRate) {
    const earliest = r.workedBeforeStart?.earliest;
    if (!earliest) return;
    startTransition(async () => {
      await moveStaffTaskRateStartAction(r.id, earliest);
      await onChanged();
    });
  }

  // 勤務先と業務内容を選んだら、その業務内容での勤務日を読む（選び直した時は、読んだ時の組み合わせと違えば使わない）
  const newWorkKey =
    showNewForm && newCompanyRelationshipId !== UNSELECTED_WORKPLACE && newTaskName.trim()
      ? `${newCompanyRelationshipId}|${newTaskName.trim()}`
      : null;
  useEffect(() => {
    if (!newWorkKey) return;
    let cancelled = false;
    const [relId, task] = [newWorkKey.slice(0, newWorkKey.indexOf("|")), newWorkKey.slice(newWorkKey.indexOf("|") + 1)];
    listApprovedWorkDatesAction(userId, relId || null, task)
      .then((d) => {
        if (!cancelled) setNewWorkDates({ key: newWorkKey, dates: d });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [userId, newWorkKey]);
  const newWorkBefore = newWorkDates.key === newWorkKey ? newWorkDates.dates.filter((d) => d < newEffectiveFrom) : [];

  function submitNewTask() {
    if (!newTaskName.trim() || !newAmount || Number(newAmount) <= 0) return;
    startTransition(async () => {
      await addStaffTaskRateVersionAction({
        staffUserId: userId,
        taskName: newTaskName.trim(),
        companyRelationshipId: newCompanyRelationshipId && newCompanyRelationshipId !== UNSELECTED_WORKPLACE ? newCompanyRelationshipId : undefined,
        wageType: newWageType,
        amount: Number(newAmount),
        holidayAmount: Number(newHolidayAmount) > 0 ? Number(newHolidayAmount) : null,
        effectiveFrom: newEffectiveFrom,
      });
      setShowNewForm(false);
      setNewTaskName("");
      setNewCompanyRelationshipId("");
      setNewAmount("");
      setNewHolidayAmount("");
      setNewEffectiveFrom(todayJst());
      await onChanged();
    });
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted">未登録の業務内容は、雇用契約の基本単価で給与計算されます。</p>
        <button
          type="button"
          onClick={openNewForm}
          className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground"
        >
          ＋業務内容を追加
        </button>
      </div>
      <ul className="flex flex-col gap-2">
        {baseContract ? (
          <li className="rounded-lg border border-border bg-background/40 p-3 text-sm">
            <p className="font-medium">
              基本給・{baseContract.employmentTypeLabel} /{" "}
              <span className="text-muted">
                {WAGE_TYPE_LABEL[baseContract.wageType]}
                {baseContract.wageAmount}円
              </span>
            </p>
            <p className="mt-0.5 text-xs font-normal text-muted">（{baseContract.jobDescription}）</p>
            <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
              <button
                type="button"
                onClick={() => setBaseHistoryOpen((v) => !v)}
                className="text-muted hover:text-primary"
              >
                {baseHistoryOpen ? "▲ 履歴を閉じる" : `▼ 履歴（${baseContract.wageVersions.length}件）`}
              </button>
              <button type="button" onClick={() => onEditBaseWage(baseContract)} className="text-primary hover:underline">
                改定
              </button>
            </div>
            {baseHistoryOpen ? (
              <ul className="mt-2 flex flex-col text-xs text-muted">
                {baseContract.wageVersions.map((v) => (
                  <li key={v.id} className="flex items-center justify-between border-t border-border/50 py-1">
                    <span>{v.effectiveFrom} 〜</span>
                    <span>{v.label}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ) : null}
        {/* 依頼主ごとにまとめ、その下に業務内容を1行ずつ（業務内容・今の単価・丸め・残業と「変更」）。履歴・終了・削除は「変更」の中 */}
        {groupRatesByWorkplace(rates.filter((r) => !r.unpriced)).map((g) => (
          <li key={g.key} className="list-none rounded-lg border border-border p-3 text-sm" data-testid="staff-rate-group">
            <p className="mb-1 font-medium">{g.label}</p>
            <div className="flex flex-col divide-y divide-border/60">
              {g.rates.map((r) => (
                <div key={r.id} className="py-2" data-testid="staff-rate-card">
                  <div className="flex items-start justify-between gap-2">
                    <span className="min-w-0">
                      <span className="block truncate text-xs text-muted">{r.taskName}</span>
                      <span className="font-semibold">{r.currentLabel}</span>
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
                      ...(r.currentWageType === "HOURLY"
                        ? [
                            {
                              label: "丸め",
                              value: rateRoundingLabel(initialRounding(r), "会社の基本設定と同じ", r.companyRelationshipId ? `${r.workplaceLabel}の同じ業務内容と同じ` : undefined),
                              testId: "rate-rounding-row",
                            },
                          ]
                        : []),
                      ...(r.currentWageType === "HOURLY" || r.currentWageType === "DAILY"
                        ? [{ label: "残業", value: r.overtime ? overtimeLabel(r.overtime) : "なし", testId: "rate-overtime" }]
                        : []),
                    ]}
                  />
                  {r.alignTo ? (
                    // 取引先の業務内容と名前がずれていると、この単価は使われない（シフトは取引先の名前で入るため）
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-900" data-testid="staff-rate-align">
                      <span>{r.workplaceLabel}の業務内容にない名前です</span>
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() =>
                          startTransition(async () => {
                            await alignStaffRateNameAction(r.id, r.alignTo!);
                            await onChanged();
                          })
                        }
                        className="rounded-md border border-amber-700/40 bg-white px-2 py-0.5 font-semibold disabled:opacity-60"
                      >
                        →「{r.alignTo}」にそろえる
                      </button>
                      <AlignRateChange from={r} to={g.rates.find((x) => x.taskName === r.alignTo)} />
                    </div>
                  ) : r.companyRelationshipId && r.clientTaskNames && !r.clientTaskNames.includes(r.taskName) ? (
                    // 似た名前が無くても、取引先の業務内容から選んでそろえられるようにする（例：セルフポーター作業→作業）
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-900" data-testid="staff-rate-align-pick">
                      <span>{r.workplaceLabel}の業務内容にない名前です（シフトの業務内容と名前が違うと、この単価は使われません）</span>
                      {r.clientTaskNames.length > 0 ? (
                        <span className="flex items-center gap-1">
                          <select
                            value={alignChoice[r.id] ?? ""}
                            onChange={(e) => setAlignChoice((m) => ({ ...m, [r.id]: e.target.value }))}
                            className="rounded-md border border-amber-700/40 bg-white px-1.5 py-0.5"
                            aria-label="そろえる業務内容"
                          >
                            <option value="">業務内容を選ぶ</option>
                            {r.clientTaskNames.map((n) => (
                              <option key={n} value={n}>
                                {n}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={pending || !alignChoice[r.id]}
                            onClick={() =>
                              startTransition(async () => {
                                await alignStaffRateNameAction(r.id, alignChoice[r.id]);
                                await onChanged();
                              })
                            }
                            className="rounded-md border border-amber-700/40 bg-white px-2 py-0.5 font-semibold disabled:opacity-60"
                          >
                            にそろえる
                          </button>
                          <AlignRateChange from={r} to={g.rates.find((x) => x.taskName === alignChoice[r.id])} />
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                  {r.workedBeforeStart && r.workedBeforeStart.count > 0 ? (
                    <p className="mt-1 text-xs text-amber-800" data-testid="staff-rate-before-start">
                      開始日より前の勤務{r.workedBeforeStart.count}件は基本給で計算されています（「変更」で直せます）
                    </p>
                  ) : null}
                  {deleteError?.id === r.id ? <p className="mt-1 text-xs text-red-600">{deleteError.message}</p> : null}
                </div>
              ))}
            </div>
          </li>
        ))}
        {/* 単価が一度も入っていない行（以前シフトから自動で作られた名前だけの行）はたたんでおき、片付けられるようにする */}
        {rates.some((r) => r.unpriced) ? (
          <li className="text-xs" data-testid="unpriced-rates">
            <button type="button" onClick={() => setUnpricedOpen((v) => !v)} className="text-muted underline">
              {unpricedOpen ? "▲ 単価が決まっていない業務内容を閉じる" : `▼ 単価が決まっていない業務内容（${rates.filter((r) => r.unpriced).length}件）`}
            </button>
            {unpricedOpen ? (
              <div className="mt-1.5 flex flex-col gap-1">
                <p className="text-muted">単価が決まっていない業務内容です（今は基本給で仮に計算しています）。「基本給と同じにする」か「単価を入れる」で決めてください。</p>
                {groupRatesByWorkplace(rates.filter((r) => r.unpriced))
                  .flatMap((g) => g.rates)
                  .map((r) => (
                    <div key={r.id} className="flex items-center justify-between gap-2 rounded-md bg-background px-3 py-1.5">
                      <span className="min-w-0 truncate">
                        {r.workplaceLabel}・{r.taskName}
                      </span>
                      <span className="flex shrink-0 items-center gap-3">
                        <button
                          type="button"
                          disabled={pending}
                          onClick={() =>
                            startTransition(async () => {
                              await setFollowsBaseWageAction(userId, [{ taskName: r.taskName, companyRelationshipId: r.companyRelationshipId }]);
                              await onChanged();
                            })
                          }
                          className="text-primary underline"
                        >
                          基本給と同じにする
                        </button>
                        <button type="button" onClick={() => startAmend(r)} className="text-primary underline">
                          単価を入れる
                        </button>
                        <button type="button" disabled={pending} onClick={() => submitDelete(r)} className="text-muted hover:text-red-600">
                          削除
                        </button>
                      </span>
                    </div>
                  ))}
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    if (!confirm("単価が入っていない業務内容をすべて削除します。よろしいですか？")) return;
                    startTransition(async () => {
                      for (const r of rates.filter((x) => x.unpriced)) await deleteStaffTaskRateAction(r.id);
                      await onChanged();
                    });
                  }}
                  className="self-start text-muted underline hover:text-red-600"
                  data-testid="delete-all-unpriced"
                >
                  まとめて削除
                </button>
              </div>
            ) : null}
          </li>
        ) : null}
        {rates.length === 0 ? <p className="py-6 text-center text-sm text-muted">個別の単価は登録されていません。</p> : null}
      </ul>

      {deleteConfirmTarget ? (
        <ConfirmDialog
          message={`「${deleteConfirmTarget.workplaceLabel}（${deleteConfirmTarget.taskName}）」の単価を削除します。よろしいですか？`}
          confirmLabel="削除する"
          pending={pending}
          onConfirm={() => {
            submitDelete(deleteConfirmTarget);
            setDeleteConfirmTarget(null);
          }}
          onCancel={() => setDeleteConfirmTarget(null)}
        />
      ) : null}

      {endingRate ? (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4"
          onClick={(e) => {
            e.stopPropagation();
            setEndingRate(null);
          }}
        >
          <div
            role="dialog"
            aria-label="単価を終了"
            className="max-h-popup w-full overflow-y-auto max-w-sm rounded-2xl bg-white p-5 shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <h4 className="font-serif-jp text-base font-bold text-primary">
                単価を終了（{endingRate.taskName} ／ {endingRate.workplaceLabel}）
              </h4>
              <button type="button" onClick={() => setEndingRate(null)} aria-label="閉じる" className="text-muted hover:text-primary">
                ✕
              </button>
            </div>
            <p className="text-xs text-muted">
              この日以降の勤務は、契約書の基本給で計算します。それより前の分は今までの単価のままで、履歴も残ります。スタッフにはお知らせが届きます。
            </p>
            <label className="mt-3 flex flex-col gap-1 text-xs">
              <span className="text-muted">終了する日（この日から基本給）</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="rounded-lg border border-border px-2 py-2 text-sm text-foreground"
              />
            </label>
            <button
              type="button"
              disabled={pending || !endDate}
              onClick={() => submitEnd(endingRate)}
              className="mt-3 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
            >
              終了する
            </button>
          </div>
        </div>
      ) : null}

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
            <p className="mb-3 text-xs text-muted">{r.workplaceLabel}</p>
            <div className="flex flex-col gap-3">
            <RateSettingSection title="単価">
              <p className="mb-2 text-xs text-muted">
                今：<span className="font-semibold text-foreground">{r.currentLabel}</span>
              </p>
            <div className="flex flex-wrap items-end gap-2">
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
              <label className="flex flex-col gap-0.5 text-xs">
                <span className="text-muted">いつから</span>
                <input
                  type="date"
                  value={amendEffectiveFrom}
                  onChange={(e) => setAmendEffectiveFrom(e.target.value)}
                  className="rounded-lg border border-border px-2 py-2 text-sm text-foreground"
                />
              </label>
            </div>
            </RateSettingSection>
            {plan.showRounding ? (
              <RateSettingSection title="時間の丸め">
                <RoundingSelect
                  value={amendRounding}
                  inheritLabel="会社の基本設定と同じ"
                  clientLabel={r.companyRelationshipId ? `${r.workplaceLabel}の同じ業務内容と同じ` : undefined}
                  onChange={setAmendRounding}
                />
              </RateSettingSection>
            ) : null}
            {plan.showOvertime ? (
              <RateSettingSection title="残業">
                <OvertimeFields draft={amendOvertime} onChange={setAmendOvertime} employeeNote />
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
            {amendingRate.workedBeforeStart && amendingRate.workedBeforeStart.count > 0 && amendingRate.workedBeforeStart.earliest ? (
              <div className="mt-4 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900" data-testid="rate-before-start">
                <p>この単価の開始日より前の勤務{amendingRate.workedBeforeStart.count}件は、単価が使われず基本給で計算されています。</p>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => startFromEarliest(amendingRate)}
                  className="mt-1.5 rounded-md border border-amber-700/40 bg-white px-2 py-1 font-semibold disabled:opacity-60"
                >
                  最初の勤務日（{amendingRate.workedBeforeStart.earliest}）から使う
                </button>
              </div>
            ) : null}
            {/* これまでの単価（最初に登録したものも含めて全部）。間違えて入れた履歴は、開始日を直すか消せる */}
            <p className="mt-4 text-xs font-semibold text-muted">履歴</p>
            <ul className="mt-1 flex flex-col text-xs text-muted" data-testid="rate-history">
              {amendingRate.versions.map((v) => (
                <li key={v.id} className="border-t border-border/50 py-1.5" data-testid="rate-history-row">
                  <div className="flex items-center justify-between gap-2">
                    <span>{v.effectiveFrom} 〜</span>
                    <span className="text-foreground">{v.label}</span>
                  </div>
                  {movingVersionId === v.id ? (
                    <div className="mt-1 flex items-center gap-2">
                      <input
                        type="date"
                        value={movingVersionFrom}
                        onChange={(e) => setMovingVersionFrom(e.target.value)}
                        className="rounded-md border border-border px-2 py-1 text-xs text-foreground"
                        aria-label="新しい開始日"
                      />
                      <button
                        type="button"
                        disabled={pending || !movingVersionFrom}
                        onClick={() => moveVersion(amendingRate, v.id, movingVersionFrom)}
                        className="rounded-md bg-primary px-2 py-1 font-semibold text-primary-foreground disabled:opacity-60"
                      >
                        保存
                      </button>
                      <button type="button" onClick={() => setMovingVersionId(null)} className="underline">
                        やめる
                      </button>
                    </div>
                  ) : (
                    <div className="mt-0.5 flex justify-end gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          setMovingVersionId(v.id);
                          setMovingVersionFrom(v.effectiveFrom);
                          setVersionError(null);
                        }}
                        className="text-primary underline"
                      >
                        開始日を直す
                      </button>
                      {amendingRate.versions.length > 1 ? (
                        <button
                          type="button"
                          disabled={pending}
                          onClick={() => deleteVersion(amendingRate, v.id, `${v.effectiveFrom}〜 ${v.label}`)}
                          className="hover:text-red-600 disabled:opacity-60"
                        >
                          消す
                        </button>
                      ) : null}
                    </div>
                  )}
                </li>
              ))}
            </ul>
            {versionError ? <p className="mt-1 text-xs text-red-600">{versionError}</p> : null}
            <div className="mt-4 flex justify-end gap-4 border-t border-border pt-3 text-xs">
              {!amendingRate.ended ? (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    const r = amendingRate;
                    setAmendingId(null);
                    setEndDate(todayJst());
                    setEndingRate(r);
                  }}
                  className="text-muted hover:text-primary disabled:opacity-60"
                >
                  この単価を終了する
                </button>
              ) : null}
              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  const r = amendingRate;
                  setAmendingId(null);
                  setDeleteConfirmTarget(r);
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
              {/* ①勤務先 → ②その勤務先の単価に登録されている業務内容 → ③単価 の順 */}
              <label className="flex flex-col gap-0.5 text-xs">
                <span className="text-muted">勤務先</span>
                <select
                  value={newCompanyRelationshipId}
                  onChange={(e) => {
                    setNewCompanyRelationshipId(e.target.value);
                    setNewTaskName("");
                    setNewTaskCustom(false);
                  }}
                  className="rounded-lg border border-border px-2 py-2 text-sm text-foreground"
                  data-testid="new-rate-workplace"
                >
                  {newCompanyRelationshipId === UNSELECTED_WORKPLACE ? <option value={UNSELECTED_WORKPLACE}>勤務先を選んでください</option> : null}
                  <option value="">社内</option>
                  {clients.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              {newCompanyRelationshipId !== UNSELECTED_WORKPLACE ? (
                newTaskOptions === null ? (
                  <p className="text-xs text-muted">読み込み中…</p>
                ) : showNewTaskInput ? (
                  <label className="flex flex-col gap-0.5 text-xs">
                    <span className="text-muted">業務内容（新しく入れる）</span>
                    <input
                      type="text"
                      value={newTaskName}
                      onChange={(e) => setNewTaskName(e.target.value)}
                      placeholder="例：研修"
                      className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                      data-testid="new-rate-task-input"
                    />
                    <span className="text-muted" data-testid="new-rate-no-tasks">
                      {newCompanyRelationshipId ? "この勤務先の業務内容にも追加されます（取引先への請求の単価は、取引先の「単価」で入れてください）。" : "社内の業務内容として追加されます。"}
                    </span>
                    {newTaskOptions.length > 0 ? (
                      <button
                        type="button"
                        onClick={() => {
                          setNewTaskCustom(false);
                          setNewTaskName("");
                        }}
                        className="self-start text-primary underline"
                      >
                        ← 登録済みの業務内容から選ぶ
                      </button>
                    ) : null}
                  </label>
                ) : (
                  <label className="flex flex-col gap-0.5 text-xs">
                    <span className="text-muted">業務内容</span>
                    <select
                      value={newTaskName}
                      onChange={(e) => {
                        if (e.target.value === NEW_TASK_SENTINEL) {
                          setNewTaskCustom(true);
                          setNewTaskName("");
                        } else setNewTaskName(e.target.value);
                      }}
                      className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                      data-testid="new-rate-task"
                    >
                      <option value="">業務内容を選択</option>
                      {newTaskOptions.map((name) => (
                        <option key={name} value={name}>
                          {name}
                        </option>
                      ))}
                      <option value={NEW_TASK_SENTINEL}>＋ 新しい業務内容</option>
                    </select>
                  </label>
                )
              ) : null}
              <div className="flex flex-wrap items-end gap-2">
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
              {newWorkBefore.length > 0 ? (
                // 開始日より前の勤務は、この単価が使われず基本給で計算される
                <div className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900" data-testid="new-rate-before-start">
                  <p>開始日より前に、この業務内容の勤務が{newWorkBefore.length}件あります。その分は基本給で計算されます。</p>
                  <button
                    type="button"
                    onClick={() => setNewEffectiveFrom(newWorkBefore[0])}
                    className="mt-1.5 rounded-md border border-amber-700/40 bg-white px-2 py-1 font-semibold"
                  >
                    最初の勤務日（{newWorkBefore[0]}）からにする
                  </button>
                </div>
              ) : null}
              <button
                type="button"
                disabled={pending || !newTaskName.trim() || !newAmount || Number(newAmount) <= 0}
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

// このスタッフが出せるシフト希望の種類。押した時点で保存する
function AllowedRequestDesireSetting({ membershipId, initial }: { membershipId: string; initial: string }) {
  const [value, setValue] = useState(initial);
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  return (
    <div className="rounded-lg border border-border p-3 text-sm">
      <p className="mb-2 font-semibold">シフト希望の申請</p>
      <div className="grid grid-cols-3 gap-1.5" data-testid="allowed-request-desire">
        {ALLOWED_REQUEST_DESIRE_OPTIONS.map((o) => (
          <button
            key={o.value}
            type="button"
            disabled={pending}
            aria-pressed={value === o.value}
            onClick={() => {
              if (o.value === value) return;
              setValue(o.value);
              startTransition(async () => {
                await setStaffAllowedRequestDesireAction(membershipId, o.value);
                router.refresh();
              });
            }}
            className={`rounded-lg border px-2 py-2 text-xs font-semibold ${
              value === o.value ? "border-primary bg-primary text-primary-foreground" : "border-border bg-white text-foreground"
            }`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

// 「有給休暇を付与」の法定の目安（勤続年数と、記録にある勤務日数から）
function PaidLeaveStatutoryHint({ s }: { s: PaidLeaveSuggestionView }) {
  // 画面にはどの段か（週○日）だけ出し、日数の計算などの細かいことは「i」の中に書く
  const band =
    s.basis === "NORMAL"
      ? s.annualDays >= 217
        ? "週5日〜"
        : "週30時間以上"
      : s.annualDays >= 169
        ? "週4日"
        : s.annualDays >= 121
          ? "週3日"
          : s.annualDays >= 73
            ? "週2日"
            : s.annualDays >= 48
              ? "週1日"
              : "週1日未満（法定では付与の対象外）";
  return (
    <div className="rounded-lg border border-border px-3 py-2 text-xs" data-testid="paid-leave-statutory">
      <div className="flex items-center gap-1.5">
        <span className="font-semibold text-foreground">法定の目安：{s.days}日</span>
        <InfoPopupButton title="法定の目安">
          <div className="rounded-lg bg-muted/10 px-3 py-2" data-testid="paid-leave-statutory-detail">
            <p className="font-semibold text-foreground">この人の計算</p>
            <p className="mt-1">
              {s.periodLabel}の勤務 {s.workDays}日
            </p>
            {s.annualDays !== s.workDays ? (
              <p>
                最初の付与は6か月の日数で見るため、1年にすると約{s.annualDays}日 → {band}の段
              </p>
            ) : (
              <p>→ {band}の段</p>
            )}
            {s.basis === "NORMAL" && s.annualDays < 217 ? <p>（週平均 {s.weeklyHours}時間）</p> : null}
            {s.partialRecord ? <p className="mt-1">TeeRAに記録がある期間だけで計算しています。</p> : null}
          </div>
          <p className="mt-3">労働基準法で決まっている付与日数を、勤続年数と、TeeRAにある勤務の記録から出しています。</p>
          <p className="mt-2">付与日数は、勤続年数と1年の勤務日数（週の日数）で次のとおりです。表の小さい数字は1年の勤務日数です。週30時間以上働く人は、日数に関係なく「週5日〜」の列です。最初の付与は、入社からの6か月の勤務日数で判断します。</p>
          <PaidLeaveGrantTable />
          <p className="mt-2">出勤率が8割未満の時は付与しなくてよい決まりですが、休んだ理由は記録から分からないので、ここでは判断していません。日数はそのまま書き換えられます。</p>
        </InfoPopupButton>
      </div>
      <p className="mt-1 text-muted">
        勤続{s.service.replace(/^勤続/, "")}・{band}
      </p>
    </div>
  );
}

// 右端に✕がある入力欄（最初から入れてある値を、消して入れ直せると分かるように）。空の時は✕を出さない
function ClearableInput({
  type,
  value,
  onChange,
  placeholder,
  testId,
}: {
  type: "number" | "date";
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  testId?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className="relative">
      <input
        ref={ref}
        type={type}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        data-testid={testId}
        className="w-full rounded-lg border border-border py-2 pl-3 pr-10 text-sm"
      />
      {value ? (
        <button
          type="button"
          aria-label="消す"
          data-testid={testId ? `${testId}-clear` : undefined}
          onClick={(e) => {
            e.preventDefault();
            onChange("");
            ref.current?.focus();
          }}
          className="absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full bg-muted/20 text-xs font-bold text-muted hover:bg-muted/30 hover:text-primary"
        >
          ✕
        </button>
      ) : null}
    </div>
  );
}

// 付与日数（法定の表）。「法定の目安」の「i」に出す。スマホでも横にはみ出さないよう、
// 行を勤続年数、列を週の日数（1年の勤務日数）にする
const GRANT_COLUMNS = [
  { week: "週5日〜", range: "217〜", days: [10, 11, 12, 14, 16, 18, 20] },
  { week: "週4日", range: "169〜216", days: [7, 8, 9, 10, 12, 13, 15] },
  { week: "週3日", range: "121〜168", days: [5, 6, 6, 8, 9, 10, 11] },
  { week: "週2日", range: "73〜120", days: [3, 4, 4, 5, 6, 6, 7] },
  { week: "週1日", range: "48〜72", days: [1, 2, 2, 2, 3, 3, 3] },
];
const SERVICE_ROWS = ["6か月", "1年6か月", "2年6か月", "3年6か月", "4年6か月", "5年6か月", "6年6か月〜"];

function PaidLeaveGrantTable() {
  return (
    <table className="mt-2 w-full border-collapse text-[11px]" data-testid="paid-leave-proportional-table">
      <thead>
        <tr className="text-muted">
          <th className="border border-border px-1 py-1 text-left font-normal">勤続</th>
          {GRANT_COLUMNS.map((c) => (
            <th key={c.week} className="border border-border px-0.5 py-1 font-normal whitespace-nowrap">
              <span className="block font-semibold text-foreground">{c.week}</span>
              <span className="block text-[9px]">{c.range}</span>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {SERVICE_ROWS.map((label, i) => (
          <tr key={label}>
            <td className="border border-border px-1 py-1 whitespace-nowrap">{label}</td>
            {GRANT_COLUMNS.map((c) => (
              <td key={c.week} className="border border-border px-1 py-1 text-center">
                {c.days[i]}日
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// 「社内メモ」タブの一覧に、メモと混ぜて並べる「本人に送ったお知らせ」。メモ（本人には見えない）と見分けられるよう、
// 色付きの「お知らせ」のタグと枠の色を付け、既読・未読も出す
function SentNoticeCard({
  notice,
  defaultOpen,
  canEdit,
  onEdit,
}: {
  notice: SentNotice;
  defaultOpen: boolean;
  canEdit: boolean;
  onEdit: () => void;
}) {
  // 最初は閉じておき（タグ・タイトル・日付・既読だけ）、行を押すと内容と添付が開く（ダッシュボードの「お知らせ」と同じく矢印は付けない）。送った直後のものは開いて出す
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="rounded-lg border border-accent/60 bg-accent/5 text-sm" data-testid="sent-notice">
      <div className="flex items-center">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className={`flex min-w-0 flex-1 items-center justify-between gap-2 py-2.5 pl-3 text-left ${canEdit ? "pr-1" : "pr-3"}`}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="shrink-0 rounded bg-accent/25 px-1.5 py-0.5 text-[10px] font-semibold text-foreground">お知らせ</span>
          <span className="min-w-0 truncate font-semibold">{notice.title}</span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          <span className="text-[11px] text-muted">{notice.sentOn.slice(5).replace("-", "/")}</span>
          <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${notice.read ? "bg-muted/15 text-muted" : "bg-amber-50 text-amber-700"}`}>
            {notice.read ? "既読" : "未読"}
          </span>
        </span>
      </button>
      {canEdit ? (
        // ダッシュボードの「お知らせ」と同じ鉛筆。編集の画面の下から削除もできる
        <button
          type="button"
          onClick={onEdit}
          aria-label={`「${notice.title}」を編集`}
          className="mr-1.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted hover:bg-background hover:text-primary"
        >
          <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4" aria-hidden="true">
            <path d="M13.5 3.5l3 3L7 16H4v-3l9.5-9.5z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
          </svg>
        </button>
      ) : null}
      </div>
      {open ? (
        <div className="border-t border-accent/40 px-3 py-2.5" data-testid="sent-notice-detail">
          {notice.body ? <p className="whitespace-pre-wrap wrap-anywhere">{notice.body}</p> : null}
          <NoteAttachmentList attachments={notice.attachments} />
          <p className="mt-2 text-xs text-muted">
            {notice.sentOn} 本人に送信{notice.edited ? "（編集済み）" : ""}
          </p>
        </div>
      ) : null}
    </div>
  );
}

// 「＋お知らせを送る」：この人だけにお知らせを送る。ダッシュボードで宛先を「個別に選ぶ」にして送るお知らせと同じ
// （スタッフのお知らせに届き、プッシュ通知も届く）。画像・PDFも付けられる
// editing を渡すと編集の画面になる（ダッシュボードの鉛筆と同じ。スタッフのお知らせにも反映され「編集済み」と出る。下から削除もできる）
function SendNoticeModal({
  staffUserId,
  editing,
  onClose,
  onSent,
  onDelete,
}: {
  staffUserId: string;
  editing?: SentNotice;
  onClose: () => void;
  onSent: () => Promise<void> | void;
  onDelete?: () => void;
}) {
  const [title, setTitle] = useState(editing?.title ?? "");
  const [body, setBody] = useState(editing?.body ?? "");
  const [attachments, setAttachments] = useState<NoteAttachmentInput[]>(editing?.attachmentInputs ?? []);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function send() {
    setError(null);
    startTransition(async () => {
      try {
        if (editing?.announcementId) {
          await updateCompanyAnnouncementAction(editing.announcementId, { title, body, attachments });
        } else {
          await createCompanyAnnouncementAction({ title, body, audience: "INDIVIDUAL", teamIds: [], staffUserIds: [staffUserId], attachments });
        }
        await onSent();
        onClose();
      } catch {
        setError(editing ? "保存できませんでした。時間をおいてもう一度お試しください。" : "送れませんでした。時間をおいてもう一度お試しください。");
      }
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" onClick={onClose}>
      <div className="max-h-popup w-full max-w-sm overflow-y-auto rounded-2xl bg-white p-5 shadow-lg" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between">
          <h3 className="font-serif-jp text-lg font-bold text-primary">{editing ? "お知らせを編集" : "この人にお知らせを送る"}</h3>
          <button type="button" onClick={onClose} aria-label="閉じる" className="text-muted">
            ✕
          </button>
        </div>
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-xs">
            タイトル
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              data-testid="sent-notice-title"
              className="rounded-lg border border-border px-3 py-2 text-sm"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs">
            内容
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={4}
              data-testid="sent-notice-body"
              className="rounded-lg border border-border px-3 py-2 text-sm"
            />
          </label>
          <NoteAttachmentPicker value={attachments} onChange={setAttachments} onUploadingChange={setUploading} />
          <p className="text-xs text-muted">
            {editing
              ? editing.recipientCount > 1
                ? `一緒に送ったほかの${editing.recipientCount - 1}人のお知らせも直ります（通知は届きません）。`
                : "本人のお知らせも直り、「編集済み」と出ます（通知は届きません）。"
              : "メモと違い、本人のお知らせに届きます（通知も届きます）。"}
          </p>
          {error ? <p className="text-xs text-rose-700">{error}</p> : null}
          <button
            type="button"
            disabled={!title.trim() || pending || uploading}
            onClick={send}
            className="rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-60"
          >
            {editing ? "保存する" : "送る"}
          </button>
          {editing && onDelete ? (
            <button type="button" disabled={pending} onClick={onDelete} className="mt-1 w-full text-center text-sm text-red-600 disabled:opacity-60">
              このお知らせを削除する
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

// そろえる先にも単価があって金額が違う時、そちらの単価になることを知らせる
function AlignRateChange({ from, to }: { from: { currentLabel: string }; to?: { currentLabel: string; currentWageType?: string | null } }) {
  if (!to || !to.currentWageType || to.currentLabel === from.currentLabel) return null;
  return <span className="font-semibold">給料の単価が {to.currentLabel} になります</span>;
}
