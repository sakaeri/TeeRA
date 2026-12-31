"use client";

import { timeRangeLabel } from "@/lib/timeRangeLabel";
import { CancellationNote } from "@/components/company/CancellationNote";
import { buildWorkRequestColors } from "@/lib/requestNoteColors";

import { leadingBlankCount, orderedWeekdays, useMondayFirst } from "@/components/week/WeekStart";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { PdfLink } from "@/components/PdfLink";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { todayJst } from "@/lib/date";
import { holidayName } from "@/lib/holidays";
import { shortCompanyName } from "@/lib/shortCompanyName";
import { useMonthSwipe } from "@/lib/useMonthSwipe";
import { useSwipeNavigate } from "@/lib/useSwipeNavigate";
import { useClickOutside } from "@/lib/useClickOutside";
import {
  createAssignedShiftAction,
  getStaffUpcomingShiftDatesAction,
  createPublicRecruitmentAction,
  updateMaxEntriesAction,
  deleteRecruitmentAction,
  closeRecruitmentsAction,
  openRecruitmentToPublicAction,
  saveRecruitmentPublicDraftAction,
  assignStaffToRecruitmentAction,
  cancelShiftAction,
  listTransferTargetsAction,
  transferShiftAction,
  previewShiftCancellationAction,
  updateShiftTimeAction,
  bulkUpdateShiftTimesAction,
  addRecruitmentAnnouncementAction,
  deleteRecruitmentAnnouncementAction,
  dismissShiftRequestAction,
} from "@/app/company/calendar/actions";
import { registerPlacementTaskNameAction } from "@/app/company/contracts/actions";
import { WorkReportDetailModal } from "@/components/company/WorkReportDetailModal";
import { listAllowanceOptionsAction } from "@/app/company/allowanceActions";
import { useShowCancelled } from "@/components/calendar/useShowCancelled";
import { AllowancePicker, missingAmounts, selectionToItems, type AllowanceOption, type AllowanceSelection } from "@/components/AllowancePicker";

type ShiftRow = {
  id: string;
  date: string;
  staffUserId: string;
  staffName: string;
  startTime: string | null;
  endTime: string | null;
  isAllDay: boolean;
  isUndecided: boolean;
  source: string;
  clientName?: string;
  companyRelationshipId?: string | null;
  note?: string | null;
  createdVia?: string;
  publicRecruitmentId?: string | null;
  originLabel?: string; // source=INHOUSEのみ意味を持つ: 自社／配属：◯◯／公開募集
  approvalStatus: string | null; // 業務報告を提出済みの時だけ（未提出はnull）
  outcome?: string | null; // 提出済みの報告の種類: WORKED / ABSENT / CANCELLED_BY_EMPLOYER
  reportedTimeLabel?: string | null; // 出勤報告の実績時間（あれば予定時間の代わりに出す）
  cancelFeeAmount?: number; // 依頼主の取り消し（調整中・勤務先キャンセル）で記録したキャンセル料
  taskName?: string | null;
  status?: string; // "CONFIRMED" | "ON_HOLD"（依頼主の取り消しで調整中）
  ownShift?: boolean; // 自社名義のシフト（解除できるのはこれだけ）
  agencyName?: string; // 派遣会社が自社（依頼主）の現場に入れたシフトの派遣会社名（見る・時間を変えるだけ）
  // 依頼主の現場のシフトを、派遣会社が自分で入れた（派遣会社がアサイン、または派遣会社が代わりに出したオーダー経由）。
  // 依頼主が自分で入れた・自分のオーダーから決まったシフトとの見分け（揉めた時の記録）に使う
  enteredByAgency?: boolean;
  // 派遣会社から見て、依頼主が入れた自社スタッフのシフト（依頼主の直接アサイン・依頼主のオーダーから決まったもの）
  enteredByClient?: boolean;
};

type ShiftHistoryRow = {
  id: string;
  date: string;
  staffUserId: string;
  staffName: string;
  publicRecruitmentId: string | null;
  status: string; // "SUPERSEDED" | "CANCELLED" | "ON_HOLD"
  clientCancelled: boolean; // 依頼主の取り消し（アプリ・電話等）によるもの
  cancellationNote?: string | null; // キャンセルの記録があればメモ（null＝キャンセルではない）
  workplaceLabel: string; // 依頼主名 or 自社
  taskName: string | null;
  timeLabel: string | null; // 「別の枠に変更」で時間だけ変えた時だけ（何が変わったか分かるように）
  movedToLabel?: string | null; // 「別の枠に変更」の移動先（勤務先・業務内容、時間だけ変えた時は時間）
  changeLabel?: string | null; // 「別の枠に変更」で何が変わったか（時間変更／業務内容の変更／勤務先の変更）。無ければ状態の名前
  reasonLabel: string | null; // 取り消しの理由・キャンセル料
};

const SHIFT_HISTORY_LABEL: Record<string, string> = {
  SUPERSEDED: "別の枠に変更",
  CANCELLED: "キャンセル済み",
  ON_HOLD: "調整中",
  DELETED: "削除",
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

const OUTCOME_LABEL: Record<string, string> = {
  ABSENT: "欠勤",
  CANCELLED_BY_EMPLOYER: "勤務先キャンセル",
};

const CANCELLED_TAG_CLASS = "bg-gray-100 text-gray-500 line-through";

// スマホの月表示ではマスが狭いので、スタッフ名を空白を除いて5文字で切る
function shortStaffName(name: string) {
  return name.replace(/\s+/g, "").slice(0, 5);
}

// 月表示のスタッフ名タグ。状態は色で示し、欠勤・取消・調整中は名前の後ろにも書く。
// 色の濃さ＝まだ対応が残っているか：出勤時間が未定（連絡がまだ）は濃い緑で一番目立たせ、
// 時間が入ったら白地に緑の枠、勤務が終わって報告が出たら薄い緑で塗る。
// スタッフで絞り込み中の札：名前の代わりに勤務先（依頼主は短くした名前、自社は業務内容）と時間。
// マスが狭いので、ゴルフ場によくある「ゴルフクラブ」「カントリー倶楽部」などの後ろの部分も外して、
// 見分けに効く頭の部分だけにする（日付の詳細では正式な名前が見える）。
const WORKPLACE_SUFFIXES = [
  "カントリー倶楽部",
  "カンツリー倶楽部",
  "カントリークラブ",
  "カンツリークラブ",
  "ゴルフ倶楽部",
  "ゴルフクラブ",
  "ゴルフコース",
  "ゴルフリンクス",
  "ゴルフ場",
  "倶楽部",
  "クラブ",
  "CC",
];
function shortWorkplaceName(name: string) {
  const base = shortCompanyName(name).replace(/[（(].*$/, "");
  for (const suffix of WORKPLACE_SUFFIXES) {
    if (base.endsWith(suffix) && base.length > suffix.length) return base.slice(0, -suffix.length);
  }
  return base || name;
}
function shiftWorkplaceLabel(s: ShiftRow) {
  if (s.clientName) return shortWorkplaceName(s.clientName);
  return s.taskName || "自社";
}
// 時間が決まっている時だけ2行目に出す（未定は札の色で分かるので書かない）
function shiftTimeLabel(s: ShiftRow) {
  if (s.isUndecided || s.isAllDay || !s.startTime) return undefined;
  return `${s.startTime.replace(/^0/, "")}〜`;
}

function shiftTag(
  s: ShiftRow,
  todayStr: string,
  byWorkplace = false,
): { label: string; mobileLabel: string; subLabel?: string; subLabelClassName?: string; className: string } {
  const tag = (suffix: string, className: string) =>
    byWorkplace
      ? { label: `${shiftWorkplaceLabel(s)}${suffix}`, mobileLabel: `${shiftWorkplaceLabel(s)}${suffix}`, subLabel: shiftTimeLabel(s), className }
      : {
          label: `${s.staffName}${suffix}`,
          mobileLabel: `${shortStaffName(s.staffName)}${suffix}`,
          className,
        };
  if (s.status === "ON_HOLD") return tag("（調整中）", "bg-red-100 text-red-800");
  if (s.outcome === "ABSENT") return tag("（欠勤）", "bg-orange-100 text-orange-800");
  if (s.outcome === "CANCELLED_BY_EMPLOYER") return tag("（取消）", CANCELLED_TAG_CLASS);
  if (s.outcome === "WORKED") return tag("", "bg-emerald-100 text-emerald-900");
  // 過去日なのに業務報告が出ていない（報告漏れ）。スタッフで絞り込み中は、マスの赤枠（休み希望）と
  // 見間違えないよう、2行目に赤い文字で「未報告」と出す
  if (s.date < todayStr) {
    const t = tag("", "bg-white text-emerald-900 ring-1 ring-inset ring-red-400");
    return byWorkplace ? { ...t, subLabel: "未報告", subLabelClassName: "font-semibold text-red-600 opacity-100" } : t;
  }
  // 出勤時間がまだ入っていない（終日で作った古いシフトも時間なしとして同じ扱い）
  if (s.isUndecided || s.isAllDay) return tag("", "bg-emerald-700 text-white");
  return tag("", "bg-white text-emerald-900 ring-1 ring-inset ring-emerald-500");
}

// 1日のシフトの並び順（月表示のマスと日付の詳細で共通）：報告済み → 出勤時間が未定 →
// 調整中 → 時間が入ったもの（始まりの早い順）。同じグループの中は名前順。
function dayShiftGroup(s: ShiftRow) {
  if (s.outcome) return 0;
  if (s.status === "ON_HOLD") return 2;
  if (s.isUndecided || s.isAllDay) return 1;
  return 3;
}
function compareDayShifts(a: ShiftRow, b: ShiftRow) {
  const group = dayShiftGroup(a) - dayShiftGroup(b);
  if (group !== 0) return group;
  if (dayShiftGroup(a) === 3) {
    const time = (a.startTime ?? "").localeCompare(b.startTime ?? "");
    if (time !== 0) return time;
  }
  return a.staffName.localeCompare(b.staffName, "ja");
}

// 依頼主に取り消され、振り替えられずに休みになったシフト（同じ日に同じ
// スタッフの別のシフトがあれば振り替え済みなので出さない）。
function clientCancelledLeftOff(history: ShiftHistoryRow[], activeShifts: ShiftRow[]) {
  const activeStaff = new Set(activeShifts.map((s) => s.staffUserId));
  return history.filter((h) => h.status === "CANCELLED" && h.clientCancelled && !activeStaff.has(h.staffUserId));
}

type StaffOption = { id: string; name: string; viaAgencyRelationshipName?: string | null };
type AgencyStaffOption = { staffUserId: string; staffName: string; companyRelationshipId: string; agencyName: string };
type Team = { id: string; name: string; clientIds: string[]; staffIds: string[] };

type ShiftRequestRow = {
  id: string;
  staffUserId: string;
  staffName: string;
  desire: string;
  dates: string[];
  note: string | null;
  acknowledged?: boolean;
  usePaidLeave?: boolean;
};

type RecruitmentRow = {
  id: string;
  title: string;
  note: string | null;
  date: string;
  startTime: string | null;
  endTime: string | null;
  isUndecided: boolean;
  maxEntries: number;
  filled: number;
  lockedTee: number;
  status: string;
  visibility: string; // "ORDER" | "PUBLIC"
  hourlyWage: number | null;
  wageType: string | null;
  extraItems: { label: string; value: string }[];
  announcements: AnnouncementRow[];
  // 依頼主の代わりに出したオーダーなら、その依頼主の名前
  clientName?: string | null;
  teamId?: string | null;
};

// 募集を作った後に書き足した「追加のお知らせ」
type AnnouncementRow = { id: string; body: string; notified: boolean; createdAt: string };

type ClientRecruitmentRow = {
  id: string;
  clientCompanyName: string;
  title: string;
  date: string;
  startTime: string | null;
  endTime: string | null;
  maxEntries: number;
  filled: number;
  // 依頼主が書いた備考と、追加の項目（勤務地・持ち物など）
  note: string | null;
  extraItems: { label: string; value: string }[];
  announcements: AnnouncementRow[];
};

// 削除されたオーダー（日別詳細に履歴として残す）
type DeletedOrderRow = {
  id: string;
  date: string;
  title: string;
  clientCompanyName: string | null;
  timeLabel: string;
  maxEntries: number;
  deletedAt: string;
};

// mobileLabelはスマホ幅でだけ使う短い表示（スタッフ名を5文字で切ったもの）
// subLabel：2行目（スタッフで絞り込み中の時間）
type TagEntry = {
  kind: "solid";
  id: string;
  label: string;
  mobileLabel?: string;
  subLabel?: string;
  subLabelClassName?: string;
  className: string;
};

// シフト作成モーダルの業務内容ステップで使う、依頼主ごとの業務名の登録
// リスト。単価はここでは扱わない（単価は依頼主詳細で別途手動設定し、給与/
// 請求計算のたびにそちらを都度参照する）。
type TaskNameRow = {
  id: string;
  companyRelationshipId: string | null;
  taskName: string;
};

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

// dateStrを渡すと祝日も日曜と同じ赤にする
function weekdayColor(dow: number, dateStr?: string) {
  if (dow === 0 || (dateStr && holidayName(dateStr))) return "text-red-600";
  if (dow === 6) return "text-blue-600";
  return "text-foreground";
}

export function CalendarView({
  year: dataYear,
  month: dataMonth,
  selectedTeamId,
  shifts: allShifts,
  shiftHistory: allShiftHistory,
  staffOptions,
  teams,
  shiftRequests,
  recruitments,
  clientRecruitments,
  deletedOrders: allDeletedOrders = [],
  teeBalance,
  affordableMaxEntries,
  clients,
  agencies,
  agencyStaffOptions,
  agencyTaskNamesByRelationship,
  placementRates,
  selectedRelationshipId,
  selectedStaffId,
  initialSelectedDate,
  initialCreate,
  initialAssignRequestId,
  historyCutoff,
}: {
  year: number;
  month: number;
  selectedTeamId?: string;
  shifts: ShiftRow[];
  shiftHistory: ShiftHistoryRow[];
  staffOptions: StaffOption[];
  teams: Team[];
  shiftRequests: ShiftRequestRow[];
  recruitments: RecruitmentRow[];
  clientRecruitments: ClientRecruitmentRow[];
  deletedOrders?: DeletedOrderRow[];
  teeBalance: number;
  affordableMaxEntries: number;
  clients: { id: string; name: string; monthlyShiftCount?: number }[];
  agencies: { id: string; name: string; monthlyShiftCount?: number }[];
  agencyStaffOptions: AgencyStaffOption[];
  agencyTaskNamesByRelationship: Record<string, string[]>;
  placementRates: TaskNameRow[];
  selectedRelationshipId?: string;
  // スタッフで絞り込み中（そのスタッフのシフトと出勤・休み希望だけが渡ってくる）
  selectedStaffId?: string;
  companyName: string;
  initialSelectedDate?: string;
  initialCreate?: "shift" | "recruit";
  // 「未確定シフト」の「シフトを作る」から来た時の申請（そのスタッフ・その申請の日で開く）
  initialAssignRequestId?: string;
  historyCutoff?: { year: number; month: number } | null;
}) {
  const router = useRouter();
  // キャンセル済み・取消・変更前のシフトと削除した募集は、ふだんは出さない（切り替えで出す）。
  // 承認済みの「勤務先キャンセル」の報告も同じ扱い（承認前の報告はやることがあるので出す）
  const [showCancelled, toggleShowCancelled] = useShowCancelled();
  const shifts = useMemo(
    () => (showCancelled ? allShifts : allShifts.filter((s) => !(s.outcome === "CANCELLED_BY_EMPLOYER" && s.approvalStatus === "APPROVED"))),
    [allShifts, showCancelled],
  );
  const shiftHistory = showCancelled ? allShiftHistory : [];
  const deletedOrders = showCancelled ? allDeletedOrders : [];
  const [selectedDate, setSelectedDate] = useState<string | null>(initialSelectedDate ?? null);
  // 月をまたぐ日付ジャンプ（navigateToDate参照）は?date=付きでページ遷移
  // させるが、同じCalendarViewインスタンスが再利用され続ける限りuseStateの
  // 初期値は最初のマウント時にしか使われないため、initialSelectedDateが
  // 変わった時点でselectedDateを追従させる必要がある。useEffect内での
  // setStateはカスケード再レンダリングを招くため、Reactが推奨する
  // 「レンダー中に前回値と比較して調整する」パターンで行う。
  const [prevInitialSelectedDate, setPrevInitialSelectedDate] = useState(initialSelectedDate);
  if (initialSelectedDate !== prevInitialSelectedDate) {
    setPrevInitialSelectedDate(initialSelectedDate);
    if (initialSelectedDate) setSelectedDate(initialSelectedDate);
  }
  // 「シフトを作る」から来た時の申請（スタッフごとにまとめたカードからは、その人の複数の申請がカンマ区切りで来る）
  const initialAssignRequests = (initialAssignRequestId ?? "")
    .split(",")
    .map((id) => shiftRequests.find((r) => r.id === id && r.desire === "WORK"))
    .filter((r): r is ShiftRequestRow => Boolean(r));
  const initialAssignRequest = initialAssignRequests[0];
  const [showAssignForm, setShowAssignForm] = useState(initialCreate === "shift" || Boolean(initialAssignRequest));
  const [assignFormStaffUserId, setAssignFormStaffUserId] = useState<string | undefined>(initialAssignRequest?.staffUserId);
  // シフト希望の行の「シフト作成」から開いた時の、その希望（同じ申請で出した日に色を付ける）
  const [assignFormRequestId, setAssignFormRequestId] = useState<string | undefined>(
    initialAssignRequests.length > 0 ? initialAssignRequests.map((r) => r.id).join(",") : undefined,
  );
  // 「シフトを作る」から開いた時は、その申請の日を最初から全部選んでおく
  const [assignPreselectRequestDates, setAssignPreselectRequestDates] = useState(Boolean(initialAssignRequest));
  const [showRecruitForm, setShowRecruitForm] = useState(initialCreate === "recruit");
  // 「よく使う操作」から来た時の指定（?create=）は一度開いたら消す（再読み込みで
  // 何度も開かないように）
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.has("create") || url.searchParams.has("assignRequest")) {
      url.searchParams.delete("create");
      url.searchParams.delete("assignRequest");
      window.history.replaceState(null, "", url);
    }
  }, []);

  const [sharingImage, setSharingImage] = useState(false);
  const [showFilterSheet, setShowFilterSheet] = useState(false);
  const [showClosePanel, setShowClosePanel] = useState(false);
  const hasRecruitmentsToClose = openRecruitmentsToClose(recruitments).length > 0;
  const [showPdfMenu, setShowPdfMenu] = useState(false);
  const pdfMenuRef = useClickOutside<HTMLDivElement>(showPdfMenu, () => setShowPdfMenu(false));

  // 月送り（押した瞬間に次の月の枠を出す・指に合わせて動く・横スワイプ中は縦に動かない）
  const swipe = useMonthSwipe({
    year: dataYear,
    month: dataMonth,
    hrefFor: (y, m) =>
      `?y=${y}&m=${m}${selectedTeamId ? `&team=${selectedTeamId}` : selectedRelationshipId ? `&rel=${selectedRelationshipId}` : selectedStaffId ? `&staff=${selectedStaffId}` : ""}`,
    prevBlockedAt: historyCutoff ?? null,
  });
  const { year, month, containerRef: swipeContainerRef, style: swipeStyle, goToMonth, goToYearMonth } = swipe;

  const todayStr = todayJst();

  // 取引先を絞る: 選ばれたIDをそのままteam同様クエリパラメータに載せる
  // （絞り込みロジック自体はlistShiftsForMonth側で関係の向きを見て振り分け
  // る）。PDF/画像のタイトルでは、依頼主/派遣会社どちらか＋チーム名も
  // 合わせて出す — 名前だけだと「Aチーム？取引先？」と分からないため。
  const relationshipTypeLabel = selectedRelationshipId
    ? (clients.some((c) => c.id === selectedRelationshipId) ? "依頼主" : "派遣会社")
    : undefined;
  const relationshipName = selectedRelationshipId
    ? (clients.find((c) => c.id === selectedRelationshipId)?.name ??
      agencies.find((a) => a.id === selectedRelationshipId)?.name)
    : undefined;
  const teamName = selectedTeamId ? teams.find((t) => t.id === selectedTeamId)?.name : undefined;
  const staffFilterName = selectedStaffId ? staffOptions.find((s) => s.id === selectedStaffId)?.name : undefined;
  const filterLabel =
    [
      teamName,
      relationshipTypeLabel && relationshipName ? `${relationshipTypeLabel}：${relationshipName}` : null,
      staffFilterName ? `${staffFilterName}さん` : null,
    ]
      .filter(Boolean)
      .join("・") || undefined;

  function calendarUrl(overrides: { team?: string; rel?: string; staff?: string }) {
    const params = new URLSearchParams({ y: String(year), m: String(month) });
    const team = overrides.team !== undefined ? overrides.team : (selectedTeamId ?? "");
    const rel = overrides.rel !== undefined ? overrides.rel : (selectedRelationshipId ?? "");
    const staff = overrides.staff !== undefined ? overrides.staff : (selectedStaffId ?? "");
    if (team) params.set("team", team);
    if (rel) params.set("rel", rel);
    if (staff) params.set("staff", staff);
    return `?${params.toString()}`;
  }

  const filterQuery = selectedTeamId
    ? `&team=${selectedTeamId}`
    : selectedRelationshipId
      ? `&rel=${selectedRelationshipId}`
      : selectedStaffId
        ? `&staff=${selectedStaffId}`
        : "";

  // スタッフで絞り込み中は、その人の出勤希望（青枠）・休み希望（赤枠）を日付に出す。
  // 休み希望は「休み希望」の札（その札だけ赤枠）、休みで確定した日は「休み」の札。
  // 出勤希望の日にシフトを作った日は、希望はもう叶っているので枠を出さない（名前の札だけ）。
  const staffRequestDesireByDate = useMemo(() => {
    const map = new Map<string, "WORK" | "OFF" | "OFF_CONFIRMED" | "PAID" | "PAID_CONFIRMED">();
    if (!selectedStaffId) return map;
    const shiftDates = new Set(shifts.filter((s) => s.status !== "CANCELLED").map((s) => s.date));
    for (const r of shiftRequests) {
      for (const d of r.dates) {
        // 過ぎた日の希望はもう対応しようがないので出さない
        if (d < todayStr) continue;
        if (r.desire === "OFF") map.set(d, r.usePaidLeave ? (r.acknowledged ? "PAID_CONFIRMED" : "PAID") : r.acknowledged ? "OFF_CONFIRMED" : "OFF");
        else if (!shiftDates.has(d)) map.set(d, "WORK");
      }
    }
    return map;
  }, [selectedStaffId, shiftRequests, shifts, todayStr]);

  // 日別詳細モーダルの＜＞やシフト希望一覧からの日付ジャンプ先が今表示中の
  // 月の外だった場合、selectedDateを変えるだけだと今の月分しか取得して
  // いないshifts/shiftHistoryのままになり、実際にはシフトがあっても
  // 「この日のシフトはありません」と誤表示されてしまう。月をまたぐ場合は
  // ページ遷移でその月のデータを取得し直す（?date=で該当日を選択状態にして
  // 開き直す）。
  function navigateToDate(dateStr: string) {
    const [y, m] = dateStr.split("-").map(Number);
    if (y === year && m === month) {
      setSelectedDate(dateStr);
    } else {
      router.push(`?y=${y}&m=${m}&date=${dateStr}${filterQuery}`);
    }
  }

  // PDFと同じ表（シフト表・実績表）を画像にして共有する
  const pdfHref = (kind: "schedule" | "actual") =>
    `/api/calendar/pdf?y=${year}&m=${month}${selectedTeamId ? `&team=${selectedTeamId}` : ""}${selectedRelationshipId ? `&rel=${selectedRelationshipId}` : ""}${selectedStaffId ? `&staff=${selectedStaffId}` : ""}${kind === "actual" ? "&kind=actual" : ""}`;
  async function sharePdfAsImage(kind: "schedule" | "actual") {
    if (sharingImage) return;
    setShowPdfMenu(false);
    setSharingImage(true);
    try {
      const { pdfUrlToPngFiles, shareOrDownloadFiles } = await import("@/lib/pdfToImages");
      const files = await pdfUrlToPngFiles(pdfHref(kind), `${kind === "actual" ? "work-record" : "shift-table"}-${year}-${String(month).padStart(2, "0")}`);
      await shareOrDownloadFiles(files);
    } catch (error) {
      console.error("[sharePdfAsImage]", error);
      window.alert("画像にできませんでした。もう一度お試しください。");
    } finally {
      setSharingImage(false);
    }
  }

  const shiftsByDate = useMemo(() => {
    const map = new Map<string, ShiftRow[]>();
    for (const s of shifts) {
      if (!map.has(s.date)) map.set(s.date, []);
      map.get(s.date)!.push(s);
    }
    for (const list of map.values()) list.sort(compareDayShifts);
    return map;
  }, [shifts]);

  const mondayFirst = useMondayFirst();
  const cells = useMemo(() => {
    const startDow = leadingBlankCount(year, month, mondayFirst);
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const out: { dateStr: string | null; day: number | null }[] = [];
    for (let i = 0; i < startDow; i++) out.push({ dateStr: null, day: null });
    for (let d = 1; d <= daysInMonth; d++) {
      const dateStr = `${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      out.push({ dateStr, day: d });
    }
    return out;
  }, [year, month, mondayFirst]);

  const atHistoryCutoff = Boolean(historyCutoff && historyCutoff.year === year && historyCutoff.month === month);

  // モバイルでのスワイプによる月送り — 縦スクロールと誤検知しないよう、
  // 横移動が縦移動より明確に大きい場合のみ月を切り替える。無料プランの
  // 閲覧制限にかかっている月では、スワイプでも前月へは戻れないようにする。
  // 月によって5行/6行と変わっても月カード全体の縦幅は一定に保ち、その差は
  // 週の行の高さ側で吸収する（スタッフ画面のカレンダーと同じ方式）。
  const weeks = Math.max(1, Math.ceil(cells.length / 7));

  const selectedShifts = selectedDate ? shiftsByDate.get(selectedDate) ?? [] : [];

  // 業務内容の入力候補 — 過去に使われたタイトルを直近順に重複なく並べる
  // （recruitmentsはdate昇順で来るので反転するだけで近似的に「最近使った順」になる）。
  const recentTitles = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (let i = recruitments.length - 1; i >= 0 && out.length < 8; i--) {
      const t = recruitments[i].title.trim();
      if (t && !seen.has(t)) {
        seen.add(t);
        out.push(t);
      }
    }
    return out;
  }, [recruitments]);

  return (
    <div className="flex flex-1 flex-col sm:block">
      {/* 1列目：‹ 年月 › と、絞り込み・PDF・画像のアイコン */}
      <div className="order-2 mb-2 flex items-center justify-between gap-2 sm:order-1 sm:mb-4">
        <div className="flex min-w-0 items-center gap-1">
          <button
            type="button"
            onClick={() => goToMonth(-1)}
            disabled={atHistoryCutoff}
            aria-label={atHistoryCutoff ? "前の月（無料プランの閲覧範囲外）" : "前の月"}
            className="rounded-full p-2 text-muted hover:bg-background hover:text-primary disabled:text-border"
          >
            <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4">
              <path d="M12.5 15L7.5 10L12.5 5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button
            type="button"
            onClick={() => goToYearMonth(Number(todayStr.slice(0, 4)), Number(todayStr.slice(5, 7)))}
            aria-label={`${year}年${month}月（押すと今月へ）`}
            className="whitespace-nowrap rounded-lg px-1 py-1 font-serif-jp text-lg font-bold hover:bg-background"
          >
            {year}年{month}月
          </button>
          <button
            type="button"
            onClick={() => goToMonth(1)}
            aria-label="次の月"
            className="rounded-full p-2 text-muted hover:bg-background hover:text-primary"
          >
            <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4">
              <path d="M7.5 5L12.5 10L7.5 15" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={toggleShowCancelled}
            aria-pressed={showCancelled}
            aria-label={showCancelled ? "キャンセル済みを隠す" : "キャンセル済みも表示"}
            title={showCancelled ? "キャンセル済みを隠す" : "キャンセル済みも表示"}
            data-testid="toggle-show-cancelled"
            className={`flex h-9 w-9 shrink-0 items-center justify-center gap-1.5 rounded-lg lg:w-auto lg:px-3 ${
              showCancelled ? "bg-gray-600 text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200"
            }`}
          >
            <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4 shrink-0">
              <rect x="4" y="5" width="16" height="15" rx="2" stroke="currentColor" strokeWidth="1.8" />
              <path d="M4 9.5h16" stroke="currentColor" strokeWidth="1.8" />
              <path d="M9 13.5l6 4M15 13.5l-6 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
            <span className="hidden text-sm font-semibold lg:inline">{showCancelled ? "キャンセル済みを隠す" : "キャンセル済みも表示"}</span>
          </button>
          {hasRecruitmentsToClose ? (
            <button
              type="button"
              onClick={() => setShowClosePanel(true)}
              aria-label="募集を締め切る"
              title="募集を締め切る"
              className="flex h-9 w-9 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-amber-50 text-amber-700 hover:bg-amber-100 lg:w-auto lg:px-3"
            >
              <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4 shrink-0">
                <circle cx="12" cy="12" r="8" stroke="currentColor" strokeWidth="1.8" />
                <path d="M8 12h8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
              <span className="hidden text-sm font-semibold lg:inline">募集を締め切る</span>
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setShowFilterSheet(true)}
            aria-label="絞り込み"
            title="絞り込み"
            className={`flex h-9 w-9 shrink-0 items-center justify-center gap-1.5 rounded-lg lg:w-auto lg:px-3 ${
              filterLabel ? "bg-primary text-primary-foreground" : "bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
            }`}
          >
            <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4 shrink-0">
              <path d="M4 5h16l-6 7.5V19l-4-2v-4.5L4 5z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
            </svg>
            <span className="hidden text-sm font-semibold lg:inline">絞り込み</span>
          </button>
          {/* PDFと画像の共有は1つのボタンにまとめる（上部のボタンが多くなりすぎないように）。
              開くと「PDFで見る」「画像で共有」それぞれにシフト表（予定）と実績表（請求の内容）が並ぶ */}
          <div ref={pdfMenuRef} className="relative">
            <button
              type="button"
              disabled={sharingImage}
              onClick={() => setShowPdfMenu((v) => !v)}
              aria-label="PDF・画像"
              title="PDF・画像"
              aria-expanded={showPdfMenu}
              className="flex h-9 w-9 shrink-0 items-center justify-center gap-1.5 rounded-lg lg:w-auto lg:px-3 bg-sky-50 text-sky-700 hover:bg-sky-100 disabled:opacity-60"
            >
              <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4 shrink-0">
                <path d="M12 4v11" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                <path d="M8 8l4-4 4 4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M5 13v6a1 1 0 001 1h12a1 1 0 001-1v-6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span className="hidden text-sm font-semibold lg:inline">{sharingImage ? "作成中…" : "PDF・画像"}</span>
            </button>
            {showPdfMenu ? (
              <div
                className="absolute right-0 top-11 z-30 w-64 overflow-hidden rounded-xl border border-border bg-white text-sm shadow-lg"
                data-testid="export-menu"
              >
                <p className="bg-background px-4 py-1.5 text-xs font-semibold text-muted">PDFで見る</p>
                {(
                  [
                    ["schedule", "シフト表（予定）", "予定と、報告があれば実際の時間"],
                    ["actual", "実績表（請求の内容）", "請求した出勤とキャンセル料"],
                  ] as const
                ).map(([kind, label, sub]) => (
                  <PdfLink
                    key={kind}
                    href={pdfHref(kind)}
                    className="block border-b border-border/60 px-4 py-3 hover:bg-background"
                  >
                    <span className="block font-semibold text-primary">{label}</span>
                    <span className="block text-xs text-muted">{sub}</span>
                  </PdfLink>
                ))}
                <p className="bg-background px-4 py-1.5 text-xs font-semibold text-muted">画像で共有</p>
                {(
                  [
                    ["schedule", "シフト表（予定）"],
                    ["actual", "実績表（請求の内容）"],
                  ] as const
                ).map(([kind, label]) => (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => sharePdfAsImage(kind)}
                    aria-label={`${label}を画像で共有`}
                    className="block w-full border-b border-border/60 px-4 py-3 text-left last:border-b-0 hover:bg-background"
                  >
                    <span className="block font-semibold text-primary">{label}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {/* 絞り込み中は、何で絞っているかを出す（✕で全社に戻す） */}
      {filterLabel ? (
        <div className="order-2 mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 sm:order-1">
          {selectedStaffId ? (
            // 色の説明は1行に収める（スマホ幅でも折り返さない大きさ）
            <span
              className="order-last flex w-full items-center gap-2.5 whitespace-nowrap text-[10px] leading-none text-muted sm:gap-3 sm:text-[11px]"
              data-testid="staff-request-legend"
            >
              <span className="flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-sm ring-2 ring-inset ring-blue-400" />出勤希望
              </span>
            </span>
          ) : null}
          <span className="flex max-w-full items-center gap-1.5 rounded-full bg-primary/10 py-1 pl-3 pr-1 text-xs font-semibold text-primary">
            <span className="truncate" data-testid="calendar-filter-chip">
              {teamName ?? relationshipName ?? (staffFilterName ? `${staffFilterName}さん` : "")}
            </span>
            <button
              type="button"
              onClick={() => router.push(calendarUrl({ team: "", rel: "", staff: "" }))}
              aria-label="絞り込みを解除"
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full hover:bg-primary/15"
            >
              ✕
            </button>
          </span>
        </div>
      ) : null}

      {atHistoryCutoff ? (
        <div className="order-2 mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-accent/10 px-3 py-2 text-xs text-primary sm:order-1">
          <span>無料プランでは過去データの閲覧は直近3ヶ月までです。それ以前を見るにはプランのアップグレードが必要です。</span>
          <Link href="/company/wallet" className="shrink-0 font-semibold underline whitespace-nowrap">
            プランをアップグレードする
          </Link>
        </div>
      ) : null}

      <div className="order-1 sm:order-2">
      </div>

      <div className="order-3 flex flex-1 flex-col overflow-x-clip bg-white p-1.5 sm:block sm:rounded-2xl sm:p-4">
      <div ref={swipeContainerRef} className="flex flex-1 flex-col sm:contents" style={swipeStyle}>
      <div className="grid grid-cols-7 gap-0.5 sm:gap-1">
        {orderedWeekdays(mondayFirst).map(({ dow, label }) => (
          <div key={label} className={`py-1 text-center text-xs font-semibold ${weekdayColor(dow)}`}>
            {label}
          </div>
        ))}
      </div>
      <div
        className="grid flex-1 grid-cols-7 gap-0.5 sm:grid-rows-none sm:gap-1"
        style={{ gridTemplateRows: `repeat(${weeks}, minmax(0, 1fr))` }}
      >
        {cells.map((c, i) => {
          if (!c.dateStr) {
            return <div key={i} className="h-full sm:h-[116px] xl:h-[150px]" />;
          }
          const dow = new Date(c.dateStr + "T00:00:00Z").getUTCDay();
          const dayShifts = shiftsByDate.get(c.dateStr) ?? [];
          // 自社勤務・依頼主向け勤務のどちらも「こちらが作成/確定させたシフト」
          // という点で同じなので、緑のスタッフ名タグとして同じ枠内に表示する
          // （依頼主で絞り込みたい時はカレンダー上部の絞り込みを使う）。
          const confirmedShifts = dayShifts.filter((s) => s.source === "INHOUSE" || s.source === "CLIENT");
          const leftOffShifts = clientCancelledLeftOff(
            shiftHistory.filter((h) => h.date === c.dateStr),
            dayShifts,
          );
          // 依頼主の代わりに出したオーダー（clientNameあり）は、自社の募集ではなく「オーダー」として数える
          const dayRecruitments = recruitments.filter((r) => r.date === c.dateStr && r.status === "PUBLISHED");
          const recruitingCount = dayRecruitments.filter((r) => !r.clientName && r.filled < r.maxEntries).length;
          const proxyOrderCount = dayRecruitments.filter((r) => r.clientName && r.filled < r.maxEntries).length;
          // オーダー＝依頼主が出した募集（本アカウントで繋がっている依頼主が
          // 出した求人）。こちらが作成したシフトはオーダーには含めない。
          const dayClientOrders = clientRecruitments.filter((r) => r.date === c.dateStr && r.filled < r.maxEntries);
          const isToday = c.dateStr === todayStr;
          const isSelected = c.dateStr === selectedDate;
          // 過ぎた日の埋まらなかった募集・オーダーは、もう手を打てないので月の表には出さない（日を開けば見られる）
          const isPast = c.dateStr < todayStr;

          const recruitTag: TagEntry | null =
            !isPast && recruitingCount > 0
              ? { kind: "solid", id: "recruit", label: `募集${recruitingCount}件`, className: "bg-amber-100 text-amber-900" }
              : null;
          const orderCount = dayClientOrders.length + proxyOrderCount;
          const orderTag: TagEntry | null =
            !isPast && orderCount > 0
              ? { kind: "solid", id: "client-order", label: `オーダー${orderCount}`, className: "bg-sky-100 text-sky-900" }
              : null;

          // Fixed row budget of 6 total: 募集中・オーダー (1 row each, only
          // when there's something to show that day) — confirmed-shift
          // names get whatever's left, so a day with none of those can show
          // up to 6 names instead of being capped regardless. シフト希望
          // (休み・出勤希望とも)は月表示には出さず、下部の「シフト希望」欄
          // だけに出す。
          const reservedRows = (recruitTag ? 1 : 0) + (orderTag ? 1 : 0);
          const confirmedSlotBudget = 6 - reservedRows;
          const staffTags: TagEntry[] = [
            ...confirmedShifts.map((s) => ({ kind: "solid" as const, id: s.id, ...shiftTag(s, todayStr, Boolean(selectedStaffId)) })),
            // 依頼主取消で休みになったものは、稼働中のシフトの後ろに並べる
            ...leftOffShifts.map((h) =>
              selectedStaffId
                ? {
                    kind: "solid" as const,
                    id: h.id,
                    label: h.workplaceLabel === "自社" ? (h.taskName ?? "自社") : shortWorkplaceName(h.workplaceLabel),
                    mobileLabel: h.workplaceLabel === "自社" ? (h.taskName ?? "自社") : shortWorkplaceName(h.workplaceLabel),
                    subLabel: "取消",
                    className: CANCELLED_TAG_CLASS,
                  }
                : {
                    kind: "solid" as const,
                    id: h.id,
                    label: `${h.staffName}（取消）`,
                    mobileLabel: `${shortStaffName(h.staffName)}（取消）`,
                    className: CANCELLED_TAG_CLASS,
                  },
            ),
          ];
          const hasOverflow = staffTags.length > confirmedSlotBudget;

          const tagEntries: TagEntry[] = [
            ...(staffRequestDesireByDate.get(c.dateStr) === "OFF_CONFIRMED"
              ? [{ kind: "solid" as const, id: "off-confirmed", label: "休み", className: "bg-gray-200 text-gray-700" }]
              : []),
            // 有給休暇：確定は「有給」、まだ確認していないものは「有給希望」（休み希望と同じく赤枠）
            ...(staffRequestDesireByDate.get(c.dateStr) === "PAID_CONFIRMED"
              ? [{ kind: "solid" as const, id: "paid-confirmed", label: "有給", className: "bg-amber-100 text-amber-900" }]
              : []),
            ...(staffRequestDesireByDate.get(c.dateStr) === "PAID"
              ? [{ kind: "solid" as const, id: "paid-request", label: "有給希望", className: "bg-white text-red-600 ring-1 ring-inset ring-red-400" }]
              : []),
            // 休み希望（まだ確認していない）は、マスの枠ではなく「休み希望」の札（その札だけ赤枠）
            ...(staffRequestDesireByDate.get(c.dateStr) === "OFF"
              ? [{ kind: "solid" as const, id: "off-request", label: "休み希望", className: "bg-white text-red-600 ring-1 ring-inset ring-red-400" }]
              : []),
            ...staffTags.slice(0, confirmedSlotBudget),
            ...(recruitTag ? [recruitTag] : []),
            ...(orderTag ? [orderTag] : []),
          ];

          return (
            <button
              key={i}
              type="button"
              onClick={() => setSelectedDate(c.dateStr)}
              data-request-desire={staffRequestDesireByDate.get(c.dateStr) ?? undefined}
              className={`relative flex h-full flex-col items-stretch justify-start overflow-hidden rounded-lg rounded-tr-none px-0 py-1 text-left sm:h-[116px] sm:rounded-xl xl:h-[150px] sm:rounded-tr-none sm:p-1.5 ${
                isToday ? "bg-accent/25" : isSelected ? "bg-accent/10" : "hover:bg-background"
              } ${
                staffRequestDesireByDate.get(c.dateStr) === "WORK" ? "ring-2 ring-inset ring-blue-400" : ""
              }`}
            >
              <span
                title={holidayName(c.dateStr) ?? undefined}
                className={`block text-center text-[11px] font-semibold xl:text-sm ${weekdayColor(dow, c.dateStr)}`}
              >
                {c.day}
              </span>
              {hasOverflow ? (
                <span
                  title={`他${staffTags.length - confirmedSlotBudget}件`}
                  className="absolute right-0 top-0 h-0 w-0 border-r-[8px] border-b-[8px] border-r-accent border-b-transparent"
                />
              ) : null}
              <div className="mt-px flex flex-col gap-[2px] xl:gap-[3px]">
                {tagEntries.map((tag) => (
                  <span
                    key={tag.id}
                    className={`block w-full overflow-hidden text-clip whitespace-nowrap rounded text-center font-medium leading-tight xl:text-[11px] xl:tracking-normal ${
                      // スタッフで絞り込み中は1日1〜2件なので、詰め込まずにゆったり出す
                      tag.subLabel !== undefined || selectedStaffId
                        ? "px-0.5 py-1 text-[9px] tracking-tight sm:text-[10px]"
                        : "px-0 py-px text-[8px] tracking-tighter"
                    } ${tag.className}`}
                  >
                    {tag.mobileLabel ? (
                      <>
                        <span className="sm:hidden">{tag.mobileLabel}</span>
                        <span className="hidden sm:inline">{tag.label}</span>
                      </>
                    ) : (
                      tag.label
                    )}
                    {tag.subLabel ? (
                      <span className={`mt-0.5 block text-[8px] xl:text-[10px] ${tag.subLabelClassName ?? "font-normal opacity-80"}`}>
                        {tag.subLabel}
                      </span>
                    ) : null}
                  </span>
                ))}
              </div>
            </button>
          );
        })}
      </div>
      </div>
      </div>

      {showClosePanel ? (
        <CloseRecruitmentsModal
          allRecruitments={recruitments}
          teams={teams}
          year={year}
          month={month}
          onClose={() => setShowClosePanel(false)}
          onDone={() => setShowClosePanel(false)}
        />
      ) : null}

      {selectedDate ? (
        <DayDetailModal
          dateStr={selectedDate}
          shifts={selectedShifts}
          history={allShiftHistory.filter((h) => h.date === selectedDate)}
          showCancelled={showCancelled}
          recruitments={recruitments.filter((r) => r.date === selectedDate && r.status === "PUBLISHED")}
          allRecruitments={recruitments}
          teams={teams}
          clientOrders={clientRecruitments.filter((r) => r.date === selectedDate)}
          deletedOrders={deletedOrders.filter((r) => r.date === selectedDate)}
          staffOptions={staffOptions}
          requestedStaffUserIds={shiftRequests
            .filter((r) => r.desire === "WORK" && r.dates.includes(selectedDate))
            .map((r) => r.staffUserId)}
          affordableMaxEntries={affordableMaxEntries}
          // 過ぎた日のシフト希望は出さない（上の一覧と同じ。過去の日にはシフトを作れないため）
          dayShiftRequests={shiftRequests
            .filter((r) => r.desire === "WORK" && r.dates.includes(selectedDate) && selectedDate >= todayStr)
            .map((r) => ({ requestId: r.id, staffUserId: r.staffUserId, staffName: r.staffName, note: r.note }))}
          // その日に休み希望を出している人（表示だけ。過ぎた日は出さない）
          dayOffRequests={shiftRequests
            .filter((r) => r.desire === "OFF" && r.dates.includes(selectedDate) && selectedDate >= todayStr)
            .map((r) => ({ requestId: r.id, staffName: r.staffName, note: r.note, usePaidLeave: r.usePaidLeave }))}
          onNavigate={navigateToDate}
          onCreateShift={() => setShowAssignForm(true)}
          onCreateShiftForStaff={(staffUserId, requestId) => {
            setAssignFormStaffUserId(staffUserId);
            setAssignFormRequestId(requestId);
            setShowAssignForm(true);
          }}
          onClose={() => setSelectedDate(null)}
        />
      ) : null}

      {showFilterSheet ? (
        <CalendarFilterSheet
          teams={teams}
          staff={staffOptions}
          clients={clients}
          agencies={agencies}
          selectedValue={
            selectedTeamId
              ? `team:${selectedTeamId}`
              : selectedRelationshipId
                ? `rel:${selectedRelationshipId}`
                : selectedStaffId
                  ? `staff:${selectedStaffId}`
                  : ""
          }
          onSelect={(v) => {
            setShowFilterSheet(false);
            if (v.startsWith("team:")) router.push(calendarUrl({ team: v.slice(5), rel: "", staff: "" }));
            else if (v.startsWith("rel:")) router.push(calendarUrl({ team: "", rel: v.slice(4), staff: "" }));
            else if (v.startsWith("staff:")) router.push(calendarUrl({ team: "", rel: "", staff: v.slice(6) }));
            else router.push(calendarUrl({ team: "", rel: "", staff: "" }));
          }}
          onClose={() => setShowFilterSheet(false)}
        />
      ) : null}

      <FabMenu
        onCreateShift={() => setShowAssignForm(true)}
        onCreateRecruitment={() => setShowRecruitForm(true)}
      />

      {showAssignForm ? (
        <AssignShiftModal
          staffOptions={staffOptions}
          teams={teams}
          clients={clients}
          agencyStaffOptions={agencyStaffOptions}
          agencyTaskNamesByRelationship={agencyTaskNamesByRelationship}
          placementRates={placementRates}
          defaultDate={selectedDate ?? todayStr}
          defaultStaffUserId={assignFormStaffUserId}
          sourceRequests={(assignFormRequestId ?? "")
            .split(",")
            .map((id) => shiftRequests.find((r) => r.id === id))
            .filter((r): r is ShiftRequestRow => Boolean(r))}
          offRequests={shiftRequests.filter((r) => r.desire === "OFF")}
          workRequests={shiftRequests.filter((r) => r.desire === "WORK")}
          preselectRequestDates={assignPreselectRequestDates}
          onClose={() => {
            setShowAssignForm(false);
            setAssignFormStaffUserId(undefined);
            setAssignFormRequestId(undefined);
            setAssignPreselectRequestDates(false);
          }}
        />
      ) : null}

      {showRecruitForm ? (
        <RecruitmentFormModal
          teams={teams}
          clients={clients}
          placementRates={placementRates}
          defaultDate={selectedDate ?? todayStr}
          recentTitles={recentTitles}
          onClose={() => setShowRecruitForm(false)}
        />
      ) : null}

    </div>
  );
}

// PDF出力(CalendarPdfDocument)と同じ日別リスト構成 — スタッフ名／時間／
// 取引先（自社ならその旨）を、切り詰めなしで並べる。画像共有はこのDOMを
// キャプチャすることで、PDFと共有画像の「中身」を一致させる。
function FabMenu({
  onCreateShift,
  onCreateRecruitment,
}: {
  onCreateShift: () => void;
  onCreateRecruitment: () => void;
}) {
  const [open, setOpen] = useState(false);
  const menuRef = useClickOutside<HTMLDivElement>(open, () => setOpen(false));

  return (
    <div ref={menuRef} className="fixed bottom-8 right-8 z-10 flex flex-col items-end gap-2">
      {open ? (
        <div className="mb-1 w-48 overflow-hidden rounded-xl border border-border bg-white shadow-lg">
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onCreateShift();
            }}
            className="flex w-full items-center gap-2 px-4 py-3 text-left text-sm hover:bg-background"
          >
            <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4 shrink-0 text-primary">
              <rect x="3" y="5" width="18" height="16" rx="2" stroke="currentColor" strokeWidth="1.8" />
              <path d="M3 9h18" stroke="currentColor" strokeWidth="1.8" />
              <path d="M8 3v4M16 3v4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
            シフトを作成
          </button>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onCreateRecruitment();
            }}
            className="flex w-full items-center gap-2 border-t border-border px-4 py-3 text-left text-sm hover:bg-background"
          >
            <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4 shrink-0 text-primary">
              <path
                d="M3 10v4a1 1 0 001 1h2l3 4V5L6 9H4a1 1 0 00-1 1z"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinejoin="round"
              />
              <path d="M11 6.5l7-3v17l-7-3" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
              <path d="M7 15v2.5a1.5 1.5 0 003 0V16" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
            募集を作成
          </button>
        </div>
      ) : null}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex h-14 w-14 items-center justify-center rounded-full bg-primary text-2xl text-primary-foreground shadow-lg"
      >
        {open ? "✕" : "＋"}
      </button>
    </div>
  );
}

function DayDetailModal({
  allRecruitments,
  teams,
  dateStr,
  shifts,
  history,
  showCancelled,
  recruitments,
  clientOrders,
  deletedOrders,
  staffOptions,
  requestedStaffUserIds,
  affordableMaxEntries,
  dayShiftRequests,
  dayOffRequests = [],
  onNavigate,
  onCreateShift,
  onCreateShiftForStaff,
  onClose,
}: {
  dateStr: string;
  shifts: ShiftRow[];
  history: ShiftHistoryRow[];
  showCancelled: boolean;
  recruitments: RecruitmentRow[];
  allRecruitments: RecruitmentRow[];
  teams: Team[];
  clientOrders: ClientRecruitmentRow[];
  deletedOrders: DeletedOrderRow[];
  staffOptions: StaffOption[];
  requestedStaffUserIds: string[];
  affordableMaxEntries: number;
  dayShiftRequests: { requestId: string; staffUserId: string; staffName: string; note: string | null }[];
  dayOffRequests?: { requestId: string; staffName: string; note: string | null; usePaidLeave?: boolean }[];
  onNavigate: (dateStr: string) => void;
  onCreateShift: () => void;
  onCreateShiftForStaff: (staffUserId: string, requestId?: string) => void;
  onClose: () => void;
}) {
  const [selectedTab, setTab] = useState<"shifts" | "client" | "recruit">("shifts");
  // 削除された募集・オーダーは、それぞれのタブ（募集一覧・オーダー）の下に履歴として出す
  // （シフトの変更履歴とは混ぜない）。削除した分しか無い日も、そのタブは出しておく
  const deletedOwn = deletedOrders.filter((o) => !o.clientCompanyName);
  const deletedClient = deletedOrders.filter((o) => o.clientCompanyName);
  // 依頼主の代わりに出したオーダーは「募集一覧」ではなく「オーダー」タブに出す（編集などは自社の募集と同じくできる）
  const ownRecruitments = recruitments.filter((r) => !r.clientName);
  const proxyOrders = recruitments.filter((r) => r.clientName);
  const showRecruitTab = ownRecruitments.length > 0 || deletedOwn.length > 0;
  const showClientTab = clientOrders.length > 0 || proxyOrders.length > 0 || deletedClient.length > 0;
  // 開いていたタブが出なくなったらスタッフシフトに戻す
  const tab =
    (selectedTab === "recruit" && !showRecruitTab) || (selectedTab === "client" && !showClientTab) ? "shifts" : selectedTab;
  const [editingRecruitmentId, setEditingRecruitmentId] = useState<string | null>(null);
  const isPastDay = dateStr < todayJst();
  // 変更履歴は「キャンセル済みも表示」に関係なくいつも出す（取り消した事が分かるように）。
  // 取り消されて休みになった人の行は、キャンセル済みを出している時だけ
  const leftOffShifts = showCancelled ? clientCancelledLeftOff(history, shifts) : [];
  const [reportDetailShiftId, setReportDetailShiftId] = useState<string | null>(null);
  const [bulkTimeOpen, setBulkTimeOpen] = useState(false);
  const remaining = ownRecruitments.reduce((sum, r) => sum + Math.max(r.maxEntries - r.filled, 0), 0);

  const date = new Date(dateStr + "T00:00:00Z");
  const weekdayLabel = WEEKDAYS[date.getUTCDay()];
  const holiday = holidayName(dateStr);
  const dateLabel = `${date.getUTCMonth() + 1}月${date.getUTCDate()}日（${weekdayLabel}${holiday ? `・${holiday}` : ""}）`;

  function shift(days: number) {
    const d = new Date(dateStr + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + days);
    onNavigate(d.toISOString().slice(0, 10));
  }
  // 横スワイプでも前後の日に送る（左にスワイプで次の日）
  const { containerRef: daySwipeRef, style: daySwipeStyle } = useSwipeNavigate((direction) => shift(direction));

  return (
    <div
      className="fixed inset-0 z-20 flex items-center justify-center bg-black/30 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={daySwipeRef}
        style={daySwipeStyle}
        className="max-h-popup w-full max-w-3xl overflow-y-auto rounded-2xl bg-white p-4 shadow-lg sm:p-6"
        data-testid="day-detail-popup"
      >
        {/* 1行目は日付と✕（✕はいつも右上）。「＋シフト」は下のタブの行の右端に固定 */}
        <div className="mb-4 flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => shift(-1)}
              aria-label="前の日"
              className="flex h-9 w-9 items-center justify-center rounded-full text-muted hover:bg-background hover:text-primary"
            >
              <svg viewBox="0 0 20 20" fill="none" className="h-5 w-5">
                <path d="M12.5 15L7.5 10L12.5 5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            <span className="font-serif-jp text-lg font-bold">{dateLabel}</span>
            <button
              type="button"
              onClick={() => shift(1)}
              aria-label="次の日"
              className="flex h-9 w-9 items-center justify-center rounded-full text-muted hover:bg-background hover:text-primary"
            >
              <svg viewBox="0 0 20 20" fill="none" className="h-5 w-5">
                <path d="M7.5 5L12.5 10L7.5 15" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
          <button type="button" onClick={onClose} aria-label="閉じる" className="flex h-9 shrink-0 items-center text-muted">
            ✕
          </button>
        </div>

        <div className="mb-4 flex items-center gap-2 border-b border-border text-sm">
          {/* タブが多い日は横にスクロール（「＋シフト」は右端に残す）。ここから始めた横の動きは日送りにしない */}
          <div className="flex min-w-0 gap-4 overflow-x-auto whitespace-nowrap" data-no-swipe>
          <button
            type="button"
            onClick={() => setTab("shifts")}
            className={`border-b-2 px-1 py-2 font-semibold ${tab === "shifts" ? "border-accent text-primary" : "border-transparent text-muted"}`}
          >
            スタッフシフト
          </button>
          {showClientTab ? (
            <button
              type="button"
              onClick={() => setTab("client")}
              className={`border-b-2 px-1 py-2 font-semibold ${tab === "client" ? "border-accent text-primary" : "border-transparent text-muted"}`}
            >
              オーダー
            </button>
          ) : null}
          {showRecruitTab ? (
            <button
              type="button"
              onClick={() => setTab("recruit")}
              className={`flex items-center gap-2 border-b-2 px-1 py-2 font-semibold ${tab === "recruit" ? "border-accent text-primary" : "border-transparent text-muted"}`}
            >
              募集一覧
              {!isPastDay && remaining > 0 ? (
                <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800">残り{remaining}名</span>
              ) : null}
            </button>
          ) : null}
          </div>
          {!isPastDay ? (
            <button
              type="button"
              onClick={onCreateShift}
              className="mb-1 ml-auto shrink-0 whitespace-nowrap rounded-lg border border-primary px-3 py-1.5 text-xs font-semibold text-primary"
            >
              <span className="sm:hidden">＋シフト</span>
              <span className="hidden sm:inline">＋シフトを作成</span>
            </button>
          ) : null}
        </div>

        {tab === "shifts" ? (
          <>
          {dayShiftRequests.length > 0 ? (
            <ul className="mb-3 flex flex-col gap-2 text-sm">
              {dayShiftRequests.map((row) => (
                <li
                  key={row.requestId}
                  className="flex flex-col gap-2 rounded-xl bg-orange-50/50 px-3.5 py-2.5 ring-1 ring-orange-200/70 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <span className="font-medium">{row.staffName}さん</span>
                    {/* 長いメモでも枠からはみ出さないよう、名前の下に折り返して全部出す */}
                    {row.note ? (
                      <p className="mt-1 whitespace-pre-wrap break-words text-xs text-muted">メモ: {row.note}</p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <OrderAssignDropdown
                      orders={clientOrders.filter((o) => o.filled < o.maxEntries)}
                      staffUserId={row.staffUserId}
                      staffName={row.staffName}
                    />
                    <button
                      type="button"
                      onClick={() => onCreateShiftForStaff(row.staffUserId, row.requestId)}
                      className="rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary hover:bg-primary/15"
                    >
                      シフト作成
                    </button>
                    <DismissShiftRequestButton requestId={row.requestId} date={dateStr} staffName={row.staffName} />
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
          {dayOffRequests.length > 0 ? (
            <div className="mb-3 rounded-xl bg-red-50/60 px-3.5 py-2.5 text-sm ring-1 ring-red-200/70" data-testid="day-off-requests">
              <p className="mb-1 text-xs font-semibold text-red-700">休み希望</p>
              <ul className="flex flex-col gap-1">
                {dayOffRequests.map((row) => (
                  <li key={row.requestId}>
                    <span className="font-medium">{row.staffName}さん</span>
                    {row.usePaidLeave ? <span className="ml-1.5 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">有給</span> : null}
                    {row.note ? <p className="whitespace-pre-wrap break-words text-xs text-muted">備考: {row.note}</p> : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {shifts.filter((s) => canEditShiftTime(s, isPastDay)).length >= 2 ? (
            <button
              type="button"
              onClick={() => setBulkTimeOpen(true)}
              className="mb-2 flex w-full items-center justify-center gap-1.5 rounded-lg border border-primary px-3 py-2 text-sm font-semibold text-primary hover:bg-primary/5"
            >
              <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4" aria-hidden="true">
                <circle cx="10" cy="10" r="7" stroke="currentColor" strokeWidth="1.6" />
                <path d="M10 6v4l2.5 2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
              出勤時間をまとめて入力
            </button>
          ) : null}
          {bulkTimeOpen ? (
            <BulkShiftTimeModal
              dateLabel={dateLabel}
              shifts={shifts.filter((s) => canEditShiftTime(s, isPastDay))}
              onClose={() => setBulkTimeOpen(false)}
            />
          ) : null}
          {shifts.length === 0 && leftOffShifts.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted">この日のシフトはありません。</p>
          ) : (
            <ul className="flex flex-col gap-1 text-sm">
              {shifts.map((s) => {
                const workplaceLabel = s.agencyName
                  ? `派遣：${s.agencyName}`
                  : s.source === "CLIENT"
                    ? (s.clientName ?? "依頼主")
                    : (s.originLabel ?? "自社");
                return (
                  <li
                    key={s.id}
                    className="flex flex-col gap-1.5 border-b border-border/50 py-2.5 last:border-b-0 sm:grid sm:grid-cols-[1fr_120px_80px_auto] sm:items-center sm:gap-2"
                  >
                    {/* タップで業務報告の詳細（差戻し理由・経緯など）を開く */}
                    <button
                      type="button"
                      onClick={() => setReportDetailShiftId(s.id)}
                      className="min-w-0 rounded-md text-left hover:bg-background"
                    >
                      {/* 1行目：名前と、相手の会社が入れたシフトかどうか（揉めた時の記録） */}
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate font-semibold underline decoration-border underline-offset-2">{s.staffName}</span>
                        {s.enteredByAgency || s.enteredByClient ? (
                          <span
                            title={
                              s.enteredByAgency
                                ? `作成：${s.agencyName}（派遣会社が入力）`
                                : `作成：${s.clientName ?? "依頼主"}（依頼主が入力）`
                            }
                            className="shrink-0 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-900"
                          >
                            {s.enteredByAgency ? "派遣会社が入力" : "依頼主が入力"}
                          </span>
                        ) : null}
                      </span>
                      {/* 2行目：勤務先・業務内容（スマホでは途中で切らずに折り返す） */}
                      <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted">
                        <span
                          title={workplaceLabel}
                          className={`max-w-full truncate rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                            s.agencyName
                              ? "bg-violet-100 text-violet-800"
                              : s.source === "CLIENT"
                                ? "bg-sky-100 text-sky-800"
                                : "bg-emerald-100 text-emerald-800"
                          }`}
                        >
                          {workplaceLabel}
                        </span>
                        {s.taskName ? <span>{s.taskName}</span> : null}
                        {/* メモが業務内容と同じ（オーダーのタイトルが入っているだけ）なら重ねて出さない */}
                        {s.note && s.note !== s.taskName ? <span>（{s.note}）</span> : null}
                        {s.cancelFeeAmount ? (
                          <span className="shrink-0 font-semibold text-orange-700">キャンセル料 {s.cancelFeeAmount.toLocaleString()}円</span>
                        ) : null}
                      </span>
                    </button>
                    <div className="flex items-center justify-between gap-2 sm:contents">
                      {canEditShiftTime(s, isPastDay) ? (
                        // 報告前なら、時間をタップして出勤時間を入力・変更できる（スタッフに通知）
                        <EditShiftTimeButton shift={s} />
                      ) : (
                        <span className={s.outcome && s.outcome !== "WORKED" ? "font-semibold text-orange-700" : "text-muted"}>
                          {/* 報告が出たら報告の内容（実績時間・欠勤・キャンセル）を出す */}
                          {s.outcome && s.outcome !== "WORKED"
                            ? OUTCOME_LABEL[s.outcome]
                            : s.reportedTimeLabel
                              ? s.reportedTimeLabel
                              : plannedTimeLabel(s)}
                        </span>
                      )}
                      <div className="flex shrink-0 items-center gap-2 sm:contents">
                      {s.status === "ON_HOLD" ? (
                        <span className="w-fit rounded-md bg-red-100 px-2 py-1 text-xs font-semibold text-red-800">
                          依頼主取消・調整中
                        </span>
                      ) : s.approvalStatus ? (
                        <span className={`w-fit rounded-md px-2 py-1 text-xs font-semibold ${APPROVAL_PILL[s.approvalStatus] ?? "bg-gray-100 text-gray-700"}`}>
                          {APPROVAL_LABEL[s.approvalStatus] ?? s.approvalStatus}
                        </span>
                      ) : isPastDay ? (
                        <span className="w-fit rounded-md bg-red-50 px-2 py-1 text-xs font-semibold text-red-700">未提出</span>
                      ) : (
                        <span className="w-fit rounded-md bg-gray-100 px-2 py-1 text-xs font-semibold text-gray-600">未報告</span>
                      )}
                      {/* 派遣会社名義のシフトは派遣会社が解除する（依頼主からは消せない） */}
                      {isPastDay ? null : s.ownShift ? (
                        <CancelShiftButton shiftId={s.id} staffName={s.staffName} />
                      ) : (
                        <span className="text-[11px] text-muted">解除は派遣会社へ</span>
                      )}
                      </div>
                    </div>
                  </li>
                );
              })}
              {/* 依頼主に取り消され、振り替えられずに休みになったシフト */}
              {leftOffShifts.map((h) => (
                <li
                  key={h.id}
                  className="flex flex-col gap-1.5 border-b border-border/50 py-2.5 text-gray-500 last:border-b-0 sm:grid sm:grid-cols-[1fr_auto] sm:items-center sm:gap-2"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-semibold line-through">{h.staffName}</span>
                    <span className="flex items-center gap-1.5 text-xs">
                      <span className="max-w-[220px] truncate rounded-full bg-gray-100 px-1.5 py-0.5 text-[10px] font-medium">
                        {h.workplaceLabel}
                      </span>
                      {h.taskName ? <span className="truncate">{h.taskName}</span> : null}
                    </span>
                  </span>
                  <span className="w-fit rounded-md bg-gray-100 px-2 py-1 text-xs font-semibold text-gray-600">
                    {h.reasonLabel ? `${h.reasonLabel}（休み）` : "依頼主取消（休み）"}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <ShiftHistorySection history={history} />
          {reportDetailShiftId ? (
            <WorkReportDetailModal shiftId={reportDetailShiftId} onClose={() => setReportDetailShiftId(null)} />
          ) : null}
          </>
        ) : tab === "client" ? (
          <>
          {clientOrders.length === 0 && proxyOrders.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted">この日のオーダーはありません。</p>
          ) : (
            <ul className="flex flex-col gap-2 text-sm">
              {proxyOrders.map((r) => (
                <OrderCard
                  key={r.id}
                  recruitment={r}
                  assignedShifts={shifts.filter((s) => s.publicRecruitmentId === r.id)}
                  history={history.filter((h) => h.publicRecruitmentId === r.id)}
                  staffOptions={staffOptions}
                  requestedStaffUserIds={requestedStaffUserIds}
                  isPastDay={isPastDay}
                  onEdit={() => setEditingRecruitmentId(r.id)}
                />
              ))}
              {clientOrders.map((o) => (
                <ClientOrderRow
                  key={o.id}
                  order={o}
                  assignedShifts={shifts.filter((s) => s.publicRecruitmentId === o.id)}
                  history={history.filter((h) => h.publicRecruitmentId === o.id)}
                  staffOptions={staffOptions}
                  isPastDay={isPastDay}
                />
              ))}
            </ul>
          )}
          <DeletedOrdersSection orders={deletedClient} />
          </>
        ) : (
          <>
          {ownRecruitments.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted">この日の募集はありません。</p>
          ) : (
          <ul className="flex flex-col gap-2 text-sm">
            {ownRecruitments.map((r) => (
              <OrderCard
                key={r.id}
                recruitment={r}
                assignedShifts={shifts.filter((s) => s.publicRecruitmentId === r.id)}
                history={history.filter((h) => h.publicRecruitmentId === r.id)}
                staffOptions={staffOptions}
                requestedStaffUserIds={requestedStaffUserIds}
                isPastDay={isPastDay}
                onEdit={() => setEditingRecruitmentId(r.id)}
              />
            ))}
          </ul>
          )}
          <DeletedOrdersSection orders={deletedOwn} />
          </>
        )}
      </div>

      {editingRecruitmentId ? (
        <OrderEditModal
          recruitment={recruitments.find((r) => r.id === editingRecruitmentId)!}
          allRecruitments={allRecruitments}
          teams={teams}
          affordableMaxEntries={affordableMaxEntries}
          isPastDay={isPastDay}
          onClose={() => setEditingRecruitmentId(null)}
        />
      ) : null}
    </div>
  );
}

const RECRUITMENT_STATUS_LABEL: Record<string, string> = {
  PUBLISHED: "掲載中",
  DRAFT: "下書き",
  STOPPED: "停止中",
  DELETED: "削除済み",
};

const RECRUITMENT_QUICK_ADD_ITEMS = ["勤務地", "応募条件", "服装", "持ち物", "集合場所"];

// オーダー/公開募集カードの編集用ポップアップ。内容編集・削除・停止・
// 公開募集への切り替えをここに集約する（以前はカレンダー下部に別パネルが
// あり、人数上限の変更もブラウザのprompt()頼みだった）。
function OrderEditModal({
  recruitment,
  allRecruitments,
  teams,
  affordableMaxEntries,
  isPastDay,
  onClose,
}: {
  recruitment: RecruitmentRow;
  allRecruitments: RecruitmentRow[];
  teams: Team[];
  affordableMaxEntries: number;
  isPastDay: boolean;
  onClose: () => void;
}) {
  const [maxEntries, setMaxEntries] = useState(recruitment.maxEntries);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [showPublicForm, setShowPublicForm] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [closingOpen, setClosingOpen] = useState(false);
  const [wageAmount, setWageAmount] = useState(recruitment.hourlyWage ? String(recruitment.hourlyWage) : "");
  const [wageType, setWageType] = useState<"HOURLY" | "DAILY">((recruitment.wageType as "HOURLY" | "DAILY") || "HOURLY");
  const [extraItems, setExtraItems] = useState<{ label: string; value: string }[]>(recruitment.extraItems);
  const [customItemLabel, setCustomItemLabel] = useState("");
  const [customItemValue, setCustomItemValue] = useState("");
  const [showCustomItemForm, setShowCustomItemForm] = useState(false);
  const [agreedScope, setAgreedScope] = useState(false);
  const [agreedAccuracy, setAgreedAccuracy] = useState(false);
  const [agreedLiability, setAgreedLiability] = useState(false);

  const remaining = Math.max(recruitment.maxEntries - recruitment.filled, 0);
  const canManage = recruitment.status === "PUBLISHED" && !isPastDay;
  // 日付が過ぎていても、人数上限を減らして未使用分のロック済みTeeを返金
  // する操作だけは引き続きできる（updateMaxEntriesのサーバー側の緩和と
  // 対になる — 削除や公開切り替えなど他の操作は引き続きcanManage限定）。
  const canReduceMaxEntries = recruitment.status === "PUBLISHED";
  const allAgreed = agreedScope && agreedAccuracy && agreedLiability;
  // 所属していない応募者は勤務地が分からないと応募の判断ができないため、
  // 公開募集への切り替え時は必須項目として扱う（オーダーは既に関係のある
  // スタッフ向けなので対象外）。
  const hasLocation = extraItems.some((i) => i.label === "勤務地" && i.value.trim() !== "");

  function addItem(label: string, value = "") {
    setExtraItems((prev) => (prev.some((i) => i.label === label) ? prev : [...prev, { label, value }]));
  }
  function updateItemValue(label: string, value: string) {
    setExtraItems((prev) => prev.map((i) => (i.label === label ? { ...i, value } : i)));
  }
  function removeItem(label: string) {
    setExtraItems((prev) => prev.filter((i) => i.label !== label));
  }

  function saveMaxEntries() {
    setError(null);
    startTransition(async () => {
      const result = await updateMaxEntriesAction(recruitment.id, maxEntries);
      if (result.error) {
        setError(
          result.error === "insufficient_tee_balance" ? "Tee残高が不足しているため変更できません。" : "変更できませんでした。",
        );
      }
    });
  }

  function startDelete() {
    setError(null);
    setConfirmingDelete(true);
  }

  function remove() {
    setError(null);
    startTransition(async () => {
      try {
        const result = await deleteRecruitmentAction(recruitment.id);
        if (result.status === "error") {
          setError(result.reason);
          return;
        }
        onClose();
      } catch {
        setError("削除できませんでした。");
      }
    });
  }


  function switchToPublic() {
    setError(null);
    startTransition(async () => {
      const result = await openRecruitmentToPublicAction({
        recruitmentId: recruitment.id,
        remaining,
        hourlyWage: Number(wageAmount),
        wageType,
        extraItems,
      });
      if (result.error) {
        setError(
          result.error === "insufficient_tee_balance"
            ? "Tee残高が不足しているため開始できません。"
            : "公開募集の開始に失敗しました。",
        );
        return;
      }
      onClose();
    });
  }

  function saveDraft() {
    setError(null);
    startTransition(async () => {
      try {
        await saveRecruitmentPublicDraftAction({
          recruitmentId: recruitment.id,
          hourlyWage: wageAmount ? Number(wageAmount) : undefined,
          wageType,
          extraItems,
        });
        onClose();
      } catch {
        setError("保存できませんでした。");
      }
    });
  }

  return (
    <Modal title={recruitment.title} onClose={onClose}>
      <div className="flex flex-col gap-3 text-sm">
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-700">
            {RECRUITMENT_STATUS_LABEL[recruitment.status] ?? recruitment.status}
          </span>
          <span
            className={`rounded-full px-2 py-0.5 text-xs font-medium ${
              recruitment.visibility === "PUBLIC" ? "bg-sky-100 text-sky-800" : "bg-emerald-100 text-emerald-800"
            }`}
          >
            {recruitment.visibility === "PUBLIC" ? "公開募集" : "募集"}
          </span>
        </div>
        <p className="text-xs text-muted">
          {recruitment.date} {recruitment.startTime ?? (recruitment.isUndecided ? "未定" : "終日")}
          {recruitment.startTime ? `〜${recruitment.endTime}` : ""}
        </p>
        {recruitment.note ? <p className="text-xs text-muted">備考：{recruitment.note}</p> : null}

        {recruitment.visibility === "PUBLIC" ? (
          <div className="rounded-lg border border-border bg-background p-3 text-xs text-muted">
            <p>
              {recruitment.wageType === "DAILY" ? "日給" : "時給"} {recruitment.hourlyWage}円
            </p>
            {recruitment.extraItems.map((item) => (
              <p key={item.label} className="mt-1">
                {item.label}：{item.value}
              </p>
            ))}
          </div>
        ) : null}

        {!showPublicForm ? (
          <Field label="募集人数の上限">
            <div className="flex gap-2">
              <input
                type="number"
                min={recruitment.filled}
                max={isPastDay ? recruitment.maxEntries : recruitment.visibility === "PUBLIC" ? affordableMaxEntries : undefined}
                value={maxEntries}
                disabled={!canReduceMaxEntries}
                onChange={(e) => setMaxEntries(Number(e.target.value))}
                className="w-full rounded-lg border border-border px-3 py-2 text-sm disabled:bg-gray-50"
              />
              {canReduceMaxEntries ? (
                <button
                  type="button"
                  disabled={
                    pending ||
                    maxEntries === recruitment.maxEntries ||
                    (isPastDay && maxEntries > recruitment.maxEntries) ||
                    (recruitment.visibility === "PUBLIC" && maxEntries > affordableMaxEntries)
                  }
                  onClick={saveMaxEntries}
                  className="shrink-0 rounded-lg border border-border px-3 py-2 text-xs font-semibold hover:bg-background disabled:opacity-50"
                >
                  変更する
                </button>
              ) : null}
            </div>
            {recruitment.visibility === "PUBLIC" && maxEntries > affordableMaxEntries ? (
              <div className="mt-2 flex items-center justify-between gap-3 rounded-lg border border-accent/40 bg-accent/10 p-3">
                <p className="text-xs text-foreground">
                  現在の残高では最大{affordableMaxEntries}名までです。{affordableMaxEntries + 1}
                  名以上にする場合はチャージしてください。
                </p>
                <Link
                  href="/company/wallet"
                  className="shrink-0 rounded-full bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground"
                >
                  チャージする
                </Link>
              </div>
            ) : null}
          </Field>
        ) : null}

        {error ? <p className="text-xs text-red-600">{error}</p> : null}

        {!canManage ? (
          recruitment.status === "PUBLISHED" ? (
            isPastDay ? (
              <p className="text-xs text-muted">
                過去の日付のため、人数上限を減らす（未使用分のTeeを返金する）以外の変更はできません。
              </p>
            ) : null
          ) : null
        ) : showPublicForm ? (
          <div className="rounded-lg border border-accent/40 bg-accent/5 p-4">
            <p className="font-serif-jp text-base font-bold text-primary">公開募集の設定</p>
            <p className="mb-3 text-xs text-muted">所属登録していないTeeRA利用者へも募集を公開します</p>

            <div className="mb-3 rounded-lg border border-border bg-white p-3">
              <p className="mb-1 text-[10px] font-semibold text-muted">公開する募集</p>
              <p className="text-sm font-semibold">
                {recruitment.date} {recruitment.startTime ?? "終日"}
                {recruitment.startTime ? `〜${recruitment.endTime}` : ""}
              </p>
              <p className="text-sm">{recruitment.title}</p>
            </div>

            <div className="mb-3 flex items-center gap-2 rounded-lg bg-primary px-3 py-2.5 text-primary-foreground">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-accent text-[11px] font-bold text-primary">
                Tee
              </span>
              <p className="text-xs">
                公開募集は課金制です。<span className="font-semibold">1名10Tee</span>がかかります
              </p>
            </div>
            <p className="mb-3 text-xs text-muted">
              既に自社スタッフ・配属済みのスタッフが応募／アサインされた場合、その枠のTeeは消費されず自動的に返金されます（課金されるのは所属のないスタッフで枠が埋まった場合のみです）。
            </p>

            <div className="mb-3 flex items-center justify-between gap-3 rounded-lg border border-accent/40 bg-accent/10 p-3">
              <p className="text-xs text-foreground">
                現在の残高では最大{affordableMaxEntries}名まで募集が可能です。{affordableMaxEntries + 1}
                名以上募集を希望する場合はチャージしてください。
              </p>
              <Link
                href="/company/wallet"
                className="shrink-0 rounded-full bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground"
              >
                チャージする
              </Link>
            </div>

            <Field label="時給／日給" className="mb-2">
              <div className="flex gap-2">
                <select
                  value={wageType}
                  onChange={(e) => setWageType(e.target.value as "HOURLY" | "DAILY")}
                  className="rounded-lg border border-border px-3 py-2 text-sm"
                >
                  <option value="HOURLY">時給</option>
                  <option value="DAILY">日給</option>
                </select>
                <input
                  type="number"
                  value={wageAmount}
                  onChange={(e) => setWageAmount(e.target.value)}
                  className="w-full rounded-lg border border-border px-3 py-2 text-sm"
                />
              </div>
            </Field>

            <p className="mb-1 text-xs font-semibold text-foreground">募集の詳細（任意）</p>
            <p className="mb-2 text-[11px] text-muted">
              この内容は所属していない方向けの表示です。所属登録済みのスタッフには表示されません
            </p>

            {extraItems.length > 0 ? (
              <div className="mb-2 flex flex-col gap-2">
                {extraItems.map((item) => (
                  <div key={item.label} className="flex items-center gap-2">
                    <span className="w-20 shrink-0 truncate text-xs text-muted">{item.label}</span>
                    <input
                      type="text"
                      value={item.value}
                      onChange={(e) => updateItemValue(item.label, e.target.value)}
                      placeholder="内容"
                      className="flex-1 rounded-lg border border-border px-2 py-1.5 text-sm"
                    />
                    <button type="button" onClick={() => removeItem(item.label)} className="text-red-600">
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            ) : null}

            {showCustomItemForm ? (
              <div className="mb-2 flex items-center gap-2">
                <input
                  type="text"
                  value={customItemLabel}
                  onChange={(e) => setCustomItemLabel(e.target.value)}
                  placeholder="項目名"
                  className="w-24 rounded-lg border border-border px-2 py-1.5 text-sm"
                />
                <input
                  type="text"
                  value={customItemValue}
                  onChange={(e) => setCustomItemValue(e.target.value)}
                  placeholder="内容（任意）"
                  className="flex-1 rounded-lg border border-border px-2 py-1.5 text-sm"
                />
                <button
                  type="button"
                  disabled={!customItemLabel.trim()}
                  onClick={() => {
                    addItem(customItemLabel.trim(), customItemValue);
                    setCustomItemLabel("");
                    setCustomItemValue("");
                    setShowCustomItemForm(false);
                  }}
                  className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-60"
                >
                  追加
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowCustomItemForm(false);
                    setCustomItemLabel("");
                    setCustomItemValue("");
                  }}
                  className="text-muted"
                >
                  ✕
                </button>
              </div>
            ) : null}

            <div className="mb-3 flex flex-wrap gap-2">
              {RECRUITMENT_QUICK_ADD_ITEMS.map((label) => {
                const added = extraItems.some((i) => i.label === label);
                return (
                  <button
                    key={label}
                    type="button"
                    disabled={added}
                    onClick={() => addItem(label)}
                    className={`rounded-full border px-3 py-1 text-xs font-medium ${
                      added
                        ? "border-border text-muted/50"
                        : "border-primary/50 text-primary hover:border-primary hover:bg-primary/5"
                    }`}
                  >
                    ＋{label}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setShowCustomItemForm(true)}
                className="rounded-full border border-dashed border-primary/50 px-3 py-1 text-xs font-medium text-primary hover:border-primary hover:bg-primary/5"
              >
                ＋項目を追加
              </button>
            </div>

            <p className="mb-2 text-xs text-muted">
              残り{remaining}名 × 10 Tee = {remaining * 10} Tee がロックされます（残高で賄える上限: {affordableMaxEntries}名）。
            </p>
            {remaining > affordableMaxEntries ? (
              <p className="mb-2 text-xs text-red-600">Tee残高が不足しているため開始できません。</p>
            ) : null}
            {!hasLocation ? (
              <p className="mb-2 text-xs text-red-600">
                所属していない応募者にも分かるよう、「＋勤務地」で勤務地を入力してください。
              </p>
            ) : null}

            <p className="mb-2 text-xs font-semibold text-foreground">公開前の確認事項</p>
            <div className="mb-3 flex flex-col gap-2">
              <label className="flex items-start gap-2 rounded-lg border border-border bg-white p-3">
                <input
                  type="checkbox"
                  checked={agreedScope}
                  onChange={(e) => setAgreedScope(e.target.checked)}
                  className="mt-0.5"
                />
                <span className="text-xs">
                  <span className="mb-1 block font-semibold">公開範囲について</span>
                  この募集は、貴社に所属登録していないTeeRA利用者に対しても広く公開されます。公開後は掲載内容が不特定多数の利用者の目に触れることを前提とし、業務内容・場所・時間などの記載に誤りや誤解を招く表現がないことを十分に確認したうえで公開するものとします。
                </span>
              </label>
              <label className="flex items-start gap-2 rounded-lg border border-border bg-white p-3">
                <input
                  type="checkbox"
                  checked={agreedAccuracy}
                  onChange={(e) => setAgreedAccuracy(e.target.checked)}
                  className="mt-0.5"
                />
                <span className="text-xs">
                  <span className="mb-1 block font-semibold">掲載条件の正確性について</span>
                  掲載する募集内容（業務内容・勤務時間・報酬など）は、応募者との間で成立する労働条件の基礎となります。記載した報酬・時給・交通費等の条件について、実際の支払条件と齟齬がないこと、法令上求められる条件（最低賃金など）を満たしていることを貴社の責任において確認し、公開後の一方的な不利益変更は行わないものとします。
                </span>
              </label>
              <label className="flex items-start gap-2 rounded-lg border border-border bg-white p-3">
                <input
                  type="checkbox"
                  checked={agreedLiability}
                  onChange={(e) => setAgreedLiability(e.target.checked)}
                  className="mt-0.5"
                />
                <span className="text-xs">
                  <span className="mb-1 block font-semibold">TeeRAの責任範囲について</span>
                  TeeRAは募集内容の掲載の場を提供するにとどまり、応募者の適性・信頼性の保証、および貴社と応募者との間で締結される業務条件・労働条件についての当事者にはなりません。応募者が募集内容と合致しなかった場合の対応、報酬・給与の支払いおよびそれに関するトラブルについて、TeeRAは一切の責任を負わないことに同意します。
                </span>
              </label>
            </div>

            <button
              type="button"
              disabled={pending || !wageAmount || remaining > affordableMaxEntries || !hasLocation || !allAgreed}
              onClick={switchToPublic}
              className="mb-2 w-full rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-50"
            >
              公開募集を開始する
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={saveDraft}
              className="mb-2 w-full rounded-lg border border-border px-4 py-2.5 text-sm font-semibold hover:bg-background disabled:opacity-50"
            >
              内容だけ保存する（まだ公開しない）
            </button>
            <button
              type="button"
              onClick={() => setShowPublicForm(false)}
              className="w-full text-center text-xs text-muted hover:text-primary"
            >
              キャンセル
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-2 border-t border-border pt-3">
            {/* 公開募集（所属していない人への公開）はやめたので、切り替えボタンは出さない
                （下の公開募集の設定フォームは、また始めるときのために残してある） */}
            {remaining > 0 ? (
              <button
                type="button"
                disabled={pending}
                onClick={() => setClosingOpen(true)}
                className="w-full rounded-lg border border-primary px-4 py-2 text-sm font-semibold text-primary hover:bg-background disabled:opacity-50"
              >
                募集を締め切る
              </button>
            ) : null}
            <button
              type="button"
              disabled={pending}
              onClick={startDelete}
              className="text-center text-sm text-red-600 hover:text-red-700 disabled:opacity-50"
            >
              この募集を削除する
            </button>
          </div>
        )}
      </div>

      {closingOpen ? (
        <CloseRecruitmentsModal
          focus={recruitment}
          allRecruitments={allRecruitments}
          teams={teams}
          year={Number(recruitment.date.slice(0, 4))}
          month={Number(recruitment.date.slice(5, 7))}
          onClose={() => setClosingOpen(false)}
          onDone={onClose}
        />
      ) : null}

      {confirmingDelete ? (
        <Modal title="この募集を削除しますか？" onClose={() => setConfirmingDelete(false)}>
          <p className="mb-4 text-sm text-muted">
            {recruitment.filled > 0
              ? `${recruitment.filled}名エントリーしています。削除するとエントリーもすべて取り消しになります。スタッフと派遣会社に通知されます。`
              : "この操作は元に戻せません。"}
          </p>
          {error ? <p className="mb-2 text-xs text-red-600">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirmingDelete(false)}
              className="rounded-lg border border-border px-4 py-2 text-sm"
            >
              キャンセル
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={remove}
              className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            >
              削除する
            </button>
          </div>
        </Modal>
      ) : null}
    </Modal>
  );
}

// 埋まった／いらなくなったオーダーの残りの枠を締め切る。今日以降で残りの枠がある募集を
// 業務（業務名・時間・依頼主）ごとにまとめて並べ、業務・日付・チームで絞ってまとめて締め切る
// （1日ずつ消したり人数を直したりしなくていいように）。カレンダー上部のボタンからは何も選ばずに、
// オーダーの編集からはその業務に絞ってその日を選んだ状態で開く。
function recruitmentGroupKey(r: RecruitmentRow) {
  return [r.clientName ?? "", r.title, r.startTime ?? "", r.endTime ?? "", r.isUndecided ? "1" : "0"].join("|");
}
function recruitmentGroupLabel(r: RecruitmentRow) {
  const time = r.startTime ? `${r.startTime}〜${r.endTime ?? ""}` : r.isUndecided ? "時間未定" : "終日";
  return { title: r.clientName ? `${r.clientName}／${r.title}` : r.title, time };
}
function openRecruitmentsToClose(recruitments: RecruitmentRow[]) {
  const today = todayJst();
  return recruitments.filter((r) => r.status === "PUBLISHED" && r.date >= today && r.maxEntries > r.filled);
}

function CloseRecruitmentsModal({
  allRecruitments,
  teams,
  year,
  month,
  focus,
  onClose,
  onDone,
}: {
  allRecruitments: RecruitmentRow[];
  teams: Team[];
  year: number;
  month: number;
  // オーダーの編集から開いたときの、その募集（業務を絞って、その日を選んだ状態にする）
  focus?: RecruitmentRow;
  onClose: () => void;
  onDone: () => void;
}) {
  const monthPrefix = `${year}-${String(month).padStart(2, "0")}`;
  const open = openRecruitmentsToClose(allRecruitments);
  const groupOptions = [...new Map(open.map((r) => [recruitmentGroupKey(r), recruitmentGroupLabel(r)])).entries()];
  const [groupFilter, setGroupFilter] = useState(focus ? recruitmentGroupKey(focus) : "");
  const [dateMode, setDateMode] = useState<"month" | "all" | "day">(focus ? "all" : "month");
  const [dayFilter, setDayFilter] = useState(focus?.date ?? todayJst());
  const [teamFilter, setTeamFilter] = useState("");
  const [selected, setSelected] = useState<Set<string>>(() => new Set(focus ? [focus.id] : []));
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const visible = open.filter(
    (r) =>
      (!groupFilter || recruitmentGroupKey(r) === groupFilter) &&
      (dateMode === "all" || (dateMode === "month" ? r.date.startsWith(monthPrefix) : r.date === dayFilter)) &&
      (!teamFilter || r.teamId === teamFilter),
  );
  const groups = [...visible.reduce((map, r) => {
    const key = recruitmentGroupKey(r);
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(r);
    return map;
  }, new Map<string, RecruitmentRow[]>()).entries()];
  // 絞り込みで見えなくなったものは締め切らない（見えているものだけ）
  const selectedVisible = visible.filter((r) => selected.has(r.id));

  function setMany(ids: string[], on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  function submit() {
    setError(null);
    startTransition(async () => {
      const result = await closeRecruitmentsAction(selectedVisible.map((r) => r.id));
      if (result.error) {
        setError("締め切れませんでした。時間をおいてもう一度お試しください。");
        return;
      }
      onDone();
    });
  }

  function dayLabel(dateStr: string) {
    const d = new Date(dateStr + "T00:00:00Z");
    return `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${WEEKDAYS[d.getUTCDay()]}）`;
  }

  const selectClass = "w-full rounded-lg border border-border bg-white px-2 py-2 text-sm text-foreground";

  return (
    <Modal title="募集を締め切る" onClose={onClose}>
      <div className="flex flex-col gap-3 text-sm" data-testid="close-recruitments-modal">
        <p className="text-xs text-muted">決まっている人はそのままです。まだ決まっていない枠の応募が来なくなります。</p>
        <div className={`grid gap-2 ${teams.length > 0 ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
          <label className="flex flex-col gap-1 text-xs text-muted">
            業務
            <select value={groupFilter} onChange={(e) => setGroupFilter(e.target.value)} className={selectClass} aria-label="業務で絞る">
              <option value="">すべての業務</option>
              {groupOptions.map(([key, label]) => (
                <option key={key} value={key}>
                  {label.title}（{label.time}）
                </option>
              ))}
            </select>
          </label>
          <div className="flex flex-col gap-1 text-xs text-muted">
            日付
            <div className="flex gap-1.5">
              <select
                value={dateMode}
                onChange={(e) => setDateMode(e.target.value as "month" | "all" | "day")}
                className={selectClass}
                aria-label="日付で絞る"
              >
                <option value="month">{month}月</option>
                <option value="all">すべての日</option>
                <option value="day">日付を指定</option>
              </select>
              {dateMode === "day" ? (
                <input
                  type="date"
                  value={dayFilter}
                  min={todayJst()}
                  onChange={(e) => setDayFilter(e.target.value)}
                  className={selectClass}
                  aria-label="締め切る日"
                />
              ) : null}
            </div>
          </div>
          {teams.length > 0 ? (
            <label className="flex flex-col gap-1 text-xs text-muted">
              チーム
              <select value={teamFilter} onChange={(e) => setTeamFilter(e.target.value)} className={selectClass} aria-label="チームで絞る">
                <option value="">すべてのチーム</option>
                {teams.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>

        {groups.length === 0 ? (
          <p className="rounded-lg bg-background px-3 py-4 text-center text-xs text-muted">締め切れる募集はありません</p>
        ) : (
          <div className="flex flex-col gap-3">
            {groups.map(([key, rows]) => {
              const label = recruitmentGroupLabel(rows[0]);
              const allOn = rows.every((r) => selected.has(r.id));
              return (
                <div key={key} className="rounded-xl border border-border" data-testid="close-group">
                  <label className="flex cursor-pointer items-center gap-3 border-b border-border bg-background px-3 py-2">
                    <input
                      type="checkbox"
                      checked={allOn}
                      onChange={() => setMany(rows.map((r) => r.id), !allOn)}
                      aria-label={`${label.title}をすべて選ぶ`}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="font-semibold">{label.title}</span>
                      <span className="ml-2 text-xs text-muted">{label.time}</span>
                    </span>
                    <span className="text-xs text-muted">{rows.length}日</span>
                  </label>
                  <ul>
                    {rows.map((r) => (
                      <li key={r.id} className="border-b border-border last:border-b-0">
                        <label className="flex cursor-pointer items-center gap-3 px-3 py-2 pl-8">
                          <input
                            type="checkbox"
                            checked={selected.has(r.id)}
                            onChange={() => setMany([r.id], !selected.has(r.id))}
                            aria-label={`${r.date}を締め切る`}
                          />
                          <span className="flex-1">{dayLabel(r.date)}</span>
                          <span className="text-xs text-muted">
                            {r.filled > 0 ? `${r.filled}名決定・` : ""}残り{Math.max(r.maxEntries - r.filled, 0)}枠
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        )}
        {error ? <p className="text-xs text-red-600">{error}</p> : null}
        <button
          type="button"
          disabled={pending || selectedVisible.length === 0}
          onClick={submit}
          className="sticky bottom-0 w-full rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-50"
        >
          {selectedVisible.length > 0 ? `${selectedVisible.length}件を締め切る` : "締め切る募集を選んでください"}
        </button>
      </div>
    </Modal>
  );
}

function OrderCard({
  recruitment: r,
  assignedShifts,
  history,
  staffOptions,
  requestedStaffUserIds,
  isPastDay,
  onEdit,
}: {
  recruitment: RecruitmentRow;
  assignedShifts: ShiftRow[];
  history: ShiftHistoryRow[];
  staffOptions: StaffOption[];
  requestedStaffUserIds: string[];
  isPastDay: boolean;
  onEdit: () => void;
}) {
  const [expanded, setExpanded] = useState(true);
  const [showAssign, setShowAssign] = useState(false);
  const remaining = Math.max(r.maxEntries - r.filled, 0);

  return (
    <li className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-black/5">
      <div className="flex items-start justify-between gap-2">
        <div>
          {r.clientName ? (
            <p className="text-xs font-medium text-primary" data-testid="recruitment-client-name">
              {r.clientName}のオーダー
            </p>
          ) : null}
          <div className="flex items-center gap-1.5">
            <p className="font-semibold">{r.title}</p>
            {r.visibility === "PUBLIC" ? (
              <span className="rounded-full bg-sky-100 px-1.5 py-0.5 text-[10px] font-medium text-sky-800">
                公開募集
              </span>
            ) : null}
          </div>
          <p className="text-xs text-muted">
            {r.startTime ?? (r.isUndecided ? "未定" : "終日")}
            {r.startTime ? `〜${r.endTime}` : ""}
          </p>
          {r.note ? <p className="text-xs text-muted">備考：{r.note}</p> : null}
        </div>
        <div className="flex items-center gap-1.5">
          <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800">
            {r.filled}/{r.maxEntries}
          </span>
          {/* 過去日は人数上限を減らす（Tee返金）操作だけ残るため、既に
              filled=maxEntriesで減らす余地がない場合は編集で出来ることが
              何もない — その場合はボタンごと出さない。 */}
          {!isPastDay || remaining > 0 ? (
            <button
              type="button"
              onClick={onEdit}
              aria-label="編集"
              title="編集"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted hover:bg-background hover:text-primary"
            >
              <svg viewBox="0 0 20 20" fill="none" className="h-5 w-5">
                <path
                  d="M13.5 3.5L16.5 6.5L7 16H4V13L13.5 3.5Z"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          ) : null}
        </div>
      </div>

      <RecruitmentAnnouncements recruitmentId={r.id} announcements={r.announcements} canAdd={!isPastDay} />

      {assignedShifts.length > 0 ? (
        <div className="mt-3 border-t border-black/5 pt-2.5">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="flex items-center gap-1 text-xs font-semibold text-muted hover:text-primary"
          >
            <svg
              viewBox="0 0 20 20"
              fill="none"
              className={`h-3 w-3 transition-transform ${expanded ? "rotate-180" : ""}`}
            >
              <path
                d="M5 7.5L10 12.5L15 7.5"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            確定スタッフ（{assignedShifts.length}名）
          </button>
          {expanded ? (
            <ul className="mt-1 flex flex-col text-xs">
              {assignedShifts.map((s) => {
                const affiliation = s.agencyName
                  ? `派遣：${s.agencyName}${s.enteredByAgency ? "（派遣会社が入力）" : ""}`
                  : s.originLabel && s.originLabel !== "自社"
                    ? s.originLabel
                    : null;
                return (
                  <li
                    key={s.id}
                    className="grid grid-cols-[1fr_auto_auto] items-center gap-2 border-b border-border/50 py-1.5 last:border-b-0"
                  >
                    <span className="truncate font-medium">{s.staffName}</span>
                    <span className="text-muted">{affiliation ?? ""}</span>
                    {!isPastDay && s.ownShift ? <CancelShiftButton shiftId={s.id} staffName={s.staffName} /> : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      ) : null}

      {r.status === "PUBLISHED" && !isPastDay && remaining > 0 ? (
        <button
          type="button"
          onClick={() => setShowAssign(true)}
          className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-primary/40 px-3 py-2 text-xs font-semibold text-primary transition-colors hover:border-primary hover:bg-primary/5"
        >
          <span className="flex h-4 w-4 items-center justify-center rounded-full bg-primary/10 text-[11px] leading-none">＋</span>
          スタッフを追加
        </button>
      ) : r.status === "PUBLISHED" && isPastDay ? (
        <p className="mt-3 text-xs text-muted">過去の日付のため変更できません。</p>
      ) : null}

      {showAssign ? (
        <MultiAssignModal
          recruitmentId={r.id}
          remaining={remaining}
          staffOptions={staffOptions}
          requestedStaffUserIds={requestedStaffUserIds}
          excludeIds={assignedShifts.map((s) => s.staffUserId)}
          onClose={() => setShowAssign(false)}
        />
      ) : null}

      <ShiftHistorySection history={history} />
    </li>
  );
}

// キャンセル・上書きで外れたスタッフを、カード下部に薄い折りたたみで表示する
// 共通パーツ（募集一覧のオーダーカード／オーダータブの依頼主別カード／
// スタッフシフトタブの3か所で使う）。履歴が無いカードには何も出さない。
// 削除されたオーダーの履歴（消しても、その日に何が削除されたかを後から確かめられるように）
function DeletedOrdersSection({ orders }: { orders: DeletedOrderRow[] }) {
  const [expanded, setExpanded] = useState(false);
  if (orders.length === 0) return null;
  const deletedAtLabel = (iso: string) => {
    const d = new Date(new Date(iso).getTime() + 9 * 60 * 60 * 1000);
    return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
  };
  return (
    <div className="mt-2 border-t border-border/50 pt-2">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex items-center gap-1 text-[11px] text-muted/70 hover:text-muted"
      >
        <svg viewBox="0 0 20 20" fill="none" className={`h-3 w-3 transition-transform ${expanded ? "rotate-180" : ""}`}>
          <path d="M5 7.5L10 12.5L15 7.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        削除されたオーダー（{orders.length}件）
      </button>
      {expanded ? (
        <ul className="mt-1 flex flex-col gap-0.5">
          {orders.map((o) => (
            <li key={o.id} className="flex justify-between gap-2 text-[11px] text-muted/70">
              <span className="min-w-0 truncate">
                {o.clientCompanyName ? `${o.clientCompanyName}：` : ""}
                {o.title}
                {o.timeLabel ? ` ${o.timeLabel}` : ""}・{o.maxEntries}名
              </span>
              <span className="shrink-0">{deletedAtLabel(o.deletedAt)} 削除</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function ShiftHistorySection({ history }: { history: ShiftHistoryRow[] }) {
  const [expanded, setExpanded] = useState(false);
  if (history.length === 0) return null;
  // 同じ人の履歴は1枚にまとめる（薄い背景で「この人の話」と分かるように）。並びは最初に出てきた順
  const groups: { staffUserId: string; staffName: string; rows: ShiftHistoryRow[] }[] = [];
  for (const h of history) {
    const g = groups.find((x) => x.staffUserId === h.staffUserId);
    if (g) g.rows.push(h);
    else groups.push({ staffUserId: h.staffUserId, staffName: h.staffName, rows: [h] });
  }

  return (
    <div className="mt-2 border-t border-border/50 pt-2">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex items-center gap-1 text-[11px] text-muted/70 hover:text-muted"
      >
        <svg viewBox="0 0 20 20" fill="none" className={`h-3 w-3 transition-transform ${expanded ? "rotate-180" : ""}`}>
          <path d="M5 7.5L10 12.5L15 7.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        変更履歴（{history.length}件）
      </button>
      {expanded ? (
        <ul className="mt-1.5 flex flex-col gap-1.5">
          {groups.map((g) => (
            <li key={g.staffUserId} className="rounded-lg bg-gray-50 px-2.5 py-2 text-[11px] text-muted">
              <p className="mb-1 text-xs font-semibold text-foreground/70">{g.staffName}</p>
              <ul className="flex flex-col divide-y divide-gray-200/80">
                {g.rows.map((h) => (
                  <li key={h.id} className="flex flex-col gap-0.5 py-1 first:pt-0 last:pb-0">
                    <span className="flex items-start justify-between gap-2">
                      <span className="min-w-0">
                        {h.workplaceLabel}
                        {h.taskName ? `・${h.taskName}` : ""}
                        {h.timeLabel ? <span className="whitespace-nowrap">{` ${h.timeLabel}`}</span> : null}
                      </span>
                      <span
                        className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                          h.status === "ON_HOLD" ? "bg-red-50 text-red-600" : "bg-white text-gray-600 ring-1 ring-gray-200"
                        }`}
                      >
                        {h.changeLabel ?? SHIFT_HISTORY_LABEL[h.status] ?? h.status}
                      </span>
                    </span>
                    {h.movedToLabel ? <span data-testid="history-moved-to">→ {h.movedToLabel}</span> : null}
                    {h.reasonLabel || (h.cancellationNote !== null && h.cancellationNote !== undefined) ? (
                      <span className="flex items-start justify-between gap-2">
                        <span>{h.reasonLabel ?? ""}</span>
                        {h.cancellationNote !== null && h.cancellationNote !== undefined ? (
                          <span className="w-48 max-w-[60%] text-right">
                            <CancellationNote shiftId={h.id} initial={h.cancellationNote} inline />
                          </span>
                        ) : null}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

// 複数のスタッフをチェックボックスで選び、順番にアサインしていくポップアップ。
// 重複が見つかった相手だけその場で「スキップ」か「重複を確認のうえ追加」を
// 選ばせ、解決したら次のスタッフへ自動的に進む。
function MultiAssignModal({
  recruitmentId,
  remaining,
  staffOptions,
  requestedStaffUserIds,
  excludeIds,
  onClose,
}: {
  recruitmentId: string;
  remaining: number;
  staffOptions: StaffOption[];
  requestedStaffUserIds: string[];
  excludeIds: string[];
  onClose: () => void;
}) {
  const eligible = staffOptions.filter((s) => !excludeIds.includes(s.id));
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [phase, setPhase] = useState<"select" | "done">("select");
  const [pending, startTransition] = useTransition();
  const [results, setResults] = useState<{ name: string; ok: boolean; reason?: string }[]>([]);
  const [conflicts, setConflicts] = useState<ShiftConflict[] | null>(
    null,
  );
  const [overrideChecked, setOverrideChecked] = useState(false);
  const [conflictTargetName, setConflictTargetName] = useState<string | null>(null);
  const targetsRef = useRef<StaffOption[]>([]);
  const indexRef = useRef(0);
  const doneRef = useRef<{ name: string; ok: boolean; reason?: string }[]>([]);

  function toggle(id: string) {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else if (next.size < remaining) next.add(id);
      return next;
    });
  }

  function processFrom(index: number) {
    const targets = targetsRef.current;
    if (index >= targets.length) {
      setResults(doneRef.current);
      setPhase("done");
      return;
    }
    indexRef.current = index;
    const target = targets[index];
    startTransition(async () => {
      try {
        const result = await assignStaffToRecruitmentAction({ recruitmentId, staffUserId: target.id });
        if (result.status === "conflict") {
          setConflicts(result.conflicts);
          setConflictTargetName(target.name);
        } else if (result.status === "off_request") {
          doneRef.current = [...doneRef.current, { name: target.name, ok: false, reason: "休み希望が出ています" }];
          processFrom(index + 1);
        } else if (result.status === "error") {
          doneRef.current = [...doneRef.current, { name: target.name, ok: false, reason: result.reason }];
          processFrom(index + 1);
        } else {
          doneRef.current = [...doneRef.current, { name: target.name, ok: true }];
          processFrom(index + 1);
        }
      } catch {
        doneRef.current = [...doneRef.current, { name: target.name, ok: false }];
        processFrom(index + 1);
      }
    });
  }

  function startAssigning() {
    targetsRef.current = eligible.filter((s) => checked.has(s.id));
    doneRef.current = [];
    processFrom(0);
  }

  function resolveConflict(override: boolean) {
    const target = targetsRef.current[indexRef.current];
    if (!override) {
      doneRef.current = [...doneRef.current, { name: target.name, ok: false }];
      setConflicts(null);
      setConflictTargetName(null);
      setOverrideChecked(false);
      processFrom(indexRef.current + 1);
      return;
    }
    startTransition(async () => {
      try {
        const result = await assignStaffToRecruitmentAction({
          recruitmentId,
          staffUserId: target.id,
          overrideShiftIds: (conflicts ?? []).map((c) => c.id),
        });
        doneRef.current = [
          ...doneRef.current,
          { name: target.name, ok: result.status === "created", reason: result.status === "error" ? result.reason : undefined },
        ];
      } catch {
        doneRef.current = [...doneRef.current, { name: target.name, ok: false }];
      }
      setConflicts(null);
      setConflictTargetName(null);
      setOverrideChecked(false);
      processFrom(indexRef.current + 1);
    });
  }

  return (
    <Modal title="スタッフを追加" onClose={onClose}>
      {phase === "select" ? (
        <div className="flex flex-col gap-2">
          <p className="text-xs text-muted">残り{remaining}名まで選択できます。</p>
          <ul className="flex max-h-64 flex-col gap-1 overflow-y-auto">
            {eligible.map((s) => (
              <li key={s.id}>
                <label className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-background">
                  <input
                    type="checkbox"
                    checked={checked.has(s.id)}
                    disabled={!checked.has(s.id) && checked.size >= remaining}
                    onChange={() => toggle(s.id)}
                  />
                  <span className="text-sm">{s.name}</span>
                  {requestedStaffUserIds.includes(s.id) ? (
                    <span className="rounded-full bg-orange-100 px-1.5 py-0.5 text-[10px] font-medium text-orange-800">
                      希望あり
                    </span>
                  ) : null}
                </label>
              </li>
            ))}
            {eligible.length === 0 ? (
              <p className="py-4 text-center text-sm text-muted">追加できるスタッフがいません。</p>
            ) : null}
          </ul>

          {conflicts ? (
            <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-xs text-red-700">
              <p className="mb-1 font-semibold">{conflictTargetName}さんは他のシフトと重複しています。</p>
              <ul className="mb-2 list-disc pl-4">
                {conflicts.map((c) => (
                  <li key={c.id}>{conflictLabel(c)}</li>
                ))}
              </ul>
              <label className="mb-2 flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={overrideChecked}
                  onChange={(e) => setOverrideChecked(e.target.checked)}
                />
                スタッフ本人と確認済み
              </label>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => resolveConflict(false)}
                  className="rounded-lg border border-border px-3 py-1.5 text-xs"
                >
                  スキップ
                </button>
                <button
                  type="button"
                  disabled={pending || !overrideChecked}
                  onClick={() => resolveConflict(true)}
                  className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-50"
                >
                  重複を確認のうえ追加する
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-2 flex justify-end gap-2">
              <button type="button" onClick={onClose} className="rounded-lg border border-border px-4 py-2 text-sm">
                キャンセル
              </button>
              <button
                type="button"
                disabled={pending || checked.size === 0}
                onClick={startAssigning}
                className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50"
              >
                {checked.size}名をアサインする
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="rounded-lg border border-border bg-background p-2 text-xs">
            {results.map((r, i) => (
              <p key={i} className={r.ok ? "text-muted" : "text-red-600"}>
                {r.name}：{r.ok ? "追加しました" : r.reason ? `追加できませんでした（${r.reason}）` : "追加できませんでした"}
              </p>
            ))}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="mt-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
          >
            閉じる
          </button>
        </div>
      )}
    </Modal>
  );
}

type ShiftConflict = { id: string; startTime: string | null; endTime: string | null; replaced: boolean; worked?: boolean; otherDate?: string };

// 確認して続けても他社のシフトは消えないので、消えるものと見分けられるようにする
function conflictLabel(c: ShiftConflict) {
  const time = c.startTime ? timeRangeLabel(c.startTime, c.endTime) : "終日/未定";
  if (c.otherDate) return `${Number(c.otherDate.slice(5, 7))}/${Number(c.otherDate.slice(8, 10))} ${time}（そのまま残ります）`;
  if (c.worked) return `${time}（出勤済みのため、そのまま残ります）`;
  return c.replaced ? time : `${time}（他社のシフトのため、そのまま残ります）`;
}

function RecruitmentAssignControls({
  recruitmentId,
  remaining,
  staffOptions,
}: {
  recruitmentId: string;
  remaining: number;
  staffOptions: StaffOption[];
}) {
  const [staffUserId, setStaffUserId] = useState(staffOptions[0]?.id ?? "");
  const [confirming, setConfirming] = useState(false);
  const [conflicts, setConflicts] = useState<ShiftConflict[] | null>(null);
  const [offRequestWarning, setOffRequestWarning] = useState(false);
  const [overrideChecked, setOverrideChecked] = useState(false);
  const [offConfirmChecked, setOffConfirmChecked] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function assign(overrideShiftIds?: string[], confirmedDespiteOffRequest?: boolean) {
    if (!staffUserId) return;
    setError(null);
    startTransition(async () => {
      try {
        const result = await assignStaffToRecruitmentAction({
          recruitmentId,
          staffUserId,
          overrideShiftIds,
          confirmedDespiteOffRequest,
        });
        if (result.status === "off_request") {
          setOffRequestWarning(true);
        } else if (result.status === "conflict") {
          setConflicts(result.conflicts);
        } else if (result.status === "error") {
          setError(result.reason);
        } else {
          setConflicts(null);
          setOffRequestWarning(false);
          setConfirming(false);
          setOverrideChecked(false);
          setOffConfirmChecked(false);
        }
      } catch {
        setError("アサインに失敗しました。");
      }
    });
  }

  if (remaining <= 0) {
    return <p className="mt-2 text-xs text-muted">募集人数に達しています。</p>;
  }

  const staffName = staffOptions.find((s) => s.id === staffUserId)?.name ?? "";

  return (
    <div>
      <div className="mt-2 flex items-center gap-2">
        <select
          value={staffUserId}
          onChange={(e) => {
            setStaffUserId(e.target.value);
            setConfirming(false);
            setConflicts(null);
            setOffRequestWarning(false);
          }}
          className="flex-1 rounded-lg border border-border px-2 py-1.5 text-xs"
        >
          {staffOptions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        {!confirming ? (
          <button
            type="button"
            disabled={!staffUserId}
            onClick={() => setConfirming(true)}
            className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-50"
          >
            アサイン
          </button>
        ) : null}
      </div>

      {confirming && !conflicts && !offRequestWarning ? (
        <Modal title="アサインの確認" onClose={() => setConfirming(false)}>
          <p className="mb-4 text-sm text-muted">{staffName}さんをこの枠にアサインします。よろしいですか？</p>
          {error ? <p className="mb-2 text-xs text-red-600">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirming(false)}
              className="rounded-lg border border-border px-4 py-2 text-sm"
            >
              キャンセル
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => assign()}
              className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50"
            >
              確定
            </button>
          </div>
        </Modal>
      ) : null}

      {offRequestWarning ? (
        <Modal
          title="休み希望が出ています"
          onClose={() => {
            setOffRequestWarning(false);
            setConfirming(false);
            setOffConfirmChecked(false);
          }}
        >
          <p className="mb-4 text-sm text-muted">
            {staffName}さんはこの日に休み希望を出しています。それでもアサインしますか？
          </p>
          <label className="mb-4 flex items-center gap-1.5 text-sm">
            <input type="checkbox" checked={offConfirmChecked} onChange={(e) => setOffConfirmChecked(e.target.checked)} />
            スタッフ本人と確認済み
          </label>
          {error ? <p className="mb-2 text-xs text-red-600">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setOffRequestWarning(false);
                setConfirming(false);
                setOffConfirmChecked(false);
              }}
              className="rounded-lg border border-border px-4 py-2 text-sm"
            >
              キャンセル
            </button>
            <button
              type="button"
              disabled={pending || !offConfirmChecked}
              onClick={() => assign(undefined, true)}
              className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50"
            >
              確認のうえアサインする
            </button>
          </div>
        </Modal>
      ) : null}

      {conflicts ? (
        <Modal
          title="他のシフトと重複しています"
          onClose={() => {
            setConflicts(null);
            setConfirming(false);
          }}
        >
          <ul className="mb-3 list-disc pl-4 text-sm text-muted">
            {conflicts.map((c) => (
              <li key={c.id}>{conflictLabel(c)}</li>
            ))}
          </ul>
          <label className="mb-4 flex items-center gap-1.5 text-sm">
            <input type="checkbox" checked={overrideChecked} onChange={(e) => setOverrideChecked(e.target.checked)} />
            スタッフ本人と確認済み
          </label>
          {error ? <p className="mb-2 text-xs text-red-600">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setConflicts(null);
                setConfirming(false);
              }}
              className="rounded-lg border border-border px-4 py-2 text-sm"
            >
              キャンセル
            </button>
            <button
              type="button"
              disabled={pending || !overrideChecked}
              onClick={() => assign(conflicts.map((c) => c.id))}
              className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50"
            >
              重複を確認のうえアサインする
            </button>
          </div>
        </Modal>
      ) : null}

      {error && !confirming && !conflicts ? <p className="mt-1 text-xs text-red-600">{error}</p> : null}
    </div>
  );
}

// 募集の「追加のお知らせ」。募集を出した会社は書き足せる（通知するかは毎回選ぶ）・
// 削除できる。recruitmentIdが無い時（他社の募集を見ている時）は見るだけ。
function RecruitmentAnnouncements({
  recruitmentId,
  announcements,
  canAdd = false,
}: {
  recruitmentId?: string;
  announcements: AnnouncementRow[];
  canAdd?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState("");
  const [notify, setNotify] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const editable = Boolean(recruitmentId) && canAdd;
  if (announcements.length === 0 && !editable) return null;

  function save() {
    if (!recruitmentId) return;
    setError(null);
    startTransition(async () => {
      const result = await addRecruitmentAnnouncementAction({ recruitmentId, body, notify });
      if (result.status === "error") {
        setError(result.reason);
        return;
      }
      setDone(
        result.recipientCount === 0
          ? "お知らせを追加しました（まだエントリーしているスタッフはいません）。"
          : notify
            ? `お知らせを追加し、${result.recipientCount}名に通知しました。`
            : `お知らせを追加しました（${result.recipientCount}名のお知らせ欄に表示されます）。`,
      );
      setBody("");
      setNotify(false);
      setOpen(false);
    });
  }

  function remove(id: string) {
    setError(null);
    startTransition(async () => {
      const result = await deleteRecruitmentAnnouncementAction(id);
      if (result.status === "error") {
        setError(result.reason);
        return;
      }
      setConfirmingDeleteId(null);
      setDone("お知らせを削除しました。");
    });
  }

  return (
    <div className="mt-3 flex flex-col gap-1.5 border-t border-black/5 pt-2.5">
      {announcements.length > 0 ? (
        <ul className="flex flex-col gap-1.5">
          {announcements.map((a) => (
            <li key={a.id} className="rounded-lg bg-accent/10 px-3 py-2 text-xs">
              <p className="mb-0.5 flex items-center gap-1.5 text-[10px] font-semibold text-muted">
                お知らせ・{formatAnnouncementTime(a.createdAt)}
                {a.notified ? <span className="rounded-full bg-primary/10 px-1.5 text-primary">通知済み</span> : null}
                {recruitmentId && confirmingDeleteId !== a.id ? (
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmingDeleteId(a.id);
                      setError(null);
                    }}
                    className="ml-auto font-semibold text-muted hover:text-red-600"
                  >
                    削除
                  </button>
                ) : null}
              </p>
              <p className="whitespace-pre-wrap wrap-anywhere text-foreground">{a.body}</p>
              {confirmingDeleteId === a.id ? (
                <div className="mt-2 flex flex-col gap-1.5 rounded-md bg-white px-2.5 py-2">
                  <p className="text-foreground">
                    このお知らせを削除しますか？スタッフのお知らせ欄からも消えます。
                    {a.notified ? "送ってしまったプッシュ通知・メールは取り消せません。" : ""}
                  </p>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmingDeleteId(null)}
                      className="rounded-lg border border-border px-3 py-1"
                    >
                      やめる
                    </button>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => remove(a.id)}
                      className="rounded-lg bg-red-600 px-3 py-1 font-semibold text-white disabled:opacity-50"
                    >
                      {pending ? "削除中…" : "削除する"}
                    </button>
                  </div>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {done ? <p className="text-xs text-primary">{done}</p> : null}
      {error && !open ? <p className="text-xs text-red-600">{error}</p> : null}
      {editable && !open ? (
        <button
          type="button"
          onClick={() => {
            setOpen(true);
            setDone(null);
          }}
          className="self-start text-xs font-semibold text-primary hover:underline"
        >
          ＋お知らせを追加
        </button>
      ) : null}
      {editable && open ? (
        <div className="flex flex-col gap-2 rounded-lg border border-border p-3">
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={3}
            maxLength={1000}
            placeholder="例：集合場所がクラブハウス裏口に変わりました"
            aria-label="お知らせの内容"
            className="w-full rounded-lg border border-border px-3 py-2 text-sm"
          />
          <label className="flex items-start gap-2 text-xs">
            <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} className="mt-0.5" />
            <span>
              エントリーしているスタッフに通知する
              <span className="block text-muted">
                通知しない場合も、スタッフのお知らせ欄には表示されます。必ず見てほしい内容の時だけ通知してください。
              </span>
            </span>
          </label>
          {error ? <p className="text-xs text-red-600">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-lg border border-border px-3 py-1.5 text-xs"
            >
              キャンセル
            </button>
            <button
              type="button"
              disabled={pending || !body.trim()}
              onClick={save}
              className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-50"
            >
              {pending ? "追加中…" : notify ? "追加して通知する" : "追加する"}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function formatAnnouncementTime(iso: string) {
  const d = new Date(new Date(iso).getTime() + 9 * 3600e3);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

// 出勤時間を入力・変更できるシフトか（報告前・解除前で、自社名義か自社の現場に派遣会社が入れたもの）
function canEditShiftTime(s: ShiftRow, isPastDay: boolean) {
  return !isPastDay && Boolean(s.ownShift || s.agencyName) && s.status !== "ON_HOLD" && !s.approvalStatus;
}

type BulkTimeRow = { shiftId: string; undecided: boolean; startTime: string; endTime: string };

// 1日分のスタッフの出勤時間をまとめて入力する（スタート時間がばらばらでもよい）。
// 保存すると時間が変わった人にだけ知らせる（派遣会社のスタッフは派遣会社にもまとめて知らせる）。
function BulkShiftTimeModal({ dateLabel, shifts, onClose }: { dateLabel: string; shifts: ShiftRow[]; onClose: () => void }) {
  const initialRows = (): BulkTimeRow[] =>
    shifts.map((s) => ({
      shiftId: s.id,
      undecided: s.isUndecided || s.isAllDay,
      startTime: s.startTime ?? "",
      endTime: s.endTime ?? "",
    }));
  const [rows, setRows] = useState<BulkTimeRow[]>(initialRows);
  const [allStart, setAllStart] = useState("");
  const [allEnd, setAllEnd] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<{ shiftId: string; labels: string[] }[] | null>(null);
  const [savedCount, setSavedCount] = useState(0);
  const [pending, startTransition] = useTransition();
  const shiftById = new Map(shifts.map((s) => [s.id, s]));

  function update(shiftId: string, patch: Partial<BulkTimeRow>) {
    setRows((prev) => prev.map((r) => (r.shiftId === shiftId ? { ...r, ...patch } : r)));
    setConflicts(null);
  }

  function applyAll() {
    if (!allStart || !allEnd) {
      setError("全員に入れる開始時刻と終了時刻を入力してください。");
      return;
    }
    setError(null);
    setRows((prev) => prev.map((r) => ({ ...r, undecided: false, startTime: allStart, endTime: allEnd })));
    setConflicts(null);
  }

  // 元の値から変わった行だけ送る
  function changedRows(only?: Set<string>) {
    return rows.filter((r) => {
      if (only && !only.has(r.shiftId)) return false;
      const s = shiftById.get(r.shiftId)!;
      const wasUndecided = s.isUndecided || s.isAllDay;
      if (r.undecided) return !wasUndecided;
      return wasUndecided || r.startTime !== (s.startTime ?? "") || r.endTime !== (s.endTime ?? "");
    });
  }

  function save(confirmConflicts: boolean) {
    setError(null);
    const targets = changedRows(confirmConflicts && conflicts ? new Set(conflicts.map((c) => c.shiftId)) : undefined);
    if (targets.length === 0) {
      onClose();
      return;
    }
    const missing = targets.find((r) => !r.undecided && (!r.startTime || !r.endTime));
    if (missing) {
      setError(`${shiftById.get(missing.shiftId)?.staffName}さんの開始時刻と終了時刻を入力してください。`);
      return;
    }
    startTransition(async () => {
      const result = await bulkUpdateShiftTimesAction(
        targets.map((r) => ({
          shiftId: r.shiftId,
          startTime: r.undecided ? null : r.startTime,
          endTime: r.undecided ? null : r.endTime,
          isAllDay: false,
          isUndecided: r.undecided,
          confirmedDespiteConflict: confirmConflicts,
        })),
      );
      setSavedCount((n) => n + result.updatedCount);
      if (result.errors.length > 0) {
        setError(result.errors.map((e) => `${shiftById.get(e.shiftId)?.staffName}さん：${e.reason}`).join("\n"));
        return;
      }
      if (result.conflicts.length > 0) {
        setConflicts(result.conflicts);
        return;
      }
      onClose();
    });
  }

  return (
    <Modal title="出勤時間をまとめて入力" onClose={onClose}>
      <div className="flex flex-col gap-3">
        <p className="text-sm">{dateLabel}</p>
        <div className="flex flex-col gap-2 rounded-lg bg-background p-3">
          <p className="text-xs font-semibold text-muted">全員に同じ時間を入れる</p>
          <div className="flex gap-2">
            <Field label="開始">
              <input
                type="time"
                value={allStart}
                onChange={(e) => setAllStart(e.target.value)}
                aria-label="全員の開始時刻"
                className="w-full min-w-0 rounded-lg border border-border bg-white px-2 py-1.5 text-sm"
              />
            </Field>
            <Field label="終了">
              <input
                type="time"
                value={allEnd}
                onChange={(e) => setAllEnd(e.target.value)}
                aria-label="全員の終了時刻"
                className="w-full min-w-0 rounded-lg border border-border bg-white px-2 py-1.5 text-sm"
              />
            </Field>
          </div>
          <button
            type="button"
            onClick={applyAll}
            className="rounded-lg border border-primary bg-white px-3 py-1.5 text-xs font-semibold text-primary"
          >
            全員に入れる
          </button>
        </div>

        <ul className="flex flex-col divide-y divide-border/60">
          {rows.map((r) => {
            const s = shiftById.get(r.shiftId)!;
            const conflict = conflicts?.find((c) => c.shiftId === r.shiftId);
            return (
              <li key={r.shiftId} data-bulk-row={s.staffName} className="flex flex-col gap-1.5 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate text-sm font-semibold">
                    {s.staffName}
                    {s.agencyName ? <span className="ml-1.5 text-[10px] font-medium text-violet-700">派遣：{s.agencyName}</span> : null}
                  </span>
                  <label className="flex shrink-0 items-center gap-1 text-xs text-muted">
                    <input type="checkbox" checked={r.undecided} onChange={(e) => update(r.shiftId, { undecided: e.target.checked })} />
                    時間未定
                  </label>
                </div>
                {!r.undecided ? (
                  <div className="flex items-center gap-2">
                    <input
                      type="time"
                      value={r.startTime}
                      onChange={(e) => update(r.shiftId, { startTime: e.target.value })}
                      aria-label={`${s.staffName}さんの開始時刻`}
                      className="w-full min-w-0 rounded-lg border border-border px-2 py-1.5 text-sm"
                    />
                    <span className="text-muted">〜</span>
                    <input
                      type="time"
                      value={r.endTime}
                      onChange={(e) => update(r.shiftId, { endTime: e.target.value })}
                      aria-label={`${s.staffName}さんの終了時刻`}
                      className="w-full min-w-0 rounded-lg border border-border px-2 py-1.5 text-sm"
                    />
                  </div>
                ) : null}
                {conflict ? (
                  <p className="rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-900">
                    この日は {conflict.labels.join("・")} のシフトもあり、時間が近いか重なっています。
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>

        {conflicts ? (
          <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            {savedCount > 0 ? `${savedCount}名分は保存して通知しました。` : ""}
            時間が近い・重なっている人がいます。このまま変更しますか？
          </p>
        ) : null}
        {error ? <p className="whitespace-pre-wrap wrap-anywhere text-sm text-red-600">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-border px-4 py-2 text-sm">
            キャンセル
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={() => save(Boolean(conflicts))}
            className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50"
          >
            {pending ? "保存中…" : conflicts ? "このまま変更して通知する" : "保存して通知する"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function plannedTimeLabel(s: Pick<ShiftRow, "isAllDay" | "isUndecided" | "startTime" | "endTime">) {
  if (s.isAllDay) return "終日";
  if (s.isUndecided) return "未定";
  return timeRangeLabel(s.startTime, s.endTime);
}

// 出勤時間の入力・変更（「時間未定」で作ったシフトに、決まった時間を入れる等）。
// 変更したらスタッフ本人に毎回通知する（見逃すと遅刻につながるため選ばせない）。
function EditShiftTimeButton({ shift }: { shift: ShiftRow }) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  // 「終日」は作成時に選べない（時間未定と同じ扱い）ため、ここでも時間指定か未定の2択
  const [mode, setMode] = useState<"TIMED" | "UNDECIDED">("TIMED");
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [conflicts, setConflicts] = useState<{ id: string; label: string }[] | null>(null);

  function start() {
    setMode(shift.isAllDay || shift.isUndecided ? "UNDECIDED" : "TIMED");
    setStartTime(shift.startTime ?? "");
    setEndTime(shift.endTime ?? "");
    setError(null);
    setConflicts(null);
    setOpen(true);
  }

  function save(confirmedDespiteConflict = false) {
    setError(null);
    if (mode === "TIMED" && (!startTime || !endTime)) {
      setError("開始時刻と終了時刻を入力してください。");
      return;
    }
    startTransition(async () => {
      const result = await updateShiftTimeAction({
        shiftId: shift.id,
        startTime: mode === "TIMED" ? startTime : null,
        endTime: mode === "TIMED" ? endTime : null,
        isAllDay: false,
        isUndecided: mode === "UNDECIDED",
        confirmedDespiteConflict,
      });
      if (result.status === "error") {
        setError(result.reason);
        return;
      }
      if (result.status === "conflict") {
        setConflicts(result.conflicts);
        return;
      }
      setOpen(false);
    });
  }

  return (
    <>
      <button
        type="button"
        onClick={start}
        title="出勤時間を入力・変更"
        className={`flex w-fit items-center gap-1 rounded-md px-1.5 py-0.5 text-left hover:bg-primary/10 ${
          shift.isUndecided ? "font-semibold text-orange-700" : "text-muted"
        }`}
      >
        {shift.reportedTimeLabel ?? plannedTimeLabel(shift)}
        <svg viewBox="0 0 20 20" fill="none" className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true">
          <path d="M13.5 3.5l3 3L7 16H4v-3l9.5-9.5z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
        </svg>
      </button>
      {open ? (
        <Modal title="出勤時間を入力" onClose={() => setOpen(false)}>
          <div className="flex flex-col gap-3">
            <p className="text-sm">
              {shift.staffName}さん・{shift.date.slice(5).replace("-", "/")}
              {shift.taskName ? `・${shift.taskName}` : ""}
            </p>
            <div className="flex gap-2 text-sm">
              {(
                [
                  ["TIMED", "時間を指定"],
                  ["UNDECIDED", "時間未定"],
                ] as const
              ).map(([value, label]) => (
                <label
                  key={value}
                  className={`flex flex-1 cursor-pointer items-center justify-center rounded-lg border px-2 py-2 text-xs font-semibold ${
                    mode === value ? "border-primary bg-primary/10 text-primary" : "border-border text-muted"
                  }`}
                >
                  <input
                    type="radio"
                    name={`shift-time-mode-${shift.id}`}
                    value={value}
                    checked={mode === value}
                    onChange={() => {
                      setMode(value);
                      setConflicts(null);
                    }}
                    className="sr-only"
                  />
                  {label}
                </label>
              ))}
            </div>
            {mode === "TIMED" ? (
              <div className="flex gap-3">
                <Field label="開始時刻">
                  <input
                    type="time"
                    value={startTime}
                    onChange={(e) => {
                      setStartTime(e.target.value);
                      setConflicts(null);
                    }}
                    className="w-full min-w-0 rounded-lg border border-border px-3 py-2 text-sm"
                  />
                </Field>
                <Field label="終了時刻">
                  <input
                    type="time"
                    value={endTime}
                    onChange={(e) => {
                      setEndTime(e.target.value);
                      setConflicts(null);
                    }}
                    className="w-full min-w-0 rounded-lg border border-border px-3 py-2 text-sm"
                  />
                </Field>
              </div>
            ) : null}
            {conflicts ? (
              <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                この日は {conflicts.map((c) => c.label).join("・")} のシフトもあり、時間が近いか重なっています。このまま変更しますか？
              </div>
            ) : null}
            {error ? <p className="text-sm text-red-600">{error}</p> : null}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-lg border border-border px-4 py-2 text-sm"
              >
                キャンセル
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => save(Boolean(conflicts))}
                className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50"
              >
                {pending ? "保存中…" : conflicts ? "このまま変更して通知する" : "保存して通知する"}
              </button>
            </div>
          </div>
        </Modal>
      ) : null}
    </>
  );
}

type ShiftCancelPreview = Awaited<ReturnType<typeof previewShiftCancellationAction>>;

// 解除の確認。依頼主の現場のシフトは理由（依頼主都合／自社都合）を毎回選ばせ、
// 依頼主都合ならキャンセル規定からキャンセル料を計算して記録する（電話で取り
// 消しを受けた場合もキャンセル料の計算と請求のために残す）。調整中のシフト（依頼主の
// 取り消し済み）も同じ画面で、依頼主都合とキャンセル料が最初から入っている。
function CancelShiftButton({ shiftId, staffName }: { shiftId: string; staffName: string }) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ShiftCancelPreview | null>(null);
  const [reason, setReason] = useState<"CLIENT" | "OWN" | null>(null);
  // キャンセル料は規定から出る目安（請求書を作る時に入れるか決める）。ここではメモだけ書く
  const [fee, setFee] = useState("0");
  const [note, setNote] = useState("");
  const [handling, setHandling] = useState<"HOLD" | "RELEASE">("HOLD");
  const [notifyStaff, setNotifyStaff] = useState(true);
  // 「別の勤務先に振り替える」：元のシフトは解除と同じ扱いで解除し、同じ日に別の勤務先のシフトを作る
  const [transfer, setTransfer] = useState(false);
  const [targets, setTargets] = useState<Awaited<ReturnType<typeof listTransferTargetsAction>> | null>(null);
  const [transferTo, setTransferTo] = useState<string | null>(null);
  const [transferTask, setTransferTask] = useState("");
  const [transferStart, setTransferStart] = useState("09:00");
  const [transferEnd, setTransferEnd] = useState("18:00");
  const [transferUndecided, setTransferUndecided] = useState(false);
  function chooseTransfer(on: boolean) {
    setTransfer(on);
    if (on && !targets) {
      listTransferTargetsAction(shiftId)
        .then((t) => {
          setTargets(t);
          setTransferStart(t.startTime ?? "09:00");
          setTransferEnd(t.endTime ?? "18:00");
          setTransferUndecided(t.isUndecided);
        })
        .catch(() => setError("勤務先の一覧を取得できませんでした。"));
    }
  }

  function start() {
    setOpen(true);
    setError(null);
    setReason(null);
    setPreview(null);
    setTransfer(false);
    setTransferTo(null);
    setNote("");
    startTransition(async () => {
      try {
        const p = await previewShiftCancellationAction(shiftId);
        setPreview(p);
        if (p.status === "ON_HOLD") {
          setReason("CLIENT");
          setFee(String(p.recordedFee ?? 0));
          setHandling("RELEASE");
        } else {
          setFee(String(p.suggestedFee));
          setHandling(p.defaultStaffHandling);
        }
      } catch {
        setError("シフトの情報を取得できませんでした。");
      }
    });
  }

  const isHeld = preview?.status === "ON_HOLD";
  const needsReason = Boolean(preview?.isClientShift) || isHeld;
  const releasing = !transfer && (needsReason ? reason === "OWN" || handling === "RELEASE" : true);
  const transferReady =
    transfer && transferTo !== null && (transferUndecided || (Boolean(transferStart) && Boolean(transferEnd) && transferEnd !== transferStart));
  const transferTaskNames = targets?.options.find((o) => o.id === transferTo)?.taskNames ?? [];

  function confirm() {
    setError(null);
    if (transfer) {
      startTransition(async () => {
        const result = await transferShiftAction(shiftId, {
          reason: needsReason ? (reason ?? undefined) : "OWN",
          feeAmount: reason === "CLIENT" ? Number(fee) || 0 : undefined,
          note,
          companyRelationshipId: transferTo ?? "",
          taskName: transferTask,
          startTime: transferUndecided ? null : transferStart,
          endTime: transferUndecided ? null : transferEnd,
          isUndecided: transferUndecided,
        });
        if (result.status === "error") {
          setError(result.reason);
          return;
        }
        setOpen(false);
      });
      return;
    }
    startTransition(async () => {
      const result = await cancelShiftAction(
        shiftId,
        {
          reason: needsReason ? (reason ?? undefined) : "OWN",
          feeAmount: reason === "CLIENT" ? Number(fee) || 0 : undefined,
          hold: reason === "CLIENT" && handling === "HOLD",
          notifyStaff: releasing && notifyStaff,
          note,
        },
      );
      if (result.status === "error") {
        setError(result.reason);
        return;
      }
      setOpen(false);
    });
  }

  return (
    <>
      <button
        type="button"
        onClick={start}
        aria-label="シフトを解除"
        title="シフトを解除"
        className="flex h-6 w-6 items-center justify-center rounded-full text-muted hover:bg-red-50 hover:text-red-600"
      >
        ✕
      </button>
      {open ? (
        <Modal title="シフトを解除しますか？" onClose={() => setOpen(false)}>
          {!preview && !error ? <p className="mb-4 text-sm text-muted">読み込み中…</p> : null}
          {preview ? (
            <div className="mb-4 flex flex-col gap-3 text-sm">
              <p className="text-muted">
                {`${staffName}さんのこのシフトを解除します。この操作は元に戻せません。`}
              </p>
              {isHeld ? (
                <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  {preview.recordedSource === "CLIENT_APP"
                    ? `${preview.clientName ?? "依頼主"}がオーダーを削除しました（調整中）。`
                    : "依頼主の取り消しを受けて調整中です。"}
                  {preview.recordedRuleBlocked ? "規定ではキャンセル不可の日でした。" : ""}
                </p>
              ) : null}

              {needsReason ? (
                <fieldset className="flex flex-col gap-1">
                  <legend className="mb-1 text-xs font-semibold text-muted">解除の理由（選んでください）</legend>
                  <label className="flex items-center gap-2">
                    <input type="radio" name={`reason-${shiftId}`} checked={reason === "CLIENT"} onChange={() => setReason("CLIENT")} />
                    依頼主都合（電話などで取り消しを受けた）
                  </label>
                  <label className="flex items-center gap-2">
                    <input type="radio" name={`reason-${shiftId}`} checked={reason === "OWN"} onChange={() => setReason("OWN")} />
                    自社都合
                  </label>
                </fieldset>
              ) : null}

              {needsReason && reason === "CLIENT" ? (
                <div className="flex flex-col gap-2 rounded-lg bg-background p-3">
                  <p className="text-xs text-muted">
                    {preview.clientName}のキャンセル規定：{preview.ruleLabel ?? "未設定（いつでもキャンセル可）"}
                  </p>
                  {preview.evaluationKind === "blocked" ? (
                    <p className="text-xs text-amber-800">規定上はキャンセルできない依頼主です。</p>
                  ) : null}
                  <p className="text-xs text-muted" data-testid="cancel-fee-hint">
                    {Number(fee) > 0 ? `規定のキャンセル料は${Number(fee).toLocaleString()}円です。` : ""}
                    キャンセル料は、請求書を作る時に「この月のキャンセル」から入れるか決めます。
                  </p>
                  <fieldset className="flex flex-col gap-1 text-xs">
                    <legend className="mb-1 font-semibold text-muted">スタッフの扱い</legend>
                    <label className="flex items-center gap-2">
                      <input
                        type="radio"
                        name={`handling-${shiftId}`}
                        checked={!transfer && handling === "HOLD"}
                        onChange={() => {
                          setHandling("HOLD");
                          chooseTransfer(false);
                        }}
                      />
                      {isHeld ? "調整中のまま（あとで振り替える）" : "調整中にしておく（あとで振り替えるか休みにするかを決める）"}
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="radio"
                        name={`handling-${shiftId}`}
                        checked={!transfer && handling === "RELEASE"}
                        onChange={() => {
                          setHandling("RELEASE");
                          chooseTransfer(false);
                        }}
                      />
                      休みにする
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="radio"
                        name={`handling-${shiftId}`}
                        checked={transfer}
                        onChange={() => chooseTransfer(true)}
                        data-testid="transfer-radio"
                      />
                      別の勤務先に振り替える
                    </label>
                  </fieldset>
                </div>
              ) : null}

              {!needsReason || reason === "OWN" ? (
                <fieldset className="flex flex-col gap-1 text-xs">
                  <legend className="mb-1 font-semibold text-muted">スタッフの扱い</legend>
                  <label className="flex items-center gap-2">
                    <input type="radio" name={`after-${shiftId}`} checked={!transfer} onChange={() => chooseTransfer(false)} />
                    休みにする
                  </label>
                  <label className="flex items-center gap-2">
                    <input
                      type="radio"
                      name={`after-${shiftId}`}
                      checked={transfer}
                      onChange={() => chooseTransfer(true)}
                      data-testid="transfer-radio"
                    />
                    別の勤務先に振り替える
                  </label>
                </fieldset>
              ) : null}

              {transfer ? (
                <div className="flex flex-col gap-2 rounded-lg border border-primary/30 bg-primary/5 p-3 text-xs" data-testid="transfer-form">
                  {!targets ? (
                    <p className="text-muted">読み込み中…</p>
                  ) : (
                    <>
                      <label className="flex flex-col gap-0.5">
                        <span className="text-muted">振り替える勤務先</span>
                        <select
                          value={transferTo ?? ""}
                          onChange={(e) => {
                            const to = e.target.value === "__none" ? null : e.target.value;
                            const names = targets.options.find((o) => o.id === to)?.taskNames ?? [];
                            setTransferTo(to);
                            // 同じ業務内容があればそのまま、1つしか無ければそれを選んでおく
                            setTransferTask(names.find((n) => n === targets.taskName) ?? (names.length === 1 ? names[0] : ""));
                          }}
                          className="rounded-lg border border-border bg-white px-2 py-1.5 text-sm"
                          data-testid="transfer-to"
                        >
                          {transferTo === null ? <option value="__none">選んでください</option> : null}
                          {targets.options
                            .filter((o) => o.id !== targets.currentRelationshipId)
                            .map((o) => (
                              <option key={o.id || "inhouse"} value={o.id}>
                                {o.name}
                              </option>
                            ))}
                        </select>
                      </label>
                      {transferTaskNames.length > 0 ? (
                        <label className="flex flex-col gap-0.5">
                          <span className="text-muted">業務内容</span>
                          <select
                            value={transferTask}
                            onChange={(e) => setTransferTask(e.target.value)}
                            className="rounded-lg border border-border bg-white px-2 py-1.5 text-sm"
                            data-testid="transfer-task"
                          >
                            <option value="">未定</option>
                            {transferTaskNames.map((n) => (
                              <option key={n} value={n}>
                                {n}
                              </option>
                            ))}
                          </select>
                        </label>
                      ) : null}
                      <label className="flex items-center gap-1.5">
                        <input type="checkbox" checked={transferUndecided} onChange={(e) => setTransferUndecided(e.target.checked)} />
                        時間未定
                      </label>
                      {!transferUndecided ? (
                        <div className="grid grid-cols-2 gap-2">
                          <label className="flex flex-col gap-0.5">
                            <span className="text-muted">開始</span>
                            <input
                              type="time"
                              value={transferStart}
                              onChange={(e) => setTransferStart(e.target.value)}
                              className="rounded-lg border border-border bg-white px-2 py-1.5 text-sm"
                            />
                          </label>
                          <label className="flex flex-col gap-0.5">
                            <span className="text-muted">{transferEnd && transferEnd < transferStart ? "終了（翌日）" : "終了"}</span>
                            <input
                              type="time"
                              value={transferEnd}
                              onChange={(e) => setTransferEnd(e.target.value)}
                              className="rounded-lg border border-border bg-white px-2 py-1.5 text-sm"
                            />
                          </label>
                        </div>
                      ) : null}
                      <p className="text-muted">元のシフトは解除され、同じ日に選んだ勤務先のシフトが作られます。スタッフに「勤務先が変わりました」と通知します。</p>
                    </>
                  )}
                </div>
              ) : null}

              {releasing && (!needsReason || reason !== null) ? (
                <label className="flex items-center gap-2 text-xs">
                  <input type="checkbox" checked={notifyStaff} onChange={(e) => setNotifyStaff(e.target.checked)} />
                  スタッフに「シフトがなくなった（休み）」と通知する
                </label>
              ) : null}

              {!needsReason || reason !== null ? (
                <label className="flex flex-col gap-0.5 text-xs">
                  <span className="text-muted">キャンセルのメモ（請求書・給料明細を作る時に見られます）</span>
                  <textarea
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    rows={2}
                    maxLength={500}
                    placeholder="例：前日17時に電話で取消。本人には連絡済み"
                    className="rounded-lg border border-border px-2 py-1.5 text-sm"
                    data-testid="cancel-shift-note"
                  />
                </label>
              ) : null}
            </div>
          ) : null}
          {error ? <p className="mb-2 text-xs text-red-600">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setOpen(false)} className="rounded-lg border border-border px-4 py-2 text-sm">
              キャンセル
            </button>
            <button
              type="button"
              disabled={pending || !preview || (needsReason && reason === null) || (transfer && !transferReady)}
              onClick={confirm}
              className={`rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 ${transfer ? "bg-primary" : "bg-red-600"}`}
              data-testid="cancel-shift-confirm"
            >
              {transfer
                ? "解除して振り替える"
                : needsReason && reason === "CLIENT" && handling === "HOLD"
                  ? isHeld
                    ? "調整中のままにする"
                    : "調整中にする"
                  : "解除する"}
            </button>
          </div>
        </Modal>
      ) : null}
    </>
  );
}

function ClientOrderRow({
  order,
  assignedShifts,
  history,
  staffOptions,
  isPastDay,
}: {
  order: ClientRecruitmentRow;
  assignedShifts: ShiftRow[];
  history: ShiftHistoryRow[];
  staffOptions: StaffOption[];
  isPastDay?: boolean;
}) {
  const [expanded, setExpanded] = useState(true);
  const remaining = Math.max(order.maxEntries - order.filled, 0);

  return (
    <li className="rounded-lg border border-border p-3">
      <div className="flex items-center justify-between">
        <div>
          <p className="font-semibold">{order.clientCompanyName}</p>
          <p className="text-xs text-muted">
            {order.title} ・ {order.startTime ?? "終日"}
            {order.startTime ? `〜${order.endTime}` : ""}
          </p>
        </div>
        <span className="rounded-md bg-amber-100 px-2 py-1 text-xs font-semibold text-amber-800">
          {order.filled}/{order.maxEntries}名
        </span>
      </div>
      {/* 依頼主が書いた備考・追加の項目（派遣会社がスタッフに伝えるため） */}
      {order.note || order.extraItems.some((i) => i.value.trim()) ? (
        <div className="mt-1 flex flex-col gap-0.5 text-xs text-muted">
          {order.extraItems
            .filter((i) => i.value.trim())
            .map((i) => (
              <p key={i.label} className="whitespace-pre-wrap break-words">
                {i.label}：{i.value}
              </p>
            ))}
          {order.note ? <p className="whitespace-pre-wrap break-words">備考：{order.note}</p> : null}
        </div>
      ) : null}
      {/* 依頼主が書き足したお知らせ（派遣会社は見るだけ） */}
      <RecruitmentAnnouncements announcements={order.announcements} />

      {assignedShifts.length > 0 ? (
        <div className="mt-2">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="flex items-center gap-1 text-xs font-semibold text-muted hover:text-primary"
          >
            <svg
              viewBox="0 0 20 20"
              fill="none"
              className={`h-3 w-3 transition-transform ${expanded ? "rotate-180" : ""}`}
            >
              <path
                d="M5 7.5L10 12.5L15 7.5"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            確定スタッフ（{assignedShifts.length}名）
          </button>
          {expanded ? (
            <ul className="mt-1 flex flex-col text-xs">
              {assignedShifts.map((s) => (
                <li
                  key={s.id}
                  className="grid grid-cols-[1fr_auto] items-center gap-2 border-b border-border/50 py-1.5 last:border-b-0"
                >
                  <span className="truncate font-medium">{s.staffName}</span>
                  {!isPastDay && s.ownShift ? <CancelShiftButton shiftId={s.id} staffName={s.staffName} /> : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {isPastDay ? (
        <p className="mt-2 text-xs text-muted">過去の日付のため変更できません。</p>
      ) : (
        <RecruitmentAssignControls recruitmentId={order.id} remaining={remaining} staffOptions={staffOptions} />
      )}
      <ShiftHistorySection history={history} />
    </li>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div
      className="fixed inset-0 z-20 flex items-center justify-center bg-black/30 px-4 pt-[max(1rem,calc(env(safe-area-inset-top)+0.5rem))] pb-[max(1rem,env(safe-area-inset-bottom))]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {/* スマホのホーム画面アプリでは画面の上端が時計・電池の表示に重なるため、
          上下は安全領域の分あけ、高さは画面内に収める。内容が長いときは
          見出し（✕）を残したまま本文だけスクロールする。 */}
      <div className="flex max-h-popup w-full max-w-2xl flex-col rounded-2xl bg-white shadow-lg">
        <div className="flex shrink-0 items-center justify-between border-b border-border px-4 py-2 sm:px-6">
          <h3 className="font-serif-jp text-lg font-bold text-primary">{title}</h3>
          <button type="button" onClick={onClose} className="-mr-2 px-3 py-2 text-muted">
            ✕
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto p-4 sm:p-6">{children}</div>
      </div>
    </div>
  );
}

// 選択肢を大きくタップできるリスト項目として表示する（チーム/勤務先/スタッフの
// 各ステップで共通）。
function WizardOptionButton({
  label,
  sublabel,
  onClick,
}: {
  label: string;
  sublabel?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center justify-between rounded-xl border border-border bg-white px-4 py-3 text-left text-sm font-medium hover:border-primary hover:text-primary"
    >
      <span>
        {label}
        {sublabel ? <span className="ml-2 text-xs font-normal text-muted">{sublabel}</span> : null}
      </span>
      <span className="text-muted">›</span>
    </button>
  );
}

type AssignStep = "team" | "workplace" | "task" | "staff" | "datetime" | "confirm";

// シフト作成: チーム→勤務先(社内/依頼主)→[業務内容]→スタッフ→日時、の順に
// 1画面ずつ選ばせてから最後に確認画面を出す（オーダー作成の確認画面と同じ
// パターン）。チームは管理者ありきのシフト作成という位置づけのため必須
// （会社にチームが1つもない場合のみ、このステップ自体を飛ばす — オーダー
// 作成と同じ扱い）。業務内容は、選んだ依頼主に単価表(業務内容)が登録されて
// いる場合のみ挟む — 請求書生成時にどの単価を使うか一意に決めるため。
function AssignShiftModal({
  staffOptions,
  teams,
  clients,
  agencyStaffOptions,
  agencyTaskNamesByRelationship,
  placementRates,
  defaultDate,
  defaultStaffUserId,
  sourceRequests = [],
  offRequests = [],
  workRequests = [],
  preselectRequestDates = false,
  onClose,
}: {
  staffOptions: StaffOption[];
  teams: Team[];
  clients: { id: string; name: string }[];
  agencyStaffOptions: AgencyStaffOption[];
  agencyTaskNamesByRelationship: Record<string, string[]>;
  placementRates: TaskNameRow[];
  defaultDate: string;
  defaultStaffUserId?: string;
  // シフト希望の行から開いた時の、その希望。同じ申請（1回の申請）で出した日だけを、日付の選択で
  // 薄く色付けする補助に使う（同じスタッフでも、別の申請で出した日には付けない）
  // 申請から開いた時のその申請（スタッフごとにまとめたカードからは複数）
  sourceRequests?: ShiftRequestRow[];
  // 休み希望（選んだスタッフの休み希望の日を日付の選択で薄い赤にする）
  offRequests?: ShiftRequestRow[];
  // 出勤希望（申請から開いていない時も、選んだスタッフの出勤希望の日を青枠にする）
  workRequests?: ShiftRequestRow[];
  preselectRequestDates?: boolean;
  onClose: () => void;
}) {
  const [teamId, setTeamId] = useState("");
  const [companyRelationshipId, setCompanyRelationshipId] = useState("");
  // 連携済み派遣会社の配属済みスタッフを選んだ場合のみセットされる。この場合
  // 作られるシフトの実体は派遣会社側の通常のCLIENT-sourceシフトと同じになる
  // （companyIdは派遣会社側、単価も派遣会社側の管理のまま）ため、companyId
  // 相当の判定は「社内」「依頼主から選択」とは別軸として持つ。
  const [agencyRelationshipId, setAgencyRelationshipId] = useState("");
  const [taskName, setTaskName] = useState("");
  // 手当（帯同手当など）。前もってわかっている日は、シフトを作る時に付けておける
  const [allowanceOptions, setAllowanceOptions] = useState<AllowanceOption[]>([]);
  const [allowanceSelection, setAllowanceSelection] = useState<AllowanceSelection>({});
  useEffect(() => {
    listAllowanceOptionsAction()
      .then((list) => setAllowanceOptions(list))
      .catch(() => setAllowanceOptions([]));
  }, []);
  const allowanceMissing = missingAmounts(allowanceSelection, allowanceOptions);
  // このモーダル内で新しく追加した業務名（サーバー側のplacementRates propは
  // ページ全体のrevalidateを待たないと更新されないので、追加直後にその場で
  // 選べるようローカルにも保持しておく）。revalidate後はplacementRates側にも
  // 同じ業務名が反映されるため、taskName単位でまとめて重複を除く。
  const [extraTaskNames, setExtraTaskNames] = useState<TaskNameRow[]>([]);
  const allTaskNames = [...placementRates, ...extraTaskNames];
  const clientTaskOptions = Array.from(
    new Map(
      allTaskNames
        .filter((r) => r.companyRelationshipId === (companyRelationshipId || null))
        .map((r) => [r.taskName, r]),
    ).values(),
  );
  // 派遣会社の単価表は依頼主側からは見えない（オーナー限定）ため、代わりに
  // この関係で過去に使われた業務内容名だけをピッカーとして出す。
  const agencyTaskOptions = agencyTaskNamesByRelationship[agencyRelationshipId] ?? [];
  const agencyOptions = Array.from(
    new Map(agencyStaffOptions.map((s) => [s.companyRelationshipId, s.agencyName])).entries(),
  ).map(([id, name]) => ({ id, name }));
  // シフト希望の一覧から「このスタッフ・この日でシフト作成」を選んだ場合は
  // スタッフが既に確定しているので、スタッフ選択ステップ自体を飛ばす。
  const steps: AssignStep[] = [
    ...(teams.length > 0 ? (["team"] as const) : []),
    "workplace",
    "task",
    ...(defaultStaffUserId ? [] : (["staff"] as const)),
    "datetime",
    "confirm",
  ];
  const [step, setStep] = useState<AssignStep>(steps[0]);
  const [clientSearch, setClientSearch] = useState("");
  const [staffUserId, setStaffUserId] = useState(defaultStaffUserId ?? "");
  // 「シフトを作る」から開いた時は、その申請のこれからの日を最初から選んでおく（入れない日だけ外す）
  const requestFutureDates = [...new Set(sourceRequests.flatMap((r) => r.dates))].filter((d) => d >= todayJst()).sort();
  const [dates, setDates] = useState<string[]>(
    preselectRequestDates && requestFutureDates.length > 0 ? requestFutureDates : [defaultDate],
  );
  const [startTime, setStartTime] = useState("09:00");
  const [endTime, setEndTime] = useState("18:00");
  const [isUndecided, setIsUndecided] = useState(false);
  const [note, setNote] = useState("");
  const [conflictsByDate, setConflictsByDate] = useState<
    { date: string; conflicts: ShiftConflict[] }[] | null
  >(null);
  const [offRequestDates, setOffRequestDates] = useState<string[] | null>(null);
  // 休み希望の日ごとの「確認済み」（全部の日を確認済みにするか外すと作成できる）
  const [offConfirmedDates, setOffConfirmedDates] = useState<Set<string>>(new Set());
  const [overrideChecked, setOverrideChecked] = useState(false);
  // 確認画面で「この日は外す」：その日だけ選択から外す（日付の画面に戻らなくていい）
  function removeOffDate(date: string) {
    setDates((prev) => prev.filter((d) => d !== date));
    setOffConfirmedDates((prev) => {
      const next = new Set(prev);
      next.delete(date);
      return next;
    });
    setOffRequestDates((prev) => {
      const next = (prev ?? []).filter((d) => d !== date);
      return next.length > 0 ? next : null;
    });
  }
  const allOffHandled = offRequestDates === null || offRequestDates.every((d) => offConfirmedDates.has(d));
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [showNewTaskForm, setShowNewTaskForm] = useState(false);
  const [newTaskName, setNewTaskName] = useState("");
  const [newTaskPending, startNewTaskTransition] = useTransition();

  function submitNewTask() {
    if (!newTaskName.trim()) return;
    startNewTaskTransition(async () => {
      const rate = await registerPlacementTaskNameAction({
        teamId: teamId || undefined,
        companyRelationshipId: companyRelationshipId || undefined,
        taskName: newTaskName.trim(),
      });
      setExtraTaskNames((prev) => [
        ...prev,
        { id: rate.id, companyRelationshipId: companyRelationshipId || null, taskName: rate.taskName },
      ]);
      setTaskName(rate.taskName);
      setShowNewTaskForm(false);
      setNewTaskName("");
      goNext();
    });
  }

  function goBack() {
    const i = steps.indexOf(step);
    if (i > 0) setStep(steps[i - 1]);
  }
  function goNext() {
    const i = steps.indexOf(step);
    if (i < steps.length - 1) setStep(steps[i + 1]);
  }

  // 確認画面で重複を検出した後、戻って日付や時間を変更したら、前回の重複
  // チェック結果は古くなるので破棄する（次の送信時にサーバー側で選び直した
  // 内容に対して再チェックされる）。
  function clearStaleConflicts() {
    setConflictsByDate(null);
    setOverrideChecked(false);
    setOffRequestDates(null);
    setOffConfirmedDates(new Set());
  }

  function toggleDate(d: string) {
    setDates((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d].sort()));
    clearStaleConflicts();
  }

  function submit() {
    setError(null);
    if (allowanceMissing.length > 0) {
      setError(`「${allowanceMissing.join("」「")}」の金額を入れてください。`);
      return;
    }
    startTransition(async () => {
      try {
        const overridesByDate = conflictsByDate
          ? Object.fromEntries(conflictsByDate.map((c) => [c.date, c.conflicts.map((x) => x.id)]))
          : undefined;
        const result = await createAssignedShiftAction({
          // 派遣会社の配属済みスタッフのシフトは派遣会社側の記録になるため、
          // 依頼主自身のチームには紐付けない。
          teamId: agencyRelationshipId ? undefined : teamId || undefined,
          staffUserId,
          dates,
          startTime: isUndecided ? null : startTime,
          endTime: isUndecided ? null : endTime,
          isAllDay: false,
          isUndecided,
          note: note || undefined,
          companyRelationshipId: companyRelationshipId || undefined,
          viaAgencyRelationshipId: agencyRelationshipId || undefined,
          taskName: taskName || undefined,
          overridesByDate,
          confirmedOffDates: offRequestDates?.filter((d) => offConfirmedDates.has(d)),
          allowances: agencyRelationshipId ? undefined : selectionToItems(allowanceSelection),
        });
        if (result.status === "off_request") {
          setOffRequestDates(result.offRequestDates);
          setOffConfirmedDates(new Set());
        } else if (result.status === "conflict") {
          setConflictsByDate(result.conflictsByDate);
          setOverrideChecked(false);
        } else {
          onClose();
        }
      } catch {
        setError("作成に失敗しました。");
      }
    });
  }

  const teamName = teams.find((t) => t.id === teamId)?.name;
  const workplaceName = agencyRelationshipId
    ? agencyOptions.find((a) => a.id === agencyRelationshipId)?.name
    : companyRelationshipId
      ? clients.find((c) => c.id === companyRelationshipId)?.name
      : "社内";
  const staffName = staffOptions.find((s) => s.id === staffUserId)?.name;
  // 誰のシフトを作っているのか、どの段階でも分かるように見出しに名前を出す
  const assignTitle = staffName ? `${staffName}さんのシフトを作成` : "シフトを作成";
  // 同じ申請で希望した日（日付の選択の補助として薄く色を付ける）。スタッフを選び直したら付けない
  // 申請から開いた時はその申請の日だけ、それ以外は選んだスタッフの出勤希望の日すべて
  const fromSourceRequest = sourceRequests.length > 0 && sourceRequests.every((r) => r.staffUserId === staffUserId);
  const staffWorkRequests = staffUserId ? workRequests.filter((r) => r.staffUserId === staffUserId) : [];
  const shownWorkRequests = fromSourceRequest ? sourceRequests : staffWorkRequests;
  const requestedDates = shownWorkRequests.flatMap((r) => r.dates);
  // 備考ごとに枠の色を分ける（備考なし＝青、備考ごとに紫・橙・水色）
  const workColors = buildWorkRequestColors(shownWorkRequests);
  // 選んだスタッフの休み希望（シフトはスタッフごとに作るので、その人の休みたい日が分かるように）
  const staffOffRequests = staffUserId ? offRequests.filter((r) => r.staffUserId === staffUserId) : [];
  const staffOffDates = staffOffRequests.flatMap((r) => r.dates);
  const staffOffNotes = staffOffRequests.map((r) => r.note).filter((n): n is string => Boolean(n));
  // 選んだスタッフのこれからのシフト（シフト作成済みの日を薄い緑に）。スタッフを選ぶたびに読み込む
  const [staffShiftDates, setStaffShiftDates] = useState<{ staffUserId: string; dates: string[] } | null>(null);
  useEffect(() => {
    if (!staffUserId) return;
    let cancelled = false;
    getStaffUpcomingShiftDatesAction(staffUserId)
      .then((ds) => {
        if (!cancelled) setStaffShiftDates({ staffUserId, dates: ds });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [staffUserId]);
  const shiftDatesForStaff = staffShiftDates?.staffUserId === staffUserId ? staffShiftDates.dates : [];
  const dateLabels = dates.map((d) => {
    const dt = new Date(d + "T00:00:00Z");
    return `${dt.getUTCMonth() + 1}月${dt.getUTCDate()}日（${WEEKDAYS[dt.getUTCDay()]}）`;
  });
  // 選んだチームの主な取引先を上に出す（絞り込みはしない — チーム外の
  // 依頼主向けに単発でシフトを作ることもあるため、検索すれば全依頼主に
  // 引き続きアクセスできる）。
  const teamClientIds = teams.find((t) => t.id === teamId)?.clientIds ?? [];
  const filteredClients = clients
    .filter((c) => c.name.includes(clientSearch))
    .sort((a, b) => Number(teamClientIds.includes(b.id)) - Number(teamClientIds.includes(a.id)));
  // 選んだチームのメンバーを上に出す（絞り込みはしない — 依頼主選択と
  // 同じ考え方。チーム外のスタッフに単発でシフトを作ることもあるため）。
  const teamStaffIds = teams.find((t) => t.id === teamId)?.staffIds ?? [];
  const sortedStaffOptions = [...staffOptions].sort(
    (a, b) => Number(teamStaffIds.includes(b.id)) - Number(teamStaffIds.includes(a.id)),
  );

  const backButton =
    steps.indexOf(step) > 0 ? (
      <button type="button" onClick={goBack} className="-mt-1 self-start text-xs text-muted hover:text-primary">
        ＜ 戻る
      </button>
    ) : null;

  if (step === "team") {
    return (
      <Modal title={assignTitle} onClose={onClose}>
        <div className="flex flex-col gap-3">
          <h3 className="font-serif-jp text-lg font-semibold">どのチームのシフトを作成しますか？</h3>
          <div className="flex flex-col gap-2">
            {teams.map((t) => (
              <WizardOptionButton
                key={t.id}
                label={t.name}
                onClick={() => {
                  setTeamId(t.id);
                  goNext();
                }}
              />
            ))}
          </div>
        </div>
      </Modal>
    );
  }

  if (step === "workplace") {
    return (
      <Modal title={assignTitle} onClose={onClose}>
        <div className="flex flex-col gap-3">
          {backButton}
          <h3 className="font-serif-jp text-lg font-semibold">勤務先を選択</h3>
          <WizardOptionButton
            label="社内（自社スタッフとして勤務）"
            onClick={() => {
              setCompanyRelationshipId("");
              setAgencyRelationshipId("");
              setTaskName("");
              setStep("task");
            }}
          />
          {agencyOptions.length > 0 ? (
            <>
              <p className="mt-1 text-xs text-muted">派遣会社の配属済みスタッフから選択</p>
              <div className="flex flex-col gap-2">
                {agencyOptions.map((a) => (
                  <WizardOptionButton
                    key={a.id}
                    label={a.name}
                    onClick={() => {
                      setCompanyRelationshipId("");
                      setAgencyRelationshipId(a.id);
                      setTaskName("");
                      setStep("task");
                    }}
                  />
                ))}
              </div>
            </>
          ) : null}
          {clients.length > 0 ? (
            <>
              <p className="mt-1 text-xs text-muted">依頼主から選択</p>
              <input
                type="text"
                value={clientSearch}
                onChange={(e) => setClientSearch(e.target.value)}
                placeholder="依頼主名で検索"
                className="w-full rounded-lg border border-border px-3 py-2 text-sm"
              />
              <div className="flex max-h-64 flex-col gap-2 overflow-y-auto">
                {filteredClients.map((c) => (
                  <WizardOptionButton
                    key={c.id}
                    label={c.name}
                    onClick={() => {
                      setCompanyRelationshipId(c.id);
                      setAgencyRelationshipId("");
                      setTaskName("");
                      setStep("task");
                    }}
                  />
                ))}
              </div>
            </>
          ) : null}
        </div>
      </Modal>
    );
  }

  if (step === "task" && agencyRelationshipId) {
    // 派遣会社の単価表は依頼主側から見えないため、過去に使った業務内容名
    // からの選択／自由入力のみ（単価表への登録は行わない — 派遣会社側で
    // 業務報告提出時に自動的に登録される既存の仕組みに任せる）。
    return (
      <Modal title={assignTitle} onClose={onClose}>
        <div className="flex flex-col gap-3">
          {backButton}
          <h3 className="font-serif-jp text-lg font-semibold">{workplaceName}・業務内容を選択</h3>
          <div className="flex flex-col gap-2">
            {agencyTaskOptions.map((name) => (
              <WizardOptionButton
                key={name}
                label={name}
                onClick={() => {
                  setTaskName(name);
                  goNext();
                }}
              />
            ))}
          </div>
          <div className="flex flex-col gap-2 rounded-xl border border-dashed border-border p-3">
            <input
              type="text"
              value={newTaskName}
              onChange={(e) => setNewTaskName(e.target.value)}
              placeholder="業務内容（例：キャディ業務）"
              className="rounded-lg border border-border px-3 py-2 text-sm"
            />
            <button
              type="button"
              disabled={!newTaskName.trim()}
              onClick={() => {
                setTaskName(newTaskName.trim());
                setNewTaskName("");
                goNext();
              }}
              className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
            >
              この業務内容にして次へ
            </button>
          </div>
        </div>
      </Modal>
    );
  }

  if (step === "task") {
    return (
      <Modal title={assignTitle} onClose={onClose}>
        <div className="flex flex-col gap-3">
          {backButton}
          <h3 className="font-serif-jp text-lg font-semibold">{workplaceName}・業務内容を選択</h3>
          <div className="flex flex-col gap-2">
            {clientTaskOptions.map((r) => (
              <WizardOptionButton
                key={r.id}
                label={r.taskName}
                onClick={() => {
                  setTaskName(r.taskName);
                  goNext();
                }}
              />
            ))}
          </div>

          {showNewTaskForm ? (
            <div className="flex flex-col gap-2 rounded-xl border border-dashed border-border p-3">
              <input
                type="text"
                value={newTaskName}
                onChange={(e) => setNewTaskName(e.target.value)}
                placeholder="業務内容（例：キャディ業務）"
                className="rounded-lg border border-border px-3 py-2 text-sm"
              />
              <button
                type="button"
                disabled={newTaskPending || !newTaskName.trim()}
                onClick={submitNewTask}
                className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
              >
                この業務内容を追加して次へ
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setShowNewTaskForm(true)}
              className="flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-border px-3 py-2.5 text-xs font-semibold text-muted hover:border-primary hover:text-primary"
            >
              ＋ 新しい業務内容を追加する
            </button>
          )}

          {clientTaskOptions.length === 0 && !showNewTaskForm ? (
            <button
              type="button"
              onClick={() => {
                setTaskName("");
                goNext();
              }}
              className="text-xs text-muted hover:text-primary"
            >
              業務内容を選ばずに次へ
            </button>
          ) : null}
        </div>
      </Modal>
    );
  }

  if (step === "staff") {
    return (
      <Modal title={assignTitle} onClose={onClose}>
        <div className="flex flex-col gap-3">
          {backButton}
          <h3 className="font-serif-jp text-lg font-semibold">
            {workplaceName}
            {taskName ? `・${taskName}` : ""}・スタッフを選択
          </h3>
          <div className="flex max-h-96 flex-col gap-2 overflow-y-auto">
            {(agencyRelationshipId
              ? agencyStaffOptions.filter((s) => s.companyRelationshipId === agencyRelationshipId)
              : sortedStaffOptions.map((s) => ({
                  staffUserId: s.id,
                  staffName: s.viaAgencyRelationshipName ? `${s.name}（${s.viaAgencyRelationshipName}）` : s.name,
                }))
            ).map((s) => (
              <WizardOptionButton
                key={s.staffUserId}
                label={s.staffName}
                onClick={() => {
                  setStaffUserId(s.staffUserId);
                  goNext();
                }}
              />
            ))}
          </div>
        </div>
      </Modal>
    );
  }

  if (step === "datetime") {
    return (
      <Modal title={assignTitle} onClose={onClose}>
        <div className="flex flex-col gap-3">
          {backButton}
          <h3 className="font-serif-jp text-lg font-semibold">
            {workplaceName}
            {taskName ? `・${taskName}` : ""}・{staffName}
          </h3>

          <label className="flex items-center gap-1 text-xs">
            <input
              type="checkbox"
              checked={isUndecided}
              onChange={(e) => {
                setIsUndecided(e.target.checked);
                clearStaleConflicts();
              }}
            />
            時間未定
          </label>
          {!isUndecided ? (
            <div className="flex flex-col gap-2 sm:flex-row sm:gap-3">
              <Field label="開始時刻">
                <input
                  type="time"
                  value={startTime}
                  onChange={(e) => {
                    setStartTime(e.target.value);
                    clearStaleConflicts();
                  }}
                  className="w-full min-w-0 rounded-lg border border-border px-3 py-2 text-sm"
                />
              </Field>
              <Field label="終了時刻">
                <input
                  type="time"
                  value={endTime}
                  onChange={(e) => {
                    setEndTime(e.target.value);
                    clearStaleConflicts();
                  }}
                  className="w-full min-w-0 rounded-lg border border-border px-3 py-2 text-sm"
                />
              </Field>
            </div>
          ) : null}

          <div className="flex flex-col gap-1 text-xs text-foreground/80">
            <span>日付を選択（複数選択可）</span>
            <MiniCalendarMultiSelect
              selected={dates}
              onToggle={toggleDate}
              initialDate={[...dates].sort()[0] ?? defaultDate}
              highlighted={requestedDates}
              highlightRings={workColors.byDate}
              offDates={staffOffDates}
              shiftDates={shiftDatesForStaff}
            />
            {requestedDates.length > 0 ? (
              <div className="flex flex-col gap-0.5" data-testid="work-legend">
                <span className="text-[11px] text-muted">
                  {fromSourceRequest && sourceRequests.length === 1 ? `${staffName}さんが同じ申請で希望した日` : `${staffName}さんの出勤希望`}
                </span>
                {workColors.legend.map((l) => (
                  <span key={l.ring} className="flex items-start gap-1.5 text-[11px] text-muted">
                    <span className={`mt-0.5 inline-block h-3 w-3 shrink-0 rounded ring-2 ring-inset ${l.ring}`} />
                    {l.label}
                  </span>
                ))}
              </div>
            ) : null}
            {staffOffDates.some((d) => d >= todayJst()) ? (
              <span className="flex items-start gap-1.5 text-[11px] text-muted" data-testid="off-legend">
                <span className="mt-0.5 inline-block h-3 w-3 shrink-0 rounded ring-2 ring-inset ring-red-400" />
                {staffName}さんの休み希望{staffOffNotes.length > 0 ? `（備考：${staffOffNotes.join("／")}）` : ""}
              </span>
            ) : null}
            {shiftDatesForStaff.length > 0 ? (
              <span className="flex items-center gap-1.5 text-[11px] text-muted">
                <span className="inline-block h-3 w-3 rounded bg-green-100" />
                {staffName}さんのシフト作成済みの日
              </span>
            ) : null}
          </div>
          {dates.length === 0 ? (
            <p className="text-xs text-red-600">少なくとも1つ日付を選択してください。</p>
          ) : dates.length > 1 ? (
            <p className="text-xs text-muted">選んだ{dates.length}日分、同じ内容のシフトがそれぞれ作成されます。</p>
          ) : null}

          <Field label="スタッフへの備考（任意）">
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="集合場所・服装・持ち物など"
              rows={3}
              className="w-full rounded-lg border border-border px-3 py-2 text-sm"
            />
          </Field>

          <button
            type="button"
            disabled={dates.length === 0}
            onClick={goNext}
            className="mt-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
          >
            次へ
          </button>
        </div>
      </Modal>
    );
  }

  // step === "confirm"
  return (
    <Modal title={assignTitle} onClose={onClose}>
      <div className="flex flex-col gap-3">
        {backButton}
        <h3 className="font-serif-jp text-lg font-semibold">内容を確認してください</h3>

        <dl className="divide-y divide-border rounded-xl border border-border bg-background/40 text-sm">
          <div className="flex items-center justify-between px-4 py-3">
            <dt className="text-muted">スタッフ</dt>
            <dd className="font-medium">{staffName}</dd>
          </div>
          {teams.length > 0 && !agencyRelationshipId ? (
            <div className="flex items-center justify-between px-4 py-3">
              <dt className="text-muted">チーム</dt>
              <dd className="font-medium">{teamName ?? "指定なし"}</dd>
            </div>
          ) : null}
          <div className="flex items-center justify-between px-4 py-3">
            <dt className="text-muted">勤務先</dt>
            <dd className="font-medium">{workplaceName}</dd>
          </div>
          {taskName ? (
            <div className="flex items-center justify-between px-4 py-3">
              <dt className="text-muted">業務内容</dt>
              <dd className="font-medium">{taskName}</dd>
            </div>
          ) : null}
          <div className="flex items-center justify-between px-4 py-3">
            <dt className="text-muted">時間</dt>
            <dd className="font-medium">{isUndecided ? "時間未定" : `${startTime}〜${endTime}`}</dd>
          </div>
          <div className="px-4 py-3">
            <dt className="mb-1 text-muted">日付（{dates.length}件）</dt>
            <dd className="flex flex-col gap-0.5 font-medium">
              {dateLabels.map((label) => (
                <span key={label}>{label}</span>
              ))}
            </dd>
          </div>
          {note ? (
            <div className="px-4 py-3">
              <dt className="mb-1 text-muted">スタッフへの備考</dt>
              <dd className="font-medium whitespace-pre-wrap wrap-anywhere">{note}</dd>
            </div>
          ) : null}
        </dl>

        {allowanceOptions.length > 0 && !agencyRelationshipId ? (
          <div className="flex flex-col gap-1.5 rounded-xl border border-border px-4 py-3 text-sm" data-testid="assign-allowances">
            <span className="text-xs text-muted">手当（あれば。作るシフト全部に付きます）</span>
            <AllowancePicker options={allowanceOptions} value={allowanceSelection} onChange={setAllowanceSelection} context={{ companyRelationshipId: companyRelationshipId || null }} />
            {allowanceMissing.length > 0 ? <span className="text-xs text-amber-700">「{allowanceMissing.join("」「")}」の金額を入れてください。</span> : null}
          </div>
        ) : null}

        {offRequestDates && !conflictsByDate ? (
          <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-xs text-red-800" data-testid="off-confirm">
            <p className="mb-2 font-semibold">休み希望が出ている日があります。</p>
            <ul className="flex flex-col gap-2">
              {offRequestDates.map((date) => {
                const dt = new Date(`${date}T00:00:00Z`);
                return (
                  <li key={date} className="flex items-center justify-between gap-2" data-testid="off-confirm-row">
                    <span className="font-medium">
                      {dt.getUTCMonth() + 1}月{dt.getUTCDate()}日（{WEEKDAYS[dt.getUTCDay()]}）
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      <label className="flex items-center gap-1">
                        <input
                          type="checkbox"
                          checked={offConfirmedDates.has(date)}
                          onChange={(e) =>
                            setOffConfirmedDates((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(date);
                              else next.delete(date);
                              return next;
                            })
                          }
                        />
                        確認済み
                      </label>
                      <button
                        type="button"
                        onClick={() => removeOffDate(date)}
                        className="rounded-full border border-red-300 bg-white px-2.5 py-1 font-semibold text-red-700 hover:bg-red-100"
                      >
                        この日は外す
                      </button>
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}

        {conflictsByDate ? (
          <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-xs text-red-700">
            <p className="mb-2 font-semibold">他のシフトと重複している日があります。</p>
            <ul className="mb-2 list-disc pl-4">
              {conflictsByDate.map(({ date, conflicts }) => (
                <li key={date}>
                  {date}: {conflicts.map(conflictLabel).join("、")}
                </li>
              ))}
            </ul>
            <label className="flex items-center gap-1">
              <input type="checkbox" checked={overrideChecked} onChange={(e) => setOverrideChecked(e.target.checked)} />
              スタッフ本人と確認済み
            </label>
          </div>
        ) : null}

        {error ? <p className="text-xs text-red-600">{error}</p> : null}

        <button
          type="button"
          disabled={
            pending ||
            !staffUserId ||
            dates.length === 0 ||
            (conflictsByDate !== null && !overrideChecked) ||
            (offRequestDates !== null && !conflictsByDate && !allOffHandled)
          }
          onClick={() => submit()}
          className="rounded-lg bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground disabled:opacity-60"
        >
          {pending
            ? "作成中…"
            : conflictsByDate
              ? "重複を確認のうえ作成する"
              : offRequestDates
                ? "休み希望を確認のうえ作成する"
                : `${dates.length}件のシフトを作成`}
        </button>
      </div>
    </Modal>
  );
}

// オーダーの新規作成 — 自社スタッフ・配属済み派遣スタッフだけが対象の、無料
// の募集。時給等の公開募集専用項目はここでは入力させない（公開募集への
// 切り替え時に別途入力する）。
// 月表示のミニカレンダーで複数日をトグル選択する。「日付を追加」の
// 1件ずつ入力より、カレンダー上で直接クリックできた方が速い。
function MiniCalendarMultiSelect({
  selected,
  onToggle,
  initialDate,
  highlighted = [],
  highlightRings,
  offDates = [],
  shiftDates = [],
}: {
  selected: string[];
  onToggle: (dateStr: string) => void;
  initialDate: string;
  // 薄い緑で塗る日（選んだスタッフのシフトを作成済みの日）
  shiftDates?: string[];
  // 薄く色を付ける日（シフト作成で、選んだスタッフが出勤希望を出している日）
  highlighted?: string[];
  // 出勤希望の枠の色（日付ごと。備考ごとの色分け）。無ければ青
  highlightRings?: Record<string, string>;
  // 薄い赤を付ける日（選んだスタッフが休み希望を出している日。選ぶことはできる）
  offDates?: string[];
}) {
  const [initialYear, initialMonth] = initialDate.split("-").map(Number);
  const [viewYear, setViewYear] = useState(initialYear);
  const [viewMonth, setViewMonth] = useState(initialMonth);
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const highlightedSet = useMemo(() => new Set(highlighted), [highlighted]);
  const offSet = useMemo(() => new Set(offDates), [offDates]);
  const shiftSet = useMemo(() => new Set(shiftDates), [shiftDates]);
  const todayStr = useMemo(() => todayJst(), []);
  const mondayFirst = useMondayFirst();

  const cells = useMemo(() => {
    const startDow = leadingBlankCount(viewYear, viewMonth, mondayFirst);
    const daysInMonth = new Date(Date.UTC(viewYear, viewMonth, 0)).getUTCDate();
    const out: { dateStr: string | null; day: number | null }[] = [];
    for (let i = 0; i < startDow; i++) out.push({ dateStr: null, day: null });
    for (let d = 1; d <= daysInMonth; d++) {
      const dateStr = `${viewYear}-${String(viewMonth).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      out.push({ dateStr, day: d });
    }
    return out;
  }, [viewYear, viewMonth, mondayFirst]);

  function prevMonth() {
    if (viewMonth === 1) {
      setViewYear(viewYear - 1);
      setViewMonth(12);
    } else {
      setViewMonth(viewMonth - 1);
    }
  }
  function nextMonth() {
    if (viewMonth === 12) {
      setViewYear(viewYear + 1);
      setViewMonth(1);
    } else {
      setViewMonth(viewMonth + 1);
    }
  }

  return (
    <div className="rounded-lg border border-border p-3">
      <div className="mb-2 flex items-center justify-between">
        <button type="button" onClick={prevMonth} aria-label="前の月" className="p-1 text-muted hover:text-primary">
          <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4">
            <path d="M12.5 15L7.5 10L12.5 5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <span className="text-sm font-semibold">
          {viewYear}年{viewMonth}月
        </span>
        <button type="button" onClick={nextMonth} aria-label="次の月" className="p-1 text-muted hover:text-primary">
          <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4">
            <path d="M7.5 5L12.5 10L7.5 15" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
      <div className="mb-1 grid grid-cols-7 text-center text-[11px] text-muted">
        {orderedWeekdays(mondayFirst).map(({ label }) => (
          <span key={label}>{label}</span>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {cells.map((c, i) => {
          if (!c.dateStr) return <span key={i} />;
          const isPast = c.dateStr < todayStr;
          return (
            <button
              key={c.dateStr}
              type="button"
              disabled={isPast}
              onClick={() => onToggle(c.dateStr!)}
              // 色分け：選択中＝濃い緑、シフト作成済み＝薄い緑の塗り、出勤希望（同じ申請）＝青枠、休み希望＝赤枠
              className={`rounded-lg py-1.5 text-xs ${
                isPast
                  ? "cursor-not-allowed text-muted/50"
                  : selectedSet.has(c.dateStr)
                    ? "bg-primary font-semibold text-primary-foreground"
                    : shiftSet.has(c.dateStr)
                      ? "bg-green-100 font-medium text-green-900 hover:bg-green-200"
                      : "text-foreground hover:bg-background"
              } ${
                isPast
                  ? ""
                  : offSet.has(c.dateStr)
                    ? "ring-2 ring-inset ring-red-400"
                    : highlightedSet.has(c.dateStr)
                      ? `ring-2 ring-inset ${highlightRings?.[c.dateStr] ?? "ring-blue-400"}`
                      : ""
              }`}
              data-highlighted={!isPast && !selectedSet.has(c.dateStr) && highlightedSet.has(c.dateStr) ? "true" : undefined}
              data-selected={selectedSet.has(c.dateStr) ? "true" : undefined}
              data-off={!isPast && offSet.has(c.dateStr) ? "true" : undefined}
              data-shift={!isPast && shiftSet.has(c.dateStr) ? "true" : undefined}
            >
              {c.day}
            </button>
          );
        })}
      </div>
    </div>
  );
}

type RecruitStep = "team" | "workplace" | "task" | "datetime" | "count" | "confirm";

// 募集作成：シフト作成と同じく1画面ずつ進む（チーム→勤務先→業務内容→日付・時間→日付ごとの人数→確認）。
// 人数を最後にするのは、選んだ日付ごとに人数を変えられるようにするため（例：2日は2名、3日は1名）。
// 勤務先は、自社か、自社が派遣会社として持っている依頼主（依頼主の代わりに出すオーダー）。
// 業務内容は、その勤務先に登録してある業務内容から選ぶ（単価とつながるので、表記ゆれを防ぐ）。
function RecruitmentFormModal({
  teams,
  clients = [],
  placementRates = [],
  defaultDate,
  recentTitles,
  onClose,
}: {
  teams: Team[];
  // 依頼主の代わりにオーダーを出す時の依頼主（現場）の候補（自社が派遣会社として持っている依頼主）
  clients?: { id: string; name: string }[];
  placementRates?: TaskNameRow[];
  defaultDate: string;
  recentTitles: string[];
  onClose: () => void;
}) {
  const steps: RecruitStep[] = [
    ...(teams.length > 0 ? (["team"] as const) : []),
    ...(clients.length > 0 ? (["workplace"] as const) : []),
    "task",
    "datetime",
    "count",
    "confirm",
  ];
  const [step, setStep] = useState<RecruitStep>(steps[0]);
  const [teamId, setTeamId] = useState("");
  const [clientRelationshipId, setClientRelationshipId] = useState("");
  const [clientSearch, setClientSearch] = useState("");
  const [title, setTitle] = useState("");
  const [extraTaskNames, setExtraTaskNames] = useState<TaskNameRow[]>([]);
  const [showNewTaskForm, setShowNewTaskForm] = useState(false);
  const [newTaskName, setNewTaskName] = useState("");
  const [newTaskPending, startNewTaskTransition] = useTransition();
  const [dates, setDates] = useState<string[]>([defaultDate]);
  const [isUndecided, setIsUndecided] = useState(false);
  const [startTime, setStartTime] = useState("09:00");
  const [endTime, setEndTime] = useState("18:00");
  // 日付ごとの人数（入っていない日は1名）
  const [countByDate, setCountByDate] = useState<Record<string, number>>({});
  const [note, setNote] = useState("");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const countOf = (d: string) => countByDate[d] ?? 1;

  function goBack() {
    const i = steps.indexOf(step);
    if (i > 0) setStep(steps[i - 1]);
  }
  function goNext() {
    const i = steps.indexOf(step);
    if (i < steps.length - 1) setStep(steps[i + 1]);
  }
  function toggleDate(d: string) {
    setDates((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d].sort()));
  }

  // 業務内容の候補：その勤務先に登録してある業務内容。自社の場合は、最近の募集の業務内容も出す
  const taskOptions = Array.from(
    new Set([
      ...[...placementRates, ...extraTaskNames]
        .filter((r) => r.companyRelationshipId === (clientRelationshipId || null))
        .map((r) => r.taskName),
      ...(clientRelationshipId ? [] : recentTitles),
    ]),
  );

  function submitNewTask() {
    const name = newTaskName.trim();
    if (!name) return;
    startNewTaskTransition(async () => {
      const rate = await registerPlacementTaskNameAction({
        teamId: teamId || undefined,
        companyRelationshipId: clientRelationshipId || undefined,
        taskName: name,
      });
      setExtraTaskNames((prev) => [...prev, { id: rate.id, companyRelationshipId: clientRelationshipId || null, taskName: rate.taskName }]);
      setTitle(rate.taskName);
      setShowNewTaskForm(false);
      setNewTaskName("");
      goNext();
    });
  }

  function submit() {
    setError(null);
    startTransition(async () => {
      try {
        await createPublicRecruitmentAction({
          teamId: teamId || undefined,
          companyRelationshipId: clientRelationshipId || undefined,
          title,
          note: note || undefined,
          dates,
          startTime: isUndecided ? undefined : startTime,
          endTime: isUndecided ? undefined : endTime,
          isUndecided,
          maxEntries: 1,
          maxEntriesByDate: Object.fromEntries(dates.map((d) => [d, countOf(d)])),
        });
        onClose();
      } catch {
        setError("作成できませんでした。");
      }
    });
  }

  const teamName = teams.find((t) => t.id === teamId)?.name;
  const workplaceName = clients.find((c) => c.id === clientRelationshipId)?.name ?? "自社";
  // 勤務先に依頼主を選んだら、依頼主の代わりに出す「オーダー」
  const noun = clientRelationshipId ? "オーダー" : "募集";
  const dateLabel = (d: string) => {
    const dt = new Date(d + "T00:00:00Z");
    return `${dt.getUTCMonth() + 1}月${dt.getUTCDate()}日（${WEEKDAYS[dt.getUTCDay()]}）`;
  };
  const totalCount = dates.reduce((sum, d) => sum + countOf(d), 0);
  const teamClientIds = teams.find((t) => t.id === teamId)?.clientIds ?? [];
  const filteredClients = clients
    .filter((c) => c.name.includes(clientSearch))
    .sort((a, b) => Number(teamClientIds.includes(b.id)) - Number(teamClientIds.includes(a.id)));
  const heading = [workplaceName, title].filter(Boolean).join("・");

  const backButton =
    steps.indexOf(step) > 0 ? (
      <button type="button" onClick={goBack} className="-mt-1 self-start text-xs text-muted hover:text-primary">
        ＜ 戻る
      </button>
    ) : null;

  if (step === "team") {
    return (
      <Modal title={`${noun}を作成`} onClose={onClose}>
        <div className="flex flex-col gap-3">
          <h3 className="font-serif-jp text-lg font-semibold">どのチームの募集を作成しますか？</h3>
          <div className="flex flex-col gap-2">
            {teams.map((t) => (
              <WizardOptionButton
                key={t.id}
                label={t.name}
                onClick={() => {
                  setTeamId(t.id);
                  goNext();
                }}
              />
            ))}
          </div>
        </div>
      </Modal>
    );
  }

  if (step === "workplace") {
    return (
      <Modal title={`${noun}を作成`} onClose={onClose}>
        <div className="flex flex-col gap-3">
          {backButton}
          <h3 className="font-serif-jp text-lg font-semibold">勤務先を選択</h3>
          <WizardOptionButton
            label="自社（自社の勤務）"
            onClick={() => {
              setClientRelationshipId("");
              setTitle("");
              goNext();
            }}
          />
          <p className="mt-1 text-xs text-muted">依頼主の代わりに、依頼主の現場の募集を出す</p>
          <input
            type="text"
            value={clientSearch}
            onChange={(e) => setClientSearch(e.target.value)}
            placeholder="依頼主名で検索"
            className="w-full rounded-lg border border-border px-3 py-2 text-sm"
          />
          <div className="flex max-h-64 flex-col gap-2 overflow-y-auto">
            {filteredClients.map((c) => (
              <WizardOptionButton
                key={c.id}
                label={c.name}
                onClick={() => {
                  setClientRelationshipId(c.id);
                  setTitle("");
                  goNext();
                }}
              />
            ))}
          </div>
          <p className="text-xs text-muted">
            依頼主を選ぶと、決まったシフトはその依頼主の現場のシフトになります（請求書・キャンセル規定・単価もその依頼主で計算）。
          </p>
        </div>
      </Modal>
    );
  }

  if (step === "task") {
    return (
      <Modal title={`${noun}を作成`} onClose={onClose}>
        <div className="flex flex-col gap-3">
          {backButton}
          <h3 className="font-serif-jp text-lg font-semibold">{workplaceName}・業務内容を選択</h3>
          <div className="flex max-h-64 flex-col gap-2 overflow-y-auto">
            {taskOptions.map((name) => (
              <WizardOptionButton
                key={name}
                label={name}
                onClick={() => {
                  setTitle(name);
                  goNext();
                }}
              />
            ))}
          </div>
          {showNewTaskForm || taskOptions.length === 0 ? (
            <div className="flex flex-col gap-2 rounded-xl border border-dashed border-border p-3">
              <input
                type="text"
                value={newTaskName}
                onChange={(e) => setNewTaskName(e.target.value)}
                placeholder="業務内容（例：キャディ業務）"
                aria-label="新しい業務内容"
                className="rounded-lg border border-border px-3 py-2 text-sm"
              />
              <button
                type="button"
                disabled={newTaskPending || !newTaskName.trim()}
                onClick={submitNewTask}
                className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
              >
                この業務内容を追加して次へ
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setShowNewTaskForm(true)}
              className="flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-border px-3 py-2.5 text-xs font-semibold text-muted hover:border-primary hover:text-primary"
            >
              ＋ 新しい業務内容を追加する
            </button>
          )}
        </div>
      </Modal>
    );
  }

  if (step === "datetime") {
    return (
      <Modal title={`${noun}を作成`} onClose={onClose}>
        <div className="flex flex-col gap-3">
          {backButton}
          <h3 className="font-serif-jp text-lg font-semibold">{heading}・日付と時間</h3>
          <label className="flex items-center gap-1 text-xs">
            <input type="checkbox" checked={isUndecided} onChange={(e) => setIsUndecided(e.target.checked)} />
            時間未定
          </label>
          {!isUndecided ? (
            <div className="flex flex-col gap-2 sm:flex-row sm:gap-3">
              <Field label="開始時刻">
                <input
                  type="time"
                  value={startTime}
                  onChange={(e) => setStartTime(e.target.value)}
                  className="w-full min-w-0 rounded-lg border border-border px-3 py-2 text-sm"
                />
              </Field>
              <Field label="終了時刻">
                <input
                  type="time"
                  value={endTime}
                  onChange={(e) => setEndTime(e.target.value)}
                  className="w-full min-w-0 rounded-lg border border-border px-3 py-2 text-sm"
                />
              </Field>
            </div>
          ) : null}
          <div className="flex flex-col gap-1 text-xs text-foreground/80">
            <span>日付を選択（複数選択可）</span>
            <MiniCalendarMultiSelect selected={dates} onToggle={toggleDate} initialDate={defaultDate} />
          </div>
          {dates.length === 0 ? <p className="text-xs text-red-600">少なくとも1つ日付を選択してください。</p> : null}
          <button
            type="button"
            disabled={dates.length === 0}
            onClick={goNext}
            className="mt-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
          >
            次へ
          </button>
        </div>
      </Modal>
    );
  }

  if (step === "count") {
    return (
      <Modal title={`${noun}を作成`} onClose={onClose}>
        <div className="flex flex-col gap-3" data-testid="recruit-count-step">
          {backButton}
          <h3 className="font-serif-jp text-lg font-semibold">{heading}・募集人数</h3>
          <p className="text-xs text-muted">日付ごとに人数を入れられます（例：2日は2名、3日は1名）。</p>
          {dates.length > 1 ? (
            <button
              type="button"
              onClick={() => setCountByDate(Object.fromEntries(dates.map((d) => [d, countOf(dates[0])])))}
              className="self-start text-xs text-primary underline"
            >
              全部の日を{countOf(dates[0])}名にそろえる
            </button>
          ) : null}
          <ul className="flex flex-col divide-y divide-border rounded-xl border border-border">
            {dates.map((d) => (
              <li key={d} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                <span>{dateLabel(d)}</span>
                <span className="flex items-center gap-2">
                  <button
                    type="button"
                    aria-label={`${dateLabel(d)}の人数を減らす`}
                    disabled={countOf(d) <= 1}
                    onClick={() => setCountByDate((prev) => ({ ...prev, [d]: Math.max(1, countOf(d) - 1) }))}
                    className="flex h-8 w-8 items-center justify-center rounded-full border border-border text-base disabled:opacity-40"
                  >
                    −
                  </button>
                  <input
                    type="number"
                    min={1}
                    inputMode="numeric"
                    aria-label={`${dateLabel(d)}の人数`}
                    value={countOf(d)}
                    onChange={(e) => setCountByDate((prev) => ({ ...prev, [d]: Math.max(1, Number(e.target.value) || 1) }))}
                    className="w-14 rounded-lg border border-border px-2 py-1.5 text-center text-sm"
                  />
                  <button
                    type="button"
                    aria-label={`${dateLabel(d)}の人数を増やす`}
                    onClick={() => setCountByDate((prev) => ({ ...prev, [d]: countOf(d) + 1 }))}
                    className="flex h-8 w-8 items-center justify-center rounded-full border border-border text-base"
                  >
                    ＋
                  </button>
                  <span className="w-4 text-xs text-muted">名</span>
                </span>
              </li>
            ))}
          </ul>
          <Field label="備考（任意）">
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="集合場所・服装・持ち物など"
              rows={3}
              className="w-full rounded-lg border border-border px-3 py-2 text-sm"
            />
          </Field>
          <button
            type="button"
            onClick={goNext}
            className="mt-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
          >
            次へ
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={`${noun}を作成`} onClose={onClose}>
      <div className="flex flex-col gap-3">
        {backButton}
        <h3 className="font-serif-jp text-lg font-semibold">内容を確認してください</h3>
        <dl className="divide-y divide-border rounded-xl border border-border bg-background/40 text-sm">
          {teamName ? (
            <div className="flex items-center justify-between px-4 py-3">
              <dt className="text-muted">チーム</dt>
              <dd className="font-medium">{teamName}</dd>
            </div>
          ) : null}
          <div className="flex items-center justify-between px-4 py-3">
            <dt className="text-muted">勤務先</dt>
            <dd className="font-medium">{workplaceName}</dd>
          </div>
          <div className="flex items-center justify-between px-4 py-3">
            <dt className="text-muted">業務内容</dt>
            <dd className="font-medium">{title}</dd>
          </div>
          <div className="flex items-center justify-between px-4 py-3">
            <dt className="text-muted">時間</dt>
            <dd className="font-medium">{isUndecided ? "未定" : `${startTime}〜${endTime}`}</dd>
          </div>
          <div className="px-4 py-3">
            <dt className="mb-1 text-muted">
              日付と人数（{dates.length}日・合計{totalCount}名）
            </dt>
            <dd className="flex flex-col gap-0.5 font-medium">
              {dates.map((d) => (
                <span key={d}>
                  {dateLabel(d)}　{countOf(d)}名
                </span>
              ))}
            </dd>
          </div>
          {note ? (
            <div className="px-4 py-3">
              <dt className="mb-1 text-muted">備考</dt>
              <dd className="font-medium whitespace-pre-wrap wrap-anywhere">{note}</dd>
            </div>
          ) : null}
        </dl>
        {error ? <p className="text-xs text-red-600">{error}</p> : null}
        <button
          type="button"
          disabled={pending}
          onClick={() => submit()}
          className="rounded-lg bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground disabled:opacity-60"
        >
          {pending ? "作成中…" : `${dates.length}件の${noun}を作成`}
        </button>
      </div>
    </Modal>
  );
}


// シフト希望を「今回は対応しない」と明示するための操作 — 過去日になれば
// 自動的に一覧から消えるが、対応するつもりのない希望がそれまでずっと
// 残り続けるのは邪魔なので、明示的に片付けられるようにする。本人には
// 通知はしないが、カレンダー上で「見送られました」と分かるようにする
// （黙って消すと理由が分からず混乱するため）。
function DismissShiftRequestButton({
  requestId,
  date,
  staffName,
}: {
  requestId: string;
  date: string;
  staffName: string;
}) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function confirm() {
    setError(null);
    startTransition(async () => {
      try {
        await dismissShiftRequestAction(requestId, date);
        setOpen(false);
      } catch {
        setError("見送りに失敗しました。");
      }
    });
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="rounded-full px-3 py-1 text-xs font-medium text-muted hover:bg-background hover:text-red-600"
      >
        見送る
      </button>
      {open ? (
        <Modal title="この希望を見送りますか？" onClose={() => setOpen(false)}>
          <p className="mb-4 text-sm text-muted">
            {staffName}さんのこの日の希望を見送ります。一覧から消え、スタッフ側には「見送られました」と表示されます。
          </p>
          {error ? <p className="mb-2 text-xs text-red-600">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setOpen(false)} className="rounded-lg border border-border px-4 py-2 text-sm">
              キャンセル
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={confirm}
              className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            >
              見送る
            </button>
          </div>
        </Modal>
      ) : null}
    </>
  );
}

// シフト希望の一覧から、スタッフ・日付が既に確定した状態でオーダーへ
// クイックアサインするための専用ボタン — RecruitmentAssignControlsと
// 同じ確認/休み希望/重複の警告フローだが、スタッフ選択プルダウンが無く
// staffUserIdが固定な点だけが違う。
function OrderAssignDropdown({
  orders,
  staffUserId,
  staffName,
}: {
  orders: ClientRecruitmentRow[];
  staffUserId: string;
  staffName: string;
}) {
  const [recruitmentId, setRecruitmentId] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [conflicts, setConflicts] = useState<ShiftConflict[] | null>(null);
  const [offRequestWarning, setOffRequestWarning] = useState(false);
  const [overrideChecked, setOverrideChecked] = useState(false);
  const [offConfirmChecked, setOffConfirmChecked] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function assign(overrideShiftIds?: string[], confirmedDespiteOffRequest?: boolean) {
    setError(null);
    startTransition(async () => {
      try {
        const result = await assignStaffToRecruitmentAction({
          recruitmentId,
          staffUserId,
          overrideShiftIds,
          confirmedDespiteOffRequest,
        });
        if (result.status === "off_request") {
          setOffRequestWarning(true);
        } else if (result.status === "conflict") {
          setConflicts(result.conflicts);
        } else if (result.status === "error") {
          setError(result.reason);
        } else {
          setConflicts(null);
          setOffRequestWarning(false);
          setConfirming(false);
          setOverrideChecked(false);
          setOffConfirmChecked(false);
          setRecruitmentId("");
        }
      } catch {
        setError("アサインに失敗しました。");
      }
    });
  }

  if (orders.length === 0) return null;

  return (
    <>
      <select
        value={recruitmentId}
        onChange={(e) => {
          setRecruitmentId(e.target.value);
          if (e.target.value) setConfirming(true);
        }}
        className="rounded-full border border-sky-200 bg-sky-50 px-2.5 py-1 text-xs font-semibold text-sky-800"
      >
        <option value="">オーダーへアサイン</option>
        {orders.map((order) => (
          <option key={order.id} value={order.id}>
            {order.title}（残り{order.maxEntries - order.filled}）
          </option>
        ))}
      </select>

      {confirming && recruitmentId && !conflicts && !offRequestWarning ? (
        <Modal
          title="アサインの確認"
          onClose={() => {
            setConfirming(false);
            setRecruitmentId("");
          }}
        >
          <p className="mb-4 text-sm text-muted">{staffName}さんをこのオーダーにアサインします。よろしいですか？</p>
          {error ? <p className="mb-2 text-xs text-red-600">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setConfirming(false);
                setRecruitmentId("");
              }}
              className="rounded-lg border border-border px-4 py-2 text-sm"
            >
              キャンセル
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => assign()}
              className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50"
            >
              確定
            </button>
          </div>
        </Modal>
      ) : null}

      {offRequestWarning ? (
        <Modal
          title="休み希望が出ています"
          onClose={() => {
            setOffRequestWarning(false);
            setRecruitmentId("");
            setConfirming(false);
            setOffConfirmChecked(false);
          }}
        >
          <p className="mb-4 text-sm text-muted">
            {staffName}さんはこの日に休み希望を出しています。それでもアサインしますか？
          </p>
          <label className="mb-4 flex items-center gap-1.5 text-sm">
            <input type="checkbox" checked={offConfirmChecked} onChange={(e) => setOffConfirmChecked(e.target.checked)} />
            スタッフ本人と確認済み
          </label>
          {error ? <p className="mb-2 text-xs text-red-600">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setOffRequestWarning(false);
                setConfirming(false);
                setOffConfirmChecked(false);
                setRecruitmentId("");
              }}
              className="rounded-lg border border-border px-4 py-2 text-sm"
            >
              キャンセル
            </button>
            <button
              type="button"
              disabled={pending || !offConfirmChecked}
              onClick={() => assign(undefined, true)}
              className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50"
            >
              確認のうえアサインする
            </button>
          </div>
        </Modal>
      ) : null}

      {conflicts ? (
        <Modal
          title="他のシフトと重複しています"
          onClose={() => {
            setConflicts(null);
            setConfirming(false);
            setRecruitmentId("");
          }}
        >
          <ul className="mb-3 list-disc pl-4 text-sm text-muted">
            {conflicts.map((c) => (
              <li key={c.id}>{conflictLabel(c)}</li>
            ))}
          </ul>
          <label className="mb-4 flex items-center gap-1.5 text-sm">
            <input type="checkbox" checked={overrideChecked} onChange={(e) => setOverrideChecked(e.target.checked)} />
            スタッフ本人と確認済み
          </label>
          {error ? <p className="mb-2 text-xs text-red-600">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setConflicts(null);
                setConfirming(false);
                setRecruitmentId("");
              }}
              className="rounded-lg border border-border px-4 py-2 text-sm"
            >
              キャンセル
            </button>
            <button
              type="button"
              disabled={pending || !overrideChecked}
              onClick={() => assign(conflicts.map((c) => c.id))}
              className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50"
            >
              重複を確認のうえアサインする
            </button>
          </div>
        </Modal>
      ) : null}
    </>
  );
}

function Field({
  label,
  children,
  className,
}: {
  label: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <label className={`flex min-w-0 flex-1 flex-col gap-1 text-xs text-foreground/80 ${className ?? ""}`}>
      {label}
      {children}
    </label>
  );
}

// 絞り込みの一覧（下から出る）。依頼主が多くても探しやすいように：
// 上に検索欄、最近使った絞り込み（この端末で直近3つ）、その下に「チーム▼」「スタッフ▼」「依頼主▼」「派遣会社▼」。
// 全部並ぶと目が疲れるので最初は折りたたみ、タップした項目だけ開く（選択中の項目・検索中は開いておく）。
// 依頼主・派遣会社は今月シフトが多い順（件数つき）、今月0件はその下に名前順。
const RECENT_FILTERS_KEY = "teera.calendarRecentFilters";
type FilterOption = { value: string; label: string; group: string; count?: number };

function readRecentFilters(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_FILTERS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}
function rememberRecentFilter(value: string) {
  if (!value) return;
  try {
    const next = [value, ...readRecentFilters().filter((v) => v !== value)].slice(0, 3);
    window.localStorage.setItem(RECENT_FILTERS_KEY, JSON.stringify(next));
  } catch {
    // 保存できない環境（プライベートブラウズなど）では覚えないだけ
  }
}

// 絞り込みの種類ごとのマーク（見出しと「最近使った絞り込み」に付けて、何の絞り込みか分かるように）
const FILTER_GROUP_STYLE: Record<string, { bg: string; path: string }> = {
  // 人が3人
  チーム: {
    bg: "bg-violet-100 text-violet-700",
    path: "M7 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Zm6 0a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM2.5 16c0-2.5 2-4.5 4.5-4.5s4.5 2 4.5 4.5M8.5 16c0-2.5 2-4.5 4.5-4.5s4.5 2 4.5 4.5",
  },
  // 人が1人
  スタッフ: {
    bg: "bg-emerald-100 text-emerald-700",
    path: "M10 9.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM4.5 17c0-3 2.5-5.5 5.5-5.5s5.5 2.5 5.5 5.5",
  },
  // 建物
  依頼主: {
    bg: "bg-sky-100 text-sky-700",
    path: "M4 17V4.5h8V17M12 8.5h4V17M2.5 17h15M6.5 7.5h3M6.5 10.5h3M6.5 13.5h3",
  },
  // 握手（つながり）
  派遣会社: {
    bg: "bg-amber-100 text-amber-700",
    path: "M3 10l3-3h3l2 2M17 10l-3-3h-2.5L8 10.5a1.2 1.2 0 0 0 1.7 1.7L11 11l3 3M6 13l2 2M9 13.5l1.5 1.5",
  },
};
function FilterGroupIcon({ group }: { group: string }) {
  const style = FILTER_GROUP_STYLE[group];
  if (!style) return null;
  return (
    <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${style.bg}`} aria-hidden="true">
      <svg viewBox="0 0 20 20" fill="none" className="h-3.5 w-3.5">
        <path d={style.path} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}

function CalendarFilterSheet({
  teams,
  staff,
  clients,
  agencies,
  selectedValue,
  onSelect,
  onClose,
}: {
  teams: { id: string; name: string }[];
  staff: { id: string; name: string }[];
  clients: { id: string; name: string; monthlyShiftCount?: number }[];
  agencies: { id: string; name: string; monthlyShiftCount?: number }[];
  selectedValue: string;
  onSelect: (value: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [recent] = useState<string[]>(() => (typeof window === "undefined" ? [] : readRecentFilters()));

  const byActivity = (a: { name: string; monthlyShiftCount?: number }, b: { name: string; monthlyShiftCount?: number }) =>
    (b.monthlyShiftCount ?? 0) - (a.monthlyShiftCount ?? 0) || a.name.localeCompare(b.name, "ja");
  const options: FilterOption[] = [
    ...teams.map((t) => ({ value: `team:${t.id}`, label: t.name, group: "チーム" })),
    ...[...staff].sort((a, b) => a.name.localeCompare(b.name, "ja")).map((m) => ({ value: `staff:${m.id}`, label: m.name, group: "スタッフ" })),
    ...[...clients].sort(byActivity).map((c) => ({ value: `rel:${c.id}`, label: c.name, group: "依頼主", count: c.monthlyShiftCount ?? 0 })),
    ...[...agencies].sort(byActivity).map((a) => ({ value: `rel:${a.id}`, label: a.name, group: "派遣会社", count: a.monthlyShiftCount ?? 0 })),
  ];
  const q = query.trim();
  const matched = q ? options.filter((o) => o.label.includes(q)) : options;
  const recentOptions = q
    ? []
    : recent.map((v) => options.find((o) => o.value === v)).filter((o): o is FilterOption => Boolean(o));
  const groups = ["チーム", "スタッフ", "依頼主", "派遣会社"]
    .map((g) => ({ group: g, items: matched.filter((o) => o.group === g) }))
    .filter((g) => g.items.length > 0);
  // 開いている項目（最初は選択中の項目だけ）
  const [openGroups, setOpenGroups] = useState<string[]>(() => {
    const sel = options.find((o) => o.value === selectedValue);
    return sel ? [sel.group] : [];
  });
  function toggleGroup(g: string) {
    setOpenGroups((prev) => (prev.includes(g) ? prev.filter((x) => x !== g) : [...prev, g]));
  }

  function choose(value: string) {
    rememberRecentFilter(value);
    onSelect(value);
  }
  function Row({ option, showIcon = false }: { option: FilterOption; showIcon?: boolean }) {
    const selected = option.value === selectedValue;
    return (
      <button
        type="button"
        onClick={() => choose(option.value)}
        className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-left text-sm ${
          selected ? "bg-primary/10 font-semibold text-primary" : "hover:bg-background"
        }`}
      >
        <span className="flex min-w-0 items-center gap-2">
          {showIcon ? <FilterGroupIcon group={option.group} /> : null}
          <span className="min-w-0 truncate">{option.label}</span>
          {showIcon ? <span className="shrink-0 text-[11px] font-normal text-muted">{option.group}</span> : null}
        </span>
        {option.count !== undefined ? (
          <span className={`shrink-0 text-xs ${option.count > 0 ? "text-muted" : "text-border"}`}>今月{option.count}件</span>
        ) : null}
      </button>
    );
  }

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/30 sm:items-center sm:p-4" onClick={onClose}>
      <div
        className="flex max-h-popup w-full max-w-md flex-col rounded-t-2xl bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-lg sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <h3 className="font-serif-jp text-base font-bold text-primary">絞り込み</h3>
          <button type="button" onClick={onClose} aria-label="閉じる" className="text-muted hover:text-primary">
            ✕
          </button>
        </div>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="チーム・スタッフ・依頼主の名前で探す"
          className="mb-3 w-full rounded-lg border border-border px-3 py-2 text-sm"
        />
        <div className="-mx-1 flex-1 overflow-y-auto px-1">
          {!q ? (
            <button
              type="button"
              onClick={() => choose("")}
              className={`mb-2 w-full rounded-lg px-3 py-2.5 text-left text-sm ${
                selectedValue === "" ? "bg-primary/10 font-semibold text-primary" : "hover:bg-background"
              }`}
            >
              全社（すべて表示）
            </button>
          ) : null}
          {recentOptions.length > 0 ? (
            <div className="mb-2">
              <p className="px-3 pb-1 text-xs font-semibold text-muted">最近使った絞り込み</p>
              {recentOptions.map((o) => (
                <Row key={`recent-${o.value}`} option={o} showIcon />
              ))}
            </div>
          ) : null}
          {groups.map((g) => {
            // 検索中は見つかった項目を全部開いておく
            const open = Boolean(q) || openGroups.includes(g.group);
            const selectedInGroup = g.items.find((o) => o.value === selectedValue);
            return (
              <div key={g.group} className="mb-1 border-t border-border/60 first:border-t-0">
                <button
                  type="button"
                  onClick={() => toggleGroup(g.group)}
                  aria-expanded={open}
                  data-testid={`filter-group-${g.group}`}
                  className="flex w-full items-center justify-between gap-2 px-3 py-3 text-left text-sm font-semibold text-foreground"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <FilterGroupIcon group={g.group} />
                    {g.group}
                    <span className="text-xs font-normal text-muted">{g.items.length}</span>
                    {selectedInGroup && !open ? (
                      <span className="truncate text-xs font-normal text-primary">{selectedInGroup.label}</span>
                    ) : null}
                  </span>
                  <svg viewBox="0 0 20 20" fill="none" className={`h-4 w-4 shrink-0 text-muted transition-transform ${open ? "rotate-180" : ""}`}>
                    <path d="M5 7.5L10 12.5L15 7.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
                {open ? (
                  <div className="pb-2">
                    {g.items.map((o) => (
                      <Row key={o.value} option={o} />
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
          {q && groups.length === 0 ? <p className="py-6 text-center text-sm text-muted">見つかりませんでした。</p> : null}
        </div>
      </div>
    </div>
  );
}
