"use client";

import type { ReportTimeCheck } from "@/lib/reportTimeCheck";
import { ReportTimeNotes } from "@/components/company/ReportTimeNotes";
import { InfoPopupButton } from "@/components/InfoPopupButton";
import { RequestDatesCalendar } from "@/components/company/RequestCalendars";
import { useEffect, useState, useTransition, type ReactNode } from "react";
import { PdfLink } from "@/components/PdfLink";
import Link from "next/link";
import { todayJst } from "@/lib/date";
import { useRouter } from "next/navigation";
import { buildWorkRequestColors, type NoteColor } from "@/lib/requestNoteColors";
import {
  acknowledgeOffRequestAction,
  dismissOffRequestAction,
} from "@/app/company/calendar/actions";
import { REQUIRED_DOCUMENT_LABEL, type RequiredDocument } from "@/lib/requiredDocuments";
import {
  createManualTodoAction,
  resolveTodoAction,
  reopenTodoAction,
  addTodoCommentAction,
  deleteTodoCommentAction,
} from "@/app/company/actions-todo";
import {
  createPromoItemAction,
  updatePromoItemAction,
  deletePromoItemAction,
  movePromoItemAction,
  markRedemptionShippedAction,
} from "@/app/company/promo/actions";
import { approveWorkReportsAction, approveWorkReportAction, rejectWorkReportAction } from "@/app/company/workreports/actions";
import { WorkReportCorrectionForm } from "@/components/company/WorkReportCorrectionForm";
import { UnscheduledBadge } from "@/components/company/WorkReportsQueue";
import { skipStaffPaidLeaveGrantAction } from "@/app/company/actions";
import {
  TemplateModal,
  ChooseBaseTemplateModal,
  AssignOrCustomizeModal,
  GenerateOrUploadChoiceModal,
  UploadContractModal,
  type Template as ContractTemplate,
  type UploadOnlyTemplate,
  type ClientOption,
} from "@/components/company/ContractsView";
import { ImageDropzone } from "@/components/ImageDropzone";
import { HeartIcon } from "@/components/HeartIcon";
import { PromoImageSlider } from "@/components/PromoImageSlider";
import { PromoImagePicker } from "@/components/PromoImagePicker";
import { ConfirmDialog } from "@/components/ConfirmDialog";

const WEEKDAYS_JA = ["日", "月", "火", "水", "木", "金", "土"];
function formatDateJa(dateStr: string) {
  const d = new Date(dateStr + "T00:00:00Z");
  return `${d.getUTCMonth() + 1}月${d.getUTCDate()}日（${WEEKDAYS_JA[d.getUTCDay()]}）`;
}
function isCount(value: string, min: number) {
  return value !== "" && Number.isInteger(Number(value)) && Number(value) >= min;
}
function formatTimeRange(startTime: string | null, endTime: string | null) {
  if (!startTime && !endTime) return "";
  return `${startTime ?? ""}〜${endTime ?? ""}`;
}

type Kpis = {
  shortageCount: number;
  unconfirmedShiftCount: number;
  pendingReportCount: number;
  pendingContractCount: number;
  expiringContractCount: number;
  duePaidLeaveGrantCount: number;
  missingDocumentCount: number;
  promoItemCount: number;
  pendingShipmentCount: number;
};

type AutoTodo = { id: string; kind: string; text: string; actionLabel: string; actionHref: string };

type TodoCommentItem = { id: string; authorUserId: string; authorName: string; body: string };

type OpenTodo = {
  id: string;
  title: string;
  dueDate: string;
  recipientName: string;
  comments: TodoCommentItem[];
};

type ResolvedTodo = {
  id: string;
  title: string;
  dueDate: string;
  createdByName: string;
  recipientName: string;
  resolvedAt: string;
  comments: TodoCommentItem[];
};

type ShortageEntry = {
  id: string;
  title: string;
  date: string;
  startTime: string | null;
  endTime: string | null;
  filled: number;
  maxEntries: number;
};

type UnconfirmedShiftEntry = {
  id: string;
  teamKey: string;
  staffName: string;
  desire: string;
  // 有給休暇で取る休み希望
  usePaidLeave?: boolean;
  dates: string[];
  // スタッフごとにまとめた申請（1日ずつ申請した人も1枚のカードに）
  requestIds: string[];
  requests: { id: string; dates: string[]; note: string | null }[];
  notes: string[];
  // 出勤希望のカードに添える、そのスタッフの休み希望の日
  offDates: string[];
  // そのスタッフのシフトを作成済みの日
  shiftDates: string[];
};

type PendingReportEntry = {
  id: string;
  teamKey: string;
  monthlyKey: string | null;
  staffName: string;
  staffIsProxy: boolean;
  teamName: string | null;
  date: string;
  startTime: string | null;
  endTime: string | null;
  outcome: string;
  clockIn: string | null;
  clockOut: string | null;
  breakMinutes: number;
  computedHours: string;
  timeCheck: ReportTimeCheck;
  comment: string | null;
  taskName: string | null;
  isUnscheduled: boolean;
  workplaceName: string;
  workplaceChangedByStaffFrom?: string | null;
  companyRelationshipId: string | null;
  workplaceLocked: boolean;
};

type PendingContractStaff = { userId: string; name: string };
type ExpiringContractStaff = {
  staffContractId: string;
  staffUserId: string;
  staffName: string;
  contractTitle: string;
  contractEndDate: string;
};

type DuePaidLeaveGrant = {
  membershipId: string;
  staffUserId: string;
  staffName: string;
  nextGrantDate: string;
};

type PromoItem = {
  id: string;
  imageUrl: string;
  // 画像（最大5枚、1枚目＝imageUrl）
  imageUrls: string[];
  name: string;
  pointsCost: number;
  stock: number;
  description: string | null;
  // 掲載先：自社スタッフのみ／フリー掲載
  visibility?: "OWN_STAFF" | "PUBLIC";
  // ❤️を押した人数（フリー掲載はほかの会社のスタッフも含む）と、そのうち自社の人数、交換された回数
  favoriteCount: number;
  ownFavoriteCount: number;
  redeemedCount: number;
};
type PromoOrder = {
  id: string;
  // 自社のスタッフでない人の注文（フリー掲載の販促品）
  external?: boolean;
  itemName: string;
  itemImageUrl: string;
  staffName: string;
  status: string;
  createdAt: string;
  shippingAddress: string | null;
  shippingPhone: string | null;
  shippingRecipientName: string | null;
  shippingPostalCode: string | null;
};

// 販促品のタブは中で「商品」（promoList）と「注文履歴」（promoOrders）を切り替える
type DashboardTab = "active" | "announcements" | "managerNotes" | "promoList" | "promoOrders";

type PopupKind = "shortage" | "unconfirmed" | "reports" | "contracts" | "paidLeave";

// 「契約満了間近」「書類未提出」はダッシュボードの升目のバランスが悪くなる（7枚以上で
// 3列グリッドの最終行が余る）ため独立カードにせず、「契約書未確認」のカードに
// extraKeysとして合算表示し、ポップアップも1つにまとめている。
const KPI_CARDS: { key: keyof Kpis; label: string; href?: string; tab?: DashboardTab; popup?: PopupKind; extraKeys?: (keyof Kpis)[] }[] = [
  { key: "shortageCount", label: "欠員件数", popup: "shortage" },
  { key: "unconfirmedShiftCount", label: "未確定シフト", popup: "unconfirmed" },
  { key: "pendingReportCount", label: "業務報告未承認", popup: "reports" },
  { key: "pendingContractCount", label: "契約書未確認", popup: "contracts", extraKeys: ["expiringContractCount", "missingDocumentCount"] },
  { key: "duePaidLeaveGrantCount", label: "有給付与予定", popup: "paidLeave" },
  { key: "pendingShipmentCount", label: "発送待ち", tab: "promoOrders" },
];

const TAG_STYLE: Record<string, string> = {
  リスト: "bg-emerald-100 text-emerald-800",
  業務報告: "bg-violet-100 text-violet-800",
  欠員: "bg-rose-100 text-rose-800",
  シフト: "bg-pink-100 text-pink-800",
  調整中: "bg-red-100 text-red-800",
  振替: "bg-amber-100 text-amber-800",
  キャンセル: "bg-orange-100 text-orange-800",
  契約書: "bg-gray-200 text-gray-700",
  契約満了: "bg-orange-100 text-orange-800",
  有給付与: "bg-sky-100 text-sky-800",
  販促品: "bg-amber-100 text-amber-800",
  請求書: "bg-teal-100 text-teal-800",
};

function Tag({ kind }: { kind: string }) {
  return (
    <span className={`shrink-0 rounded-md px-2 py-1 text-xs font-semibold ${TAG_STYLE[kind] ?? "bg-gray-100 text-gray-700"}`}>
      {kind}
    </span>
  );
}

// 一覧の一番最後に置く（使い方マニュアル）
const QUICK_ACTION_LAST: { href: string; label: string; icon: ReactNode } = {
  href: "/company/settings?tab=howto",
  label: "使い方マニュアル",
  icon: (
    <>
      <path d="M4 5.5C6.5 4 9.5 4 12 6c2.5-2 5.5-2 8-.5V19c-2.5-1.5-5.5-1.5-8 .5-2.5-2-5.5-2-8-.5z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M12 6v13.5" stroke="currentColor" strokeWidth="1.8" />
    </>
  ),
};

// ホームの「よく使う操作」。カレンダー・名簿・設定に分かれている作成の入口を
// まとめ、押すとその画面で作成・追加の画面を開いた状態にする。
const QUICK_ACTIONS: { href: string; label: string; icon: ReactNode }[] = [
  {
    href: "/company/calendar?create=shift",
    label: "シフトを作成",
    icon: (
      <>
        <rect x="3" y="5" width="18" height="16" rx="2" stroke="currentColor" strokeWidth="1.8" />
        <path d="M3 9h18M8 3v4M16 3v4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </>
    ),
  },
  {
    href: "/company/calendar?create=recruit",
    label: "募集を作成",
    icon: (
      <>
        <path d="M3 10v4a1 1 0 001 1h2l3 4V5L6 9H4a1 1 0 00-1 1z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
        <path d="M11 6.5l7-3v17l-7-3" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      </>
    ),
  },
  {
    href: "/company/roster?invite=staff",
    label: "スタッフを招待",
    icon: (
      <>
        <circle cx="10" cy="8" r="3.5" stroke="currentColor" strokeWidth="1.8" />
        <path d="M3.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5M18 8v6M15 11h6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </>
    ),
  },
  {
    href: "/company/roster?tab=clients&add=1",
    label: "依頼主を追加",
    icon: (
      <>
        <path d="M4 21V5a1 1 0 011-1h9a1 1 0 011 1v16M15 10h4a1 1 0 011 1v10M3 21h18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M8 8h3M8 12h3M8 16h3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </>
    ),
  },
  {
    href: "/company?announce=1#announcements",
    label: "お知らせを作成",
    icon: (
      <>
        <path d="M6 16V11a6 6 0 0112 0v5l1.5 2h-15z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
        <path d="M10 20.5a2 2 0 004 0" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </>
    ),
  },
  {
    href: "/company/payroll",
    label: "給与・請求書",
    icon: (
      <>
        <rect x="4" y="3" width="16" height="18" rx="2" stroke="currentColor" strokeWidth="1.8" />
        <path d="M8 8h8M8 12h8M8 16h5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </>
    ),
  },
  {
    href: "/company/settings?tab=basic&create=team",
    label: "シフトチームを作成",
    icon: (
      <>
        <circle cx="12" cy="7.5" r="3" stroke="currentColor" strokeWidth="1.8" />
        <circle cx="5" cy="10" r="2.2" stroke="currentColor" strokeWidth="1.6" />
        <circle cx="19" cy="10" r="2.2" stroke="currentColor" strokeWidth="1.6" />
        <path d="M6.5 20c.6-3.3 2.8-5 5.5-5s4.9 1.7 5.5 5M1.5 18c.3-2 1.6-3 3.5-3M22.5 18c-.3-2-1.6-3-3.5-3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </>
    ),
  },
  {
    href: "/company/settings?tab=basic#admins",
    label: "本部メンバーを管理",
    icon: (
      <>
        <path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
        <path d="M9 12l2 2 4-4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </>
    ),
  },
  {
    href: "/company/settings?tab=contracts&create=template",
    label: "契約書の雛形を作成",
    icon: (
      <>
        <path d="M6 3h8l4 4v14H6z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
        <path d="M14 3v4h4M9 12h6M9 16h6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </>
    ),
  },
];

// スマホで3つを1列に収めるための、少し詰めた薄いボタン
const QUICK_ACTION_CHIP_COMPACT =
  "flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-full border border-border bg-white px-1.5 py-2 text-[11px] font-semibold text-foreground hover:border-primary hover:text-primary";
const QUICK_ACTION_CHIP_GRID =
  "flex min-w-0 items-center justify-center gap-1.5 rounded-xl border border-border bg-white px-2 py-2 text-center text-xs font-semibold leading-tight text-foreground hover:border-primary hover:text-primary";

// ホームの中で開くもの（やることリスト・販促品）は、画面を移らずにその場で開く
function QuickActions({ onAddTodo, onAddPromo }: { onAddTodo: () => void; onAddPromo: () => void }) {
  const inPage: { label: string; onClick: () => void; icon: ReactNode }[] = [
    {
      label: "やることリスト作成",
      onClick: onAddTodo,
      icon: (
        <>
          <path d="M9 6h11M9 12h11M9 18h11" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          <path d="M3.5 6l1.2 1.2L7 5M3.5 12l1.2 1.2L7 11M3.5 18l1.2 1.2L7 17" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </>
      ),
    },
    {
      label: "販促品を登録",
      onClick: onAddPromo,
      icon: (
        <>
          <rect x="3.5" y="9" width="17" height="11.5" rx="1.5" stroke="currentColor" strokeWidth="1.8" />
          <path d="M3 9h18v-3H3zM12 6v14.5M12 6c-1.5-3-5-3.5-5-1s3.5 1 5 1zM12 6c1.5-3 5-3.5 5-1s-3.5 1-5 1z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
        </>
      ),
    },
  ];
  const [showAll, setShowAll] = useState(false);
  // やることリストは毎日使うので3つ目（スマホで最初から見える位置）に置く
  const [todo, promo] = inPage;
  const all: { label: string; shortLabel?: string; icon: ReactNode; href?: string; onClick?: () => void }[] = [
    ...QUICK_ACTIONS.slice(0, 2),
    { ...todo, shortLabel: "やることリスト" },
    ...QUICK_ACTIONS.slice(2),
    promo,
    QUICK_ACTION_LAST,
  ];
  const icon = (node: ReactNode, size: string) => (
    <svg viewBox="0 0 24 24" fill="none" className={`${size} shrink-0 text-primary`} aria-hidden="true">
      {node}
    </svg>
  );
  // hrefがあれば画面を移り、なければホームの中でその場で開く
  // short=trueの時は、スマホの3つ並びに収まる短い名前（あれば）を出す
  const renderAction = (a: (typeof all)[number], className: string, iconSize: string, onDone?: () => void, short = false) =>
    a.href ? (
      <Link key={a.label} href={a.href} className={className} onClick={onDone}>
        {icon(a.icon, iconSize)}
        {short ? (a.shortLabel ?? a.label) : a.label}
      </Link>
    ) : (
      <button
        key={a.label}
        type="button"
        onClick={() => {
          onDone?.();
          a.onClick?.();
        }}
        className={className}
      >
        {icon(a.icon, iconSize)}
        {short ? (a.shortLabel ?? a.label) : a.label}
      </button>
    );

  return (
    <section aria-label="よく使う操作">
      <div className="mb-1.5 flex items-center justify-between">
        <h2 className="text-xs font-semibold text-muted">よく使う操作</h2>
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className="text-xs font-semibold text-primary hover:underline sm:hidden"
        >
          一覧で見る →
        </button>
      </div>
      {/* スマホは先頭の3つだけ（ダッシュボードの件数を上に見せるため薄く）。残りは「一覧で見る」から */}
      <div className="grid grid-cols-3 gap-1.5 sm:hidden">
        {all.slice(0, 3).map((a) => renderAction(a, QUICK_ACTION_CHIP_COMPACT, "h-3.5 w-3.5", undefined, true))}
      </div>
      {/* PCは幅があるので全部並べる */}
      {/* PCは6個ずつ2段にそろえる（1つだけ2段目にはみ出さないように） */}
      <div className="hidden grid-cols-6 gap-2 sm:grid">
        {all.map((a) => renderAction(a, QUICK_ACTION_CHIP_GRID, "h-4 w-4"))}
      </div>

      {showAll ? (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/30 p-4" onClick={() => setShowAll(false)}>
          <div
            role="dialog"
            aria-label="よく使う操作の一覧"
            className="max-h-popup w-full max-w-sm overflow-y-auto rounded-2xl bg-white p-4 shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-2 flex items-center justify-between">
              <h3 className="font-serif-jp text-lg font-bold text-primary">よく使う操作</h3>
              <button type="button" onClick={() => setShowAll(false)} className="px-2 py-1 text-muted">
                ✕
              </button>
            </div>
            <div className="flex flex-col divide-y divide-border">
              {all.map((a) =>
                renderAction(
                  a,
                  "flex items-center gap-3 px-1 py-3 text-left text-sm font-semibold text-foreground hover:text-primary",
                  "h-5 w-5",
                  () => setShowAll(false),
                ),
              )}
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

export function DashboardView({
  kpis,
  autoTodos,
  openTodos,
  resolvedTodos,
  currentUserId,
  currentUserName,
  recipientOptions,
  promoItems,
  promoOrders,
  shortageEntries,
  unconfirmedShiftEntries,
  pendingReportEntries,
  pendingContractStaff,
  expiringContractStaff,
  duePaidLeaveGrants,
  missingDocumentStaff,
  awaitingConsentStaff = [],
  contractTemplates,
  uploadOnlyTemplates,
  companyName,
  contractClients,
  canCreateTemplate,
  initialTab,
  initialOpenPopup,
  initialReportDetailId,
  initialTeamFilter,
  initialGroupFilter,
  announcementsPanel,
  managerNotesPanel,
}: {
  // 「お知らせ」タブの中身（スタッフへのお知らせ）。出せない人にはタブ自体を出さない
  announcementsPanel?: ReactNode;
  // 「管理メモ」タブの中身（本部・マネージャーだけ）。見られない人にはタブ自体を出さない
  managerNotesPanel?: ReactNode;
  kpis: Kpis;
  autoTodos: AutoTodo[];
  openTodos: OpenTodo[];
  resolvedTodos: ResolvedTodo[];
  currentUserId: string;
  currentUserName: string;
  recipientOptions: { id: string; name: string }[];
  promoItems: PromoItem[];
  promoOrders: PromoOrder[];
  shortageEntries: ShortageEntry[];
  unconfirmedShiftEntries: UnconfirmedShiftEntry[];
  pendingReportEntries: PendingReportEntry[];
  pendingContractStaff: PendingContractStaff[];
  expiringContractStaff: ExpiringContractStaff[];
  duePaidLeaveGrants: DuePaidLeaveGrant[];
  missingDocumentStaff: MissingDocumentStaff[];
  // 契約書を送ったが、本人がまだ署名していないスタッフ
  awaitingConsentStaff?: AwaitingConsentStaff[];
  contractTemplates: ContractTemplate[];
  uploadOnlyTemplates: UploadOnlyTemplate[];
  companyName: string;
  contractClients: ClientOption[];
  canCreateTemplate: boolean;
  initialTab?: DashboardTab;
  initialOpenPopup?: PopupKind;
  initialReportDetailId?: string;
  initialTeamFilter?: string;
  initialGroupFilter?: string;
}) {
  const [tab, setTab] = useState<DashboardTab>(initialTab ?? "active");
  const [showTodoForm, setShowTodoForm] = useState(false);
  const [showPromoModal, setShowPromoModal] = useState(false);
  const [viewingPromoItem, setViewingPromoItem] = useState<PromoItem | null>(null);
  const [editingPromoItem, setEditingPromoItem] = useState<PromoItem | null>(null);
  const [openPopup, setOpenPopup] = useState<PopupKind | null>(initialOpenPopup ?? null);
  // やることリストのチームごとのまとめから開いたときだけ、そのチームの分に絞る（件数カードからは全部）
  const [teamFilter, setTeamFilter] = useState<string | null>(initialTeamFilter ?? null);
  const filterByTeam = <T extends { teamKey: string }>(rows: T[]) => (teamFilter ? rows.filter((r) => r.teamKey === teamFilter) : rows);
  // 「月末にまとめて」の依頼主の、その月の分だけに絞る（やることリストのまとめから開いたとき）
  const [groupFilter, setGroupFilter] = useState<string | null>(initialGroupFilter ?? null);
  // 未確定シフトで休み希望を「休みで確定」「見送る」した時は、一覧を閉じた時に件数を読み直す
  const router = useRouter();
  const [needsRefresh, setNeedsRefresh] = useState(false);
  function closePopup() {
    setOpenPopup(null);
    setTeamFilter(null);
    setGroupFilter(null);
    if (needsRefresh) {
      setNeedsRefresh(false);
      router.refresh();
    }
  }
  // 通知メール・プッシュから「未確定シフト」を開いた状態で来たときの指定（?open=unconfirmed）は
  // 一度開いたら消す（再読み込みで何度も開かないように）
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("open") === "unconfirmed" || url.searchParams.has("team") || url.searchParams.has("group")) {
      url.searchParams.delete("open");
      url.searchParams.delete("team");
      url.searchParams.delete("group");
      window.history.replaceState(null, "", url);
    }
  }, []);
  const [reportDetail, setReportDetail] = useState<PendingReportEntry | null>(
    initialReportDetailId ? (pendingReportEntries.find((r) => r.id === initialReportDetailId) ?? null) : null,
  );
  const [generateTarget, setGenerateTarget] = useState<PendingContractStaff | null>(null);
  const [generateMode, setGenerateMode] = useState<"generate" | "upload" | null>(null);
  const [generateBaseTemplate, setGenerateBaseTemplate] = useState<ContractTemplate | null>(null);
  const [generateCustomize, setGenerateCustomize] = useState(false);

  function endGenerateFlow() {
    setGenerateTarget(null);
    setGenerateMode(null);
    setGenerateBaseTemplate(null);
    setGenerateCustomize(false);
  }

  return (
    <div className="flex flex-col gap-6">
      <QuickActions onAddTodo={() => setShowTodoForm(true)} onAddPromo={() => setShowPromoModal(true)} />

      <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4">
        {KPI_CARDS.map((card) => {
          const count = kpis[card.key] + (card.extraKeys ?? []).reduce((n, k) => n + kpis[k], 0);
          return card.tab || card.popup ? (
            <button
              key={card.key}
              type="button"
              onClick={() => (card.popup ? setOpenPopup(card.popup) : setTab(card.tab as DashboardTab))}
              className="rounded-2xl border border-border bg-white/60 p-3 text-left hover:border-primary sm:p-5"
            >
              <p className="text-sm text-muted">{card.label}</p>
              <p className="font-serif-jp text-2xl font-bold text-primary">
                {count}
                <span className="ml-1 text-xs text-accent">件 ▾</span>
              </p>
            </button>
          ) : (
            <Link
              key={card.key}
              href={card.href!}
              className="rounded-2xl border border-border bg-white/60 p-3 hover:border-primary sm:p-5"
            >
              <p className="text-sm text-muted">{card.label}</p>
              <p className="font-serif-jp text-2xl font-bold text-primary">
                {count}
                <span className="ml-1 text-xs text-accent">件 ▾</span>
              </p>
            </Link>
          );
        })}
      </section>

      <TodoSection
        tab={tab}
        setTab={setTab}
        autoTodos={autoTodos}
        openTodos={openTodos}
        resolvedTodos={resolvedTodos}
        currentUserId={currentUserId}
        promoItems={promoItems}
        promoOrders={promoOrders}
        onViewPromoItem={setViewingPromoItem}
        onEditPromoItem={setEditingPromoItem}
        onAddPromoItem={() => setShowPromoModal(true)}
        canManagePromo={canCreateTemplate}
        announcementsPanel={announcementsPanel}
        managerNotesPanel={managerNotesPanel}
      />

      {showPromoModal ? <PromoItemModal onClose={() => setShowPromoModal(false)} /> : null}
      {viewingPromoItem ? (
        <PromoItemDetailModal
          item={viewingPromoItem}
          onEdit={() => {
            setEditingPromoItem(viewingPromoItem);
            setViewingPromoItem(null);
          }}
          onClose={() => setViewingPromoItem(null)}
        />
      ) : null}
      {editingPromoItem ? (
        <PromoItemModal editingItem={editingPromoItem} onClose={() => setEditingPromoItem(null)} />
      ) : null}
      {showTodoForm ? (
        <TodoModal
          currentUserName={currentUserName}
          recipientOptions={recipientOptions}
          onClose={() => setShowTodoForm(false)}
        />
      ) : null}

      {openPopup === "shortage" ? (
        <ShortagePopup entries={shortageEntries} onClose={() => setOpenPopup(null)} />
      ) : null}
      {openPopup === "unconfirmed" ? (
        <UnconfirmedShiftPopup
          entries={filterByTeam(unconfirmedShiftEntries)}
          onClose={closePopup}
          onAcknowledged={() => setNeedsRefresh(true)}
        />
      ) : null}
      {openPopup === "reports" ? (
        <PendingReportsPopup
          entries={groupFilter ? pendingReportEntries.filter((r) => r.monthlyKey === groupFilter) : filterByTeam(pendingReportEntries)}
          allowBulkApprove={Boolean(groupFilter)}
          onSelect={(entry) => {
            closePopup();
            setReportDetail(entry);
          }}
          onClose={closePopup}
        />
      ) : null}
      {reportDetail ? (
        <WorkReportDetailModal entry={reportDetail} workplaceOptions={contractClients} onClose={() => setReportDetail(null)} />
      ) : null}
      {openPopup === "contracts" ? (
        <PendingContractPopup
          staff={pendingContractStaff}
          expiringEntries={expiringContractStaff}
          missingDocumentEntries={missingDocumentStaff}
          awaitingConsentEntries={awaitingConsentStaff}
          onSelect={(staff) => {
            setOpenPopup(null);
            setGenerateTarget(staff);
          }}
          onClose={() => setOpenPopup(null)}
        />
      ) : null}
      {openPopup === "paidLeave" ? (
        <DuePaidLeaveGrantsPopup entries={duePaidLeaveGrants} onClose={() => setOpenPopup(null)} />
      ) : null}
      {generateTarget && !generateMode ? (
        <GenerateOrUploadChoiceModal
          staffName={generateTarget.name}
          onGenerate={() => setGenerateMode("generate")}
          onUpload={() => setGenerateMode("upload")}
          onClose={() => setGenerateTarget(null)}
        />
      ) : null}
      {generateTarget && generateMode === "generate" && !generateBaseTemplate ? (
        <ChooseBaseTemplateModal
          staffName={generateTarget.name}
          templates={contractTemplates}
          clients={contractClients}
          companyName={companyName}
          canCreateTemplate={canCreateTemplate}
          onNext={(t) => setGenerateBaseTemplate(t)}
          onClose={() => setGenerateTarget(null)}
        />
      ) : null}
      {generateTarget && generateMode === "generate" && generateBaseTemplate && !generateCustomize ? (
        <AssignOrCustomizeModal
          staffName={generateTarget.name}
          staffUserId={generateTarget.userId}
          template={generateBaseTemplate}
          onAssigned={endGenerateFlow}
          onCustomize={() => setGenerateCustomize(true)}
          onClose={endGenerateFlow}
        />
      ) : null}
      {generateTarget && generateMode === "generate" && generateBaseTemplate && generateCustomize ? (
        <TemplateModal
          clients={contractClients}
          companyName={companyName}
          editingTemplate={generateBaseTemplate}
          generateForStaff={{ userId: generateTarget.userId, name: generateTarget.name }}
          onClose={endGenerateFlow}
        />
      ) : null}
      {generateTarget && generateMode === "upload" ? (
        <UploadContractModal
          staffName={generateTarget.name}
          staffUserId={generateTarget.userId}
          uploadOnlyTemplates={uploadOnlyTemplates}
          onDone={endGenerateFlow}
          onClose={endGenerateFlow}
        />
      ) : null}
    </div>
  );
}

function TodoModal({
  currentUserName,
  recipientOptions,
  onClose,
}: {
  currentUserName: string;
  recipientOptions: { id: string; name: string }[];
  onClose: () => void;
}) {
  const [pending, startTransition] = useTransition();
  const [title, setTitle] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [recipientUserId, setRecipientUserId] = useState("");
  const [imageUrl, setImageUrl] = useState("");

  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/30 p-4" onClick={onClose}>
      <div
        className="max-h-popup w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-6 shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-1 flex items-center justify-between">
          <h3 className="font-serif-jp text-lg font-bold text-primary">やることリストを作成</h3>
          <button type="button" onClick={onClose} className="text-muted">
            ✕
          </button>
        </div>
        <p className="mb-4 text-xs text-muted">
          この会社アカウントに入れる全員（本部メンバー・チームのマネージャー/リーダー）に共有されるやることです。期日と宛先を指定してください。
        </p>

        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-xs">
            <span>
              内容<span className="text-red-600"> *</span>
            </span>
            <input
              type="text"
              placeholder="やることを入力"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="rounded-lg border border-border px-2 py-2 text-sm"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs">
            <span>
              いつまでにやるか（目安日）<span className="text-red-600"> *</span>
            </span>
            <input
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="rounded-lg border border-border px-2 py-2 text-sm"
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-xs">
              誰が出したか
              <input
                type="text"
                value={`${currentUserName}（自動入力）`}
                disabled
                className="rounded-lg border border-border bg-background px-2 py-2 text-sm text-muted"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span>
                誰宛か<span className="text-red-600"> *</span>
              </span>
              <select
                value={recipientUserId}
                onChange={(e) => setRecipientUserId(e.target.value)}
                className="rounded-lg border border-border px-2 py-2 text-sm"
              >
                <option value="">選択してください</option>
                {recipientOptions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <ImageDropzone label="画像添付（任意）" imageUrl={imageUrl} onChange={setImageUrl} size="sm" />
        </div>

        <button
          type="button"
          disabled={pending || !title || !dueDate || !recipientUserId}
          onClick={() =>
            startTransition(async () => {
              await createManualTodoAction({ title, dueDate, recipientUserId, imageUrl: imageUrl || undefined });
              onClose();
            })
          }
          className="mt-4 w-full rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
        >
          作成する
        </button>
      </div>
    </div>
  );
}

// 販促品の並び順を1つ上／下へ（スタッフの商品一覧にこの順で出る）
function PromoMoveButton({ id, direction, disabled }: { id: string; direction: "up" | "down"; disabled: boolean }) {
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const label = direction === "up" ? "前へ" : "後ろへ";
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      data-testid={`promo-move-${direction}`}
      disabled={disabled || pending}
      onClick={() =>
        startTransition(async () => {
          await movePromoItemAction(id, direction);
          router.refresh();
        })
      }
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-border text-muted hover:border-primary hover:text-primary disabled:opacity-30 disabled:hover:border-border disabled:hover:text-muted"
    >
      <svg viewBox="0 0 20 20" className={`h-3.5 w-3.5 ${direction === "up" ? "" : "rotate-180"}`} fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <path d="M5 12l5-5 5 5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );
}

function PromoVisibilityBadge({ item }: { item: PromoItem }) {
  return (
    <span
      className={`rounded-full px-2 py-0.5 text-[11px] ${
        item.visibility === "PUBLIC" ? "bg-accent/15 text-accent" : "bg-background text-muted"
      }`}
      data-testid="promo-visibility-badge"
    >
      {item.visibility === "PUBLIC" ? "フリー掲載" : "自社スタッフのみ"}
    </span>
  );
}

// 商品を入れ替える目安（❤️の人数と、交換された回数）
function PromoItemStats({ item }: { item: PromoItem }) {
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted" data-testid="promo-stats">
      <span className="inline-flex items-center gap-1">
        <HeartIcon filled className="h-3.5 w-3.5 text-rose-500" />
        {item.favoriteCount}人{item.visibility === "PUBLIC" ? `（自社${item.ownFavoriteCount}人）` : ""}
      </span>
      <span>交換 {item.redeemedCount}回</span>
    </p>
  );
}

// 販促品の詳細（見るだけ）。直す時は「編集」から
function PromoItemDetailModal({ item, onEdit, onClose }: { item: PromoItem; onEdit: () => void; onClose: () => void }) {
  const images = item.imageUrls.length > 0 ? item.imageUrls : item.imageUrl ? [item.imageUrl] : [];
  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/30 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-label={item.name}
        className="max-h-popup w-full max-w-sm overflow-y-auto rounded-2xl bg-white p-6 shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-start justify-between gap-3">
          <h3 className="font-serif-jp text-lg font-bold text-primary">{item.name}</h3>
          <button type="button" onClick={onClose} aria-label="閉じる" className="shrink-0 text-muted">
            ✕
          </button>
        </div>
        <PromoImageSlider images={images} />
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <span className="font-serif-jp text-lg font-bold text-primary">{item.pointsCost}pt</span>
          <span className="text-sm text-muted">残{item.stock}個</span>
          <PromoVisibilityBadge item={item} />
        </div>
        <div className="mb-2">
          <PromoItemStats item={item} />
        </div>
        {item.description ? <p className="whitespace-pre-line text-sm text-muted">{item.description}</p> : null}
        <button
          type="button"
          onClick={onEdit}
          className="mt-4 w-full rounded-lg border border-border px-4 py-2 text-sm font-semibold hover:border-primary hover:text-primary"
        >
          編集
        </button>
      </div>
    </div>
  );
}

function PromoItemModal({ editingItem, onClose }: { editingItem?: PromoItem; onClose: () => void }) {
  const [pending, startTransition] = useTransition();
  const [imageUrls, setImageUrls] = useState<string[]>(editingItem?.imageUrls ?? []);
  const [uploading, setUploading] = useState(false);
  const [name, setName] = useState(editingItem?.name ?? "");
  const [pointsCost, setPointsCost] = useState(editingItem ? String(editingItem.pointsCost) : "");
  const [stock, setStock] = useState(editingItem ? String(editingItem.stock) : "");
  const [description, setDescription] = useState(editingItem?.description ?? "");
  const [visibility, setVisibility] = useState<"OWN_STAFF" | "PUBLIC">(editingItem?.visibility ?? "OWN_STAFF");
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // 新しく登録する時だけ「登録できない商品ではありません」の✅が必要（編集では聞かない）
  const [prohibitedChecked, setProhibitedChecked] = useState(false);
  const canSubmit =
    imageUrls.length > 0 && !uploading && Boolean(name) && isCount(pointsCost, 1) && isCount(stock, 0) && (Boolean(editingItem) || prohibitedChecked);

  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/30 p-4" onClick={onClose}>
      <div
        className="max-h-popup w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-6 shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4">
          <div className="flex items-center justify-between">
            <h3 className="flex items-center gap-1.5 font-serif-jp text-lg font-bold text-primary">
              販促品を{editingItem ? "編集" : "登録"}
              <InfoPopupButton title="販促品について">
                TeeRAで稼働するスタッフに販促品を提供し、自社をPRできる機能です。スタッフは業務報告のたびにポイントが貯まり、そのポイントでこの販促品と交換できます。「フリー掲載」にすると、自社のスタッフ以外（TeeRAで働くほかの会社のスタッフ）も交換できます。商品の価値に見合った交換ポイント数を設定してください。
                <span data-testid="promo-rules" className="mt-3 block">
                  <span className="block font-semibold text-primary">登録できない商品</span>
                  お酒・たばこ（20歳未満のスタッフもいるため）、医薬品、商品券・金券などの現金に近いもの、危険物、生き物は登録できません。
                </span>
                <span className="mt-3 block">
                  <span className="block font-semibold text-primary">発送と税金について</span>
                  発送・商品の品質・お問い合わせは登録した会社の対応になります。自社のスタッフに渡す販促品は給与（現物給与）として課税の対象になる場合があるため、扱いは顧問の税理士などにご確認ください。
                </span>
              </InfoPopupButton>
            </h3>
            <button type="button" onClick={onClose} className="text-muted">
              ✕
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1 text-xs">
            <span>
              商品画像<span className="text-red-600"> *</span>
            </span>
            <PromoImagePicker value={imageUrls} onChange={setImageUrls} onUploadingChange={setUploading} />
          </div>
          <div className="flex flex-col gap-3">
            <label className="flex flex-col gap-1 text-xs">
              <span>
                商品名<span className="text-red-600"> *</span>
              </span>
              <input
                type="text"
                placeholder="例：オリジナルタオル"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="rounded-lg border border-border px-2 py-2 text-sm"
              />
            </label>
            <label className="flex flex-1 flex-col gap-1 text-xs">
              詳細説明文（任意）
              <textarea
                placeholder="商品の説明など"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="flex-1 resize-none rounded-lg border border-border px-2 py-2 text-sm"
              />
            </label>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-4">
          <label className="flex flex-col gap-1 text-xs">
            <span>
              交換ポイント<span className="text-red-600"> *</span>
            </span>
            <input
              type="number"
              placeholder="例：500"
              value={pointsCost}
              onChange={(e) => setPointsCost(e.target.value)}
              className="rounded-lg border border-border px-2 py-2 text-sm"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs">
            <span>
              在庫数<span className="text-red-600"> *</span>
            </span>
            <input
              type="number"
              placeholder="例：20"
              value={stock}
              onChange={(e) => setStock(e.target.value)}
              className="rounded-lg border border-border px-2 py-2 text-sm"
            />
          </label>
        </div>

        <div className="mt-4 flex flex-col gap-1 text-xs" data-testid="promo-visibility">
          <span>掲載先</span>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ["OWN_STAFF", "自社スタッフのみ", "自社に所属しているスタッフだけが見られます"],
                ["PUBLIC", "フリー掲載", "TeeRAで働くほかの会社のスタッフも交換できます"],
              ] as const
            ).map(([value, label, note]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={visibility === value}
                onClick={() => setVisibility(value)}
                className={`rounded-lg border px-3 py-2 text-left ${
                  visibility === value ? "border-primary bg-primary text-primary-foreground" : "border-border bg-white"
                }`}
              >
                <span className="block text-sm font-semibold">{label}</span>
                <span className={`block text-[11px] ${visibility === value ? "text-primary-foreground/80" : "text-muted"}`}>{note}</span>
              </button>
            ))}
          </div>
          {visibility === "PUBLIC" ? (
            <span className="text-muted">ほかの会社のスタッフが交換した時は、発送に必要な名前・住所・電話番号が届きます。</span>
          ) : null}
        </div>

        {editingItem ? null : (
          <label className="mt-4 flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={prohibitedChecked}
              onChange={(e) => setProhibitedChecked(e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0"
            />
            <span>
              お酒・たばこ・医薬品・金券など、登録できない商品ではありません（
              <a href="/terms" target="_blank" rel="noreferrer" className="text-primary underline" onClick={(e) => e.stopPropagation()}>
                利用規約 第6条
              </a>
              ）
            </span>
          </label>
        )}

        <button
          type="button"
          disabled={pending || !canSubmit}
          onClick={() =>
            startTransition(async () => {
              const payload = {
                imageUrls,
                name,
                pointsCost: Number(pointsCost),
                stock: Number(stock),
                description: description || undefined,
                visibility,
              };
              if (editingItem) {
                await updatePromoItemAction(editingItem.id, payload);
              } else {
                await createPromoItemAction({ ...payload, prohibitedItemsChecked: prohibitedChecked });
              }
              onClose();
            })
          }
          className="mt-4 w-full rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
        >
          保存する
        </button>

        {editingItem ? (
          <button
            type="button"
            onClick={() => setShowDeleteConfirm(true)}
            className="mt-3 w-full text-center text-sm text-red-600"
          >
            この販促品を削除する
          </button>
        ) : null}
        {deleteError ? <p className="mt-2 text-xs text-red-600">{deleteError}</p> : null}
      </div>

      {showDeleteConfirm && editingItem ? (
        <ConfirmDialog
          message={`「${editingItem.name}」を削除しますか？`}
          confirmLabel="削除する"
          pending={pending}
          onCancel={() => setShowDeleteConfirm(false)}
          onConfirm={() =>
            startTransition(async () => {
              const result = await deletePromoItemAction(editingItem.id);
              setShowDeleteConfirm(false);
              if (result.error) setDeleteError(result.error);
              else onClose();
            })
          }
        />
      ) : null}
    </div>
  );
}

function PopupShell({
  title,
  subtitle,
  onClose,
  children,
}: {
  title: string;
  subtitle: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/30 p-4" onClick={onClose}>
      <div
        className="max-h-popup w-full max-w-xl overflow-y-auto rounded-2xl bg-white p-6 shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-1 flex items-center justify-between">
          <h3 className="font-serif-jp text-lg font-bold text-primary">{title}</h3>
          <button type="button" onClick={onClose} className="text-muted">
            ✕
          </button>
        </div>
        <p className="mb-4 text-xs text-muted">{subtitle}</p>
        <div className="flex flex-col gap-2">{children}</div>
      </div>
    </div>
  );
}

function ShortagePopup({ entries, onClose }: { entries: ShortageEntry[]; onClose: () => void }) {
  return (
    <PopupShell
      title="欠員シフト"
      subtitle="担当スタッフが決まっていない募集中のシフトです。カレンダーで確認して割り当ててください"
      onClose={onClose}
    >
      {entries.map((r) => (
        <Link
          key={r.id}
          href={`/company/calendar?date=${r.date}`}
          className="flex flex-col items-start gap-2 rounded-xl border border-border/60 p-4 text-sm hover:border-primary/60 sm:flex-row sm:items-center sm:justify-between"
        >
          <div>
            <p className="font-medium">{formatDateJa(r.date)}</p>
            <p className="text-muted">
              {r.title} {formatTimeRange(r.startTime, r.endTime)} 残り{r.maxEntries - r.filled}名（{r.filled}/
              {r.maxEntries}）
            </p>
          </div>
          <span className="hidden shrink-0 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground sm:inline-block">
            カレンダーで確認
          </span>
        </Link>
      ))}
      {entries.length === 0 ? <p className="text-center text-muted">欠員のあるシフトはありません。</p> : null}
    </PopupShell>
  );
}

const DESIRE_LABEL: Record<string, string> = {
  WORK: "出勤希望",
  OFF: "休み希望",
};

// 申請カレンダーの色の意味（出てくる色だけ並べる）
function RequestColorLegend({
  work,
  off,
  shift,
  workLegend,
}: {
  work: boolean;
  off: boolean;
  shift: boolean;
  // 備考ごとの色分けの説明（出勤希望）
  workLegend?: NoteColor[];
}) {
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted" data-testid="request-legend">
      {work
        ? (workLegend ?? [{ ring: "ring-blue-400", label: "出勤希望" }]).map((l) => (
            <span key={l.ring} className="flex items-center gap-1">
              <span className={`inline-block h-3 w-3 shrink-0 rounded ring-2 ring-inset ${l.ring}`} />
              {l.label}
            </span>
          ))
        : null}
      {off ? (
        <span className="flex items-center gap-1">
          <span className="inline-block h-3 w-3 rounded ring-2 ring-inset ring-red-400" />
          休み希望
        </span>
      ) : null}
      {shift ? (
        <span className="flex items-center gap-1">
          <span className="inline-block h-3 w-3 rounded bg-green-100" />
          シフト作成済み
        </span>
      ) : null}
    </p>
  );
}

function UnconfirmedShiftPopup({
  entries,
  onClose,
  onAcknowledged,
}: {
  entries: UnconfirmedShiftEntry[];
  onClose: () => void;
  onAcknowledged: () => void;
}) {
  // 休み希望の「休みで確定」「見送る」を押したものは、すぐ一覧から消す（件数は一覧を閉じた時に読み直す）
  const [acknowledged, setAcknowledged] = useState<Set<string>>(new Set());
  const [, startTransition] = useTransition();
  // まとめたカードの申請すべてに対して行う
  // シフトが入っていて、まだ確定していないカード（外して確定するかを聞く）
  const [withShift, setWithShift] = useState<Record<string, { dates: string[]; error?: string }>>({});
  function acknowledge(entry: UnconfirmedShiftEntry, dismiss = false, releaseShifts = false) {
    setAcknowledged((prev) => new Set(prev).add(entry.id));
    startTransition(async () => {
      const dates: string[] = [];
      let error: string | undefined;
      for (const id of entry.requestIds) {
        if (dismiss) {
          await dismissOffRequestAction(id);
          continue;
        }
        const result = await acknowledgeOffRequestAction(id, { releaseShifts });
        if (result.status === "has_shift") dates.push(...result.dates);
        else if (result.status === "error") error = result.reason;
      }
      if (dates.length > 0 || error) {
        // 確定できなかったので、カードを戻して聞く
        setWithShift((prev) => ({ ...prev, [entry.id]: { dates: dates.length > 0 ? [...new Set(dates)].sort() : (prev[entry.id]?.dates ?? []), error } }));
        setAcknowledged((prev) => new Set([...prev].filter((id) => id !== entry.id)));
      }
      onAcknowledged();
    });
  }
  const visible = entries.filter((r) => !acknowledged.has(r.id));
  return (
    <PopupShell
      title="未確定シフト"
      subtitle="スタッフから提出された希望シフトです。ここから直接カレンダーで確認できます"
      onClose={onClose}
    >
      {visible.map((r) => {
        const workColors = r.desire === "WORK" ? buildWorkRequestColors(r.requests) : null;
        return (
        <div key={r.id} className="flex flex-col gap-2 rounded-xl border border-border/60 p-4 text-sm" data-testid="unconfirmed-card">
          <p className="flex items-center justify-between gap-2 font-medium">
            <span>
              {r.staffName}さん（{r.usePaidLeave ? "有給休暇の希望" : (DESIRE_LABEL[r.desire] ?? r.desire)}）
            </span>
            {r.requests.length > 1 ? (
              <span className="shrink-0 rounded-full bg-background px-2 py-0.5 text-[11px] text-muted" data-testid="request-count">
                申請{r.requests.length}件
              </span>
            ) : null}
          </p>
          {/* 申請した日を月のカレンダーで示す（色の付いた日を押すと、その日のカレンダーが開く） */}
          <RequestDatesCalendar
            dates={r.dates}
            hrefFor={(d) => `/company/calendar?date=${d}`}
            tone={r.desire === "OFF" ? "off" : "work"}
            offDates={r.offDates}
            shiftDates={r.shiftDates}
            ringByDate={workColors?.byDate}
          />
          <RequestColorLegend
            work={r.desire === "WORK"}
            off={r.desire === "OFF" || r.offDates.length > 0}
            shift={r.shiftDates.some((d) => [...r.dates, ...r.offDates].some((x) => x.slice(0, 7) === d.slice(0, 7)))}
            workLegend={workColors?.legend}
          />
          {/* 休み希望の備考は、カレンダーの下に目立つように出す（出勤希望の備考は上の色の説明に出る） */}
          {r.desire === "OFF" && r.notes.length > 0 ? (
            <p className="whitespace-pre-wrap break-words rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-950" data-testid="request-note">
              備考：{r.notes.join("／")}
            </p>
          ) : null}
          {withShift[r.id] ? (
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-950" data-testid="off-request-has-shift">
              {withShift[r.id].error ??
                `${withShift[r.id].dates.map((d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`).join("・")}はシフトが入っています`}
            </p>
          ) : null}
          {/* 確認と作成を下に横並び。作成（その申請の日が全部選ばれた状態で開く）が主な操作なので塗りつぶし */}
          <div className="grid grid-cols-2 gap-2">
            <Link
              href={`/company/calendar?date=${r.dates[0]}`}
              className="rounded-lg border border-primary px-3 py-2 text-center text-xs font-semibold text-primary hover:bg-primary/5"
            >
              カレンダーで確認
            </Link>
            {r.desire === "WORK" ? (
              <Link
                href={`/company/calendar?y=${Number(r.dates[0].slice(0, 4))}&m=${Number(r.dates[0].slice(5, 7))}&assignRequest=${r.requestIds.join(",")}`}
                className="rounded-lg bg-primary px-3 py-2 text-center text-xs font-semibold text-primary-foreground"
                data-testid="create-shift-from-request"
              >
                シフトを作る
              </Link>
            ) : (
              // 休み希望は「休みで確定」か「見送る」で一覧から消える（スタッフ側の表示も変わる）
              <button
                type="button"
                onClick={() => acknowledge(r, false, Boolean(withShift[r.id]))}
                className="rounded-lg bg-primary px-3 py-2 text-center text-xs font-semibold text-primary-foreground"
                data-testid="acknowledge-off-request"
              >
                {withShift[r.id] ? "シフトを外して確定" : r.usePaidLeave ? "有給休暇で確定" : "休みで確定"}
              </button>
            )}
          </div>
          {r.desire === "OFF" ? (
            <button
              type="button"
              onClick={() => acknowledge(r, true)}
              className="self-center text-xs text-muted underline hover:text-red-700"
              data-testid="dismiss-off-request"
            >
              休みにできないので見送る
            </button>
          ) : null}
        </div>
        );
      })}
      {visible.length === 0 ? <p className="text-center text-muted">未確定の希望シフトはありません。</p> : null}
    </PopupShell>
  );
}

function PendingReportsPopup({
  entries,
  allowBulkApprove,
  onSelect,
  onClose,
}: {
  entries: PendingReportEntry[];
  allowBulkApprove?: boolean;
  onSelect: (entry: PendingReportEntry) => void;
  onClose: () => void;
}) {
  const [pending, startTransition] = useTransition();
  const [confirmBulk, setConfirmBulk] = useState(false);
  const longCount = entries.filter((e) => e.timeCheck.warning).length;
  return (
    <PopupShell title="業務報告未承認" subtitle="確認して承認・差戻しを行ってください" onClose={onClose}>
      {allowBulkApprove && entries.length > 0 ? (
        confirmBulk ? (
          <div className="flex flex-col gap-2 rounded-xl bg-background p-3 text-sm">
            <p>この{entries.length}件をまとめて承認します。よろしいですか？</p>
            {longCount > 0 ? (
              <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900" data-testid="bulk-time-warning">
                ⚠️ 勤務時間が長い報告が{longCount}件あります。先に内容を確かめてください。
              </p>
            ) : null}
            <div className="flex gap-2">
              <button type="button" onClick={() => setConfirmBulk(false)} className="flex-1 rounded-lg border border-border px-3 py-1.5 text-xs">
                やめる
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() =>
                  startTransition(async () => {
                    await approveWorkReportsAction(entries.map((e) => e.id));
                    onClose();
                  })
                }
                className="flex-1 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-50"
              >
                まとめて承認する
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setConfirmBulk(true)}
            className="rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground"
          >
            {entries.length}件をまとめて承認
          </button>
        )
      ) : null}
      {entries.map((r) => (
        // カード全体を押すと確認画面が開く。1行目：名前、2行目：日付と時間、3行目：チーム・勤務先（変な所で折り返さないよう分ける）
        <button
          key={r.id}
          type="button"
          onClick={() => onSelect(r)}
          className="flex w-full items-center gap-3 rounded-xl border border-border/60 bg-white p-4 text-left text-sm hover:bg-background"
          data-testid="pending-report-row"
        >
          <div className="min-w-0 flex-1">
            <p className="font-medium">
              {r.isUnscheduled ? <UnscheduledBadge /> : null}
              {r.staffName}
            </p>
            <p className="mt-0.5 flex flex-wrap gap-x-2 text-foreground/80">
              <span className="whitespace-nowrap">{formatDateJa(r.date)}</span>
              <span className="whitespace-nowrap">{formatTimeRange(r.startTime, r.endTime)}</span>
            </p>
            <p className="mt-0.5 truncate text-xs text-muted">
              {[r.teamName, r.workplaceName, r.taskName].filter(Boolean).join("・")}
            </p>
            {r.timeCheck.warning ? (
              <p className="mt-1 text-xs font-semibold text-amber-800">⚠️ 勤務時間が長い報告（実働{r.computedHours}時間）</p>
            ) : null}
          </div>
          <span className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground">確認する</span>
        </button>
      ))}
      {entries.length === 0 ? <p className="text-center text-muted">承認待ちの業務報告はありません。</p> : null}
    </PopupShell>
  );
}

function WorkReportDetailModal({
  entry,
  workplaceOptions,
  onClose,
}: {
  entry: PendingReportEntry;
  workplaceOptions: ClientOption[];
  onClose: () => void;
}) {
  const [pending, startTransition] = useTransition();
  // 設定＞業務報告タブと同じ3つの操作（承認／スタッフに直してもらう／
  // 時間を直して確認してもらう）をここからも行えるようにする。
  const [mode, setMode] = useState<"choose" | "reject" | "correct">("choose");
  const [rejectionReason, setRejectionReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/30 p-4" onClick={onClose}>
      <div
        className="max-h-popup w-full max-w-xl overflow-y-auto rounded-2xl bg-white p-6 shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-1 flex items-center justify-between">
          <h3 className="font-serif-jp text-lg font-bold text-primary">業務報告の確認</h3>
          <button type="button" onClick={onClose} className="text-muted">
            ✕
          </button>
        </div>
        <div className="mb-4 flex flex-col gap-0.5 text-xs text-muted">
          <p>
            {entry.isUnscheduled ? <UnscheduledBadge /> : null}
            {entry.staffName}・{entry.teamName ?? "自社"}・{formatDateJa(entry.date)}
            {entry.taskName ? `・${entry.taskName}` : ""}
          </p>
          <p data-testid="report-workplace">
            勤務先：
            {entry.workplaceChangedByStaffFrom ? (
              <span className="font-semibold text-amber-700">
                {entry.workplaceChangedByStaffFrom} → {entry.workplaceName}（スタッフが変更）
              </span>
            ) : (
              entry.workplaceName
            )}
          </p>
        </div>

        {entry.outcome === "出勤した" ? (
          <>
            <p className="mb-2 text-xs font-semibold text-muted">タイムカード（アプリ打刻）</p>
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-xl bg-background p-3">
                <p className="text-xs text-muted">出勤</p>
                <p className="text-lg font-semibold">{entry.clockIn ?? "—"}</p>
              </div>
              <div className="rounded-xl bg-background p-3">
                <p className="text-xs text-muted">退勤</p>
                <p className="text-lg font-semibold">{entry.clockOut ?? "—"}</p>
              </div>
              <div className="rounded-xl bg-background p-3">
                <p className="text-xs text-muted">休憩時間</p>
                <p className="text-lg font-semibold">
                  {entry.breakMinutes > 0 ? `${entry.breakMinutes}分` : "—"}
                </p>
              </div>
              <div className="rounded-xl bg-background p-3">
                <p className="text-xs text-muted">実働時間</p>
                <p className="text-lg font-semibold">{entry.computedHours}時間</p>
              </div>
            </div>
            <ReportTimeNotes check={entry.timeCheck} className="mt-3" />
          </>
        ) : (
          <p className="rounded-xl bg-background p-3 text-sm">{entry.outcome}</p>
        )}

        <p className="mb-1 mt-4 text-xs font-semibold text-muted">本人のコメント</p>
        <p className="text-sm">{entry.comment || "コメントはありません"}</p>

        {error ? <p className="mt-2 text-xs text-red-600">{error}</p> : null}

        {mode === "correct" ? (
          <div className="mt-4">
            <WorkReportCorrectionForm
              workReportId={entry.id}
              initialClockIn={entry.clockIn}
              initialClockOut={entry.clockOut}
              initialBreakMinutes={entry.breakMinutes}
              initialTaskName={entry.taskName}
              staffIsProxy={entry.staffIsProxy}
              onDone={onClose}
              workplaceOptions={workplaceOptions}
              currentRelationshipId={entry.companyRelationshipId}
              workplaceLocked={entry.workplaceLocked}
              initialOutcome={entry.outcome === "出勤した" ? "WORKED" : entry.outcome === "欠勤" ? "ABSENT" : "CANCELLED_BY_EMPLOYER"}
            />
            <button
              type="button"
              onClick={() => setMode("choose")}
              className="mt-2 w-full py-1.5 text-xs text-muted underline"
            >
              戻る
            </button>
          </div>
        ) : mode === "reject" ? (
          <div className="mt-4">
            <label className="flex flex-col gap-0.5 text-xs">
              <span className="text-muted">直してほしい内容（スタッフに表示されます。スタッフが自分で直して再提出します）</span>
              <textarea
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
                placeholder="例：業務内容を具体的に記入してください"
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                rows={3}
              />
            </label>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                onClick={() => setMode("choose")}
                className="flex-1 rounded-lg border border-border px-4 py-2 text-sm text-foreground/70"
              >
                戻る
              </button>
              <button
                type="button"
                disabled={pending || !rejectionReason.trim()}
                onClick={() =>
                  startTransition(async () => {
                    const result = await rejectWorkReportAction(entry.id, rejectionReason.trim());
                    if (result.status === "error") {
                      setError(result.reason);
                      return;
                    }
                    onClose();
                  })
                }
                className="flex-1 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
              >
                スタッフに戻す
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-5 flex flex-col gap-2">
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                startTransition(async () => {
                  const result = await approveWorkReportAction(entry.id);
                  if (result.status === "error") {
                    setError(result.reason);
                    return;
                  }
                  onClose();
                })
              }
              className="w-full rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-60"
            >
              承認する
            </button>
            <div className={`grid gap-2 ${entry.staffIsProxy ? "" : "grid-cols-2"}`}>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => setMode("correct")}
                  className="rounded-lg border border-primary px-2 py-2.5 text-xs font-semibold text-primary disabled:opacity-60"
                >
                  内容を直す
                </button>
              {entry.staffIsProxy ? null : (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => setMode("reject")}
                  className="rounded-lg border border-border px-2 py-2.5 text-xs font-semibold text-foreground/70 disabled:opacity-60"
                >
                  スタッフに直してもらう
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// 「契約書未確認」「契約満了間近」「書類未提出」は元は別々のポップアップだったが、
// ダッシュボードのカードを1枚に統合したのに合わせてポップアップも1つに
// まとめている（各項目は元のバッジで種別が分かるようにしてある）。
function PendingContractPopup({
  staff,
  expiringEntries,
  missingDocumentEntries: allMissingDocumentEntries,
  awaitingConsentEntries = [],
  onSelect,
  onClose,
}: {
  staff: PendingContractStaff[];
  expiringEntries: ExpiringContractStaff[];
  missingDocumentEntries: MissingDocumentStaff[];
  awaitingConsentEntries?: AwaitingConsentStaff[];
  onSelect: (staff: PendingContractStaff) => void;
  onClose: () => void;
}) {
  // 署名待ちの人の書類の未提出は、署名待ちの行に一緒に出す（同じ人を2行に分けない）
  const missingByUser = new Map(allMissingDocumentEntries.map((e) => [e.userId, e.missing]));
  const missingDocumentEntries = allMissingDocumentEntries.filter((e) => !awaitingConsentEntries.some((a) => a.userId === e.userId));
  return (
    <PopupShell title="契約書未確認" subtitle="未締結・署名待ち・まもなく満了する契約と、身分証・振込先が未提出のスタッフです" onClose={onClose}>
      {staff.map((s) => (
        <div key={s.userId} className="flex items-center justify-between gap-2 rounded-xl border border-border/60 p-4 text-sm">
          <div className="min-w-0">
            <p className="font-medium">{s.name}</p>
            <div className="mt-1 flex flex-wrap gap-1.5">
              <span className="whitespace-nowrap rounded-full bg-rose-100 px-2 py-0.5 text-xs text-rose-800">未送付</span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onSelect(s)}
            className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground"
          >
            契約書管理
          </button>
        </div>
      ))}
      {/* 契約書を送ったが、本人がまだ署名していない（署名するまで本人はアプリを使えない） */}
      {awaitingConsentEntries.map((e) => (
        <div key={`consent-${e.userId}`} className="flex items-center justify-between gap-2 rounded-xl border border-border/60 p-4 text-sm" data-testid="awaiting-consent-row">
          <div className="min-w-0">
            <p className="font-medium">{e.name}</p>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <span className="whitespace-nowrap rounded-full bg-sky-100 px-2 py-0.5 text-xs text-sky-800">署名待ち</span>
              {(missingByUser.get(e.userId) ?? []).map((m) => (
                <span key={m} className="whitespace-nowrap rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800">
                  {REQUIRED_DOCUMENT_LABEL[m]}未提出
                </span>
              ))}
            </div>
          </div>
          <Link
            href={`/company/roster?staff=${e.userId}&tab=contracts`}
            className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground"
          >
            確認する
          </Link>
        </div>
      ))}
      {expiringEntries.map((e) => (
        <div key={e.staffContractId} className="flex items-center justify-between gap-2 rounded-xl border border-border/60 p-4 text-sm">
          <div className="min-w-0">
            <p className="font-medium">{e.staffName}</p>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <span className="whitespace-nowrap rounded-full bg-orange-100 px-2 py-0.5 text-xs text-orange-800">
                {e.contractEndDate}まで
              </span>
              <span className="text-xs text-muted">{e.contractTitle}</span>
            </div>
          </div>
          <Link
            href={`/company/roster?staff=${e.staffUserId}&tab=contracts`}
            className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground"
          >
            契約内容を確認
          </Link>
        </div>
      ))}
      {/* 会社が必須にしている身分証・振込先をまだ出していないスタッフ（本人にはホームで登録を促している。
          会社側でスタッフ詳細から代わりに登録することもできる） */}
      {missingDocumentEntries.map((e) => (
        <div key={`doc-${e.userId}`} className="flex items-center justify-between gap-2 rounded-xl border border-border/60 p-4 text-sm">
          {/* 名前の行と札の行に分ける（札が途中で折り返して不揃いにならないように） */}
          <div className="min-w-0">
            <p className="font-medium">{e.name}</p>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {e.missing.map((m) => (
                <span key={m} className="whitespace-nowrap rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800">
                  {REQUIRED_DOCUMENT_LABEL[m]}未提出
                </span>
              ))}
            </div>
          </div>
          <Link
            href={`/company/roster?staff=${e.userId}`}
            className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground"
          >
            確認する
          </Link>
        </div>
      ))}
      {staff.length === 0 && awaitingConsentEntries.length === 0 && expiringEntries.length === 0 && missingDocumentEntries.length === 0 ? (
        <p className="text-center text-muted">対応が必要な契約・書類はありません。</p>
      ) : null}
    </PopupShell>
  );
}

// 契約満了と違い、予定日を過ぎても一覧から自動では外れない（放置すると
// 労基法上のリスクがあるため）。実際に消えるのは「確認する」から付与する
// か、ここで「付与しない」を押して見送る（次回予定日が1年後に更新される）
// かのどちらか。
function DuePaidLeaveGrantsPopup({ entries, onClose }: { entries: DuePaidLeaveGrant[]; onClose: () => void }) {
  const [pending, startTransition] = useTransition();
  const [skippedIds, setSkippedIds] = useState<Set<string>>(new Set());
  const visibleEntries = entries.filter((e) => !skippedIds.has(e.membershipId));
  const [today] = useState(() => todayJst());

  return (
    <PopupShell title="有給付与" subtitle="次回付与予定日が近づいている、または過ぎています" onClose={onClose}>
      {visibleEntries.map((e) => {
        const overdue = e.nextGrantDate < today;
        return (
          // 名前と予定日は左に2段で、ボタンは右にまとめる（狭い画面で名前や日付が途中で折り返さないように）
          <div key={e.membershipId} className="flex items-center justify-between gap-3 rounded-xl border border-border/60 p-4 text-sm" data-testid="paid-leave-grant-row">
            <div className="min-w-0">
              <p className="truncate font-medium">{e.staffName}</p>
              <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                <span className="whitespace-nowrap">付与予定 {e.nextGrantDate.replaceAll("-", "/")}</span>
                {overdue ? (
                  <span className="whitespace-nowrap rounded-full bg-red-50 px-2 py-0.5 text-red-700">過ぎています</span>
                ) : null}
              </p>
            </div>
            <div className="flex shrink-0 flex-col gap-1.5 sm:flex-row sm:items-center">
              <Link
                href={`/company/roster?staff=${e.staffUserId}&tab=contracts`}
                className="whitespace-nowrap rounded-lg bg-primary px-3 py-1.5 text-center text-xs font-semibold text-primary-foreground sm:order-2"
              >
                確認する
              </Link>
              <button
                type="button"
                disabled={pending}
                onClick={() =>
                  startTransition(async () => {
                    await skipStaffPaidLeaveGrantAction(e.membershipId);
                    setSkippedIds((prev) => new Set(prev).add(e.membershipId));
                  })
                }
                className="whitespace-nowrap rounded-lg border border-border px-3 py-1.5 text-xs text-muted disabled:opacity-60 sm:order-1"
              >
                付与しない
              </button>
            </div>
          </div>
        );
      })}
      {visibleEntries.length === 0 ? <p className="text-center text-muted">付与予定のスタッフはいません。</p> : null}
    </PopupShell>
  );
}

type MissingDocumentStaff = { userId: string; name: string; missing: RequiredDocument[] };
type AwaitingConsentStaff = { userId: string; name: string; contractTitle: string };

function TodoSection({
  tab,
  setTab,
  autoTodos,
  openTodos,
  resolvedTodos,
  currentUserId,
  promoItems,
  promoOrders,
  onViewPromoItem,
  onEditPromoItem,
  onAddPromoItem,
  canManagePromo,
  announcementsPanel,
  managerNotesPanel,
}: {
  onAddPromoItem: () => void;
  canManagePromo: boolean;
  announcementsPanel?: ReactNode;
  managerNotesPanel?: ReactNode;
  tab: DashboardTab;
  setTab: (t: DashboardTab) => void;
  autoTodos: AutoTodo[];
  openTodos: OpenTodo[];
  resolvedTodos: ResolvedTodo[];
  currentUserId: string;
  promoItems: PromoItem[];
  promoOrders: PromoOrder[];
  onViewPromoItem: (item: PromoItem) => void;
  onEditPromoItem: (item: PromoItem) => void;
}) {
  const [pending, startTransition] = useTransition();
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // やることの下の「解決済み」（ふだんは畳んでおく）
  const [showResolved, setShowResolved] = useState(false);
  // 振替の「キャンセル料を決める」を開いているシフト
  const [commentDraft, setCommentDraft] = useState("");
  const [orderFilter, setOrderFilter] = useState<"all" | "pending">("all");
  const [pageSize, setPageSize] = useState(10);
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null);
  const [shipConfirmId, setShipConfirmId] = useState<string | null>(null);

  const filteredOrders =
    orderFilter === "pending" ? promoOrders.filter((o) => o.status !== "SHIPPED") : promoOrders;
  const visibleOrders = filteredOrders.slice(0, pageSize);
  const shipConfirmOrder = promoOrders.find((o) => o.id === shipConfirmId) ?? null;

  return (
    <section className="rounded-2xl border border-border bg-white/60 p-3 sm:p-6">
      {/* スマホでもタブが横にはみ出さないよう、均等割りにして文字を少し小さくする */}
      <div data-dashboard-tabs className="mb-3 flex border-b border-border sm:gap-1">
        {[
          { key: "active", label: "やること" },
          ...(announcementsPanel ? [{ key: "announcements", label: "お知らせ" }] : []),
          ...(managerNotesPanel ? [{ key: "managerNotes", label: "管理メモ" }] : []),
          { key: "promoList", label: "販促品" },
        ].map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key as DashboardTab)}
            className={`min-w-0 flex-1 whitespace-nowrap border-b-2 px-0.5 py-2 text-[13px] font-semibold sm:flex-none sm:px-3 sm:text-sm ${tab === t.key || (t.key === "promoList" && tab === "promoOrders") ? "border-accent text-primary" : "border-transparent text-muted"}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "active" ? (
        <ul className="flex flex-col gap-2">
          {autoTodos.map((item) => (
            <li key={item.id}>
              <Link
                href={item.actionHref}
                className="flex flex-col items-start gap-2 rounded-lg border border-border/60 p-3 text-sm hover:border-primary/60 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
              >
                <div className="flex items-center gap-2">
                  <Tag kind={item.kind} />
                  <span>{item.text}</span>
                </div>
                <span className="hidden shrink-0 rounded-lg border border-border px-3 py-1.5 text-xs sm:inline-block">
                  {item.actionLabel}
                </span>
              </Link>
            </li>
          ))}
          {openTodos.map((t) => (
            <li key={t.id} className="rounded-lg border border-border/60 p-3 text-sm">
              <div className="flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:gap-3">
                <div className="flex items-center gap-2">
                  <Tag kind="リスト" />
                  <span>
                    {t.title} — {t.recipientName}宛（期限 {t.dueDate}）
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2 sm:ml-auto">
                  <button
                    type="button"
                    onClick={() => setExpandedId(expandedId === t.id ? null : t.id)}
                    className="text-xs text-muted underline"
                  >
                    コメント（{t.comments.length}）
                  </button>
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => startTransition(() => resolveTodoAction(t.id))}
                    className="rounded-lg border border-border px-3 py-1.5 text-xs hover:border-primary hover:text-primary"
                  >
                    解決済みにする
                  </button>
                </div>
              </div>
              {expandedId === t.id ? (
                <div className="mt-2 border-t border-border/50 pt-2">
                  {t.comments.map((c) => (
                    <div key={c.id} className="flex items-start justify-between gap-2">
                      <p className="text-xs text-muted">
                        {c.authorName}: {c.body}
                      </p>
                      {c.authorUserId === currentUserId ? (
                        <button
                          type="button"
                          disabled={pending}
                          onClick={() => startTransition(() => deleteTodoCommentAction(c.id))}
                          className="shrink-0 text-xs text-muted hover:text-red-600 disabled:opacity-60"
                        >
                          削除
                        </button>
                      ) : null}
                    </div>
                  ))}
                  <div className="mt-2 flex gap-2">
                    <input
                      type="text"
                      value={commentDraft}
                      onChange={(e) => setCommentDraft(e.target.value)}
                      placeholder="コメントを追加"
                      className="flex-1 rounded-lg border border-border px-2 py-1 text-xs"
                    />
                    <button
                      type="button"
                      disabled={pending || !commentDraft}
                      onClick={() =>
                        startTransition(async () => {
                          await addTodoCommentAction(t.id, commentDraft);
                          setCommentDraft("");
                        })
                      }
                      className="rounded-lg border border-primary px-3 py-1 text-xs text-primary"
                    >
                      送信
                    </button>
                  </div>
                </div>
              ) : null}
            </li>
          ))}
          {autoTodos.length === 0 && openTodos.length === 0 ? (
            <p className="text-center text-muted">未対応のリストはありません。</p>
          ) : null}
        </ul>
      ) : null}

      {tab === "active" && resolvedTodos.length > 0 ? (
        <button
          type="button"
          onClick={() => setShowResolved((v) => !v)}
          aria-expanded={showResolved}
          className="mt-4 text-xs font-semibold text-muted hover:text-primary"
          data-testid="toggle-resolved"
        >
          {showResolved ? "▲" : "▽"} 解決済みを{showResolved ? "隠す" : "表示"}（{resolvedTodos.length}件）
        </button>
      ) : null}
      {tab === "active" && showResolved && resolvedTodos.length > 0 ? (
        <ul className="mt-2 flex flex-col gap-2" data-testid="resolved-todos">
          {resolvedTodos.map((t) => (
            <li key={t.id} className="rounded-lg border border-border/60 p-3 text-sm">
              <div className="flex items-center justify-between">
                <div>
                  <p>{t.title}</p>
                  <p className="mt-0.5 text-xs text-muted">
                    {t.createdByName} → {t.recipientName}宛（解決日 {t.resolvedAt}）
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => startTransition(() => reopenTodoAction(t.id))}
                    className="text-xs text-muted underline disabled:opacity-60"
                  >
                    未対応に戻す
                  </button>
                  <button
                    type="button"
                    onClick={() => setExpandedId(expandedId === t.id ? null : t.id)}
                    className="text-xs text-muted underline"
                  >
                    コメント（{t.comments.length}）
                  </button>
                </div>
              </div>
              {expandedId === t.id ? (
                <div className="mt-2 border-t border-border/50 pt-2">
                  {t.comments.map((c) => (
                    <div key={c.id} className="flex items-start justify-between gap-2">
                      <p className="text-xs text-muted">
                        {c.authorName}: {c.body}
                      </p>
                      {c.authorUserId === currentUserId ? (
                        <button
                          type="button"
                          disabled={pending}
                          onClick={() => startTransition(() => deleteTodoCommentAction(c.id))}
                          className="shrink-0 text-xs text-muted hover:text-red-600 disabled:opacity-60"
                        >
                          削除
                        </button>
                      ) : null}
                    </div>
                  ))}
                  {t.comments.length === 0 ? <p className="text-xs text-muted">コメントはありません。</p> : null}
                </div>
              ) : null}
            </li>
          ))}
          {resolvedTodos.length === 0 ? <p className="text-center text-muted">対応済みのリストはありません。</p> : null}
        </ul>
      ) : null}

      {tab === "announcements" && announcementsPanel ? announcementsPanel : null}

      {tab === "managerNotes" && managerNotesPanel ? managerNotesPanel : null}

      {/* 販促品：「商品」と「注文履歴」を切り替える（注文は、発送できる本部の人だけ） */}
      {canManagePromo && (tab === "promoList" || tab === "promoOrders") ? (
        <div className="mb-3 inline-flex rounded-lg border border-border p-0.5 text-xs" role="tablist" data-testid="promo-switch">
          {(
            [
              ["promoList", "商品"],
              ["promoOrders", "注文履歴"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              onClick={() => setTab(key)}
              className={`rounded-md px-3 py-1 font-semibold ${tab === key ? "bg-primary text-primary-foreground" : "text-muted"}`}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}

      {tab === "promoList" ? (
        <div>
          <div className="mb-3 flex items-center justify-between gap-2">
            <p className="flex items-center gap-1 text-xs text-muted">
              登録済みの販促品一覧です（{promoItems.length}件）
              <InfoPopupButton title="並び順について">
                <p>矢印ボタンで並び順を変えられます。スタッフの商品一覧（おすすめ順）にこの順番で表示されます。</p>
              </InfoPopupButton>
            </p>
            <button
              type="button"
              onClick={onAddPromoItem}
              className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-sm font-semibold text-primary-foreground"
            >
              ＋販促品を登録
            </button>
          </div>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            {promoItems.map((p, idx) => (
              <div key={p.id} className="flex flex-col gap-2" data-testid="admin-promo-item">
                {/* 画像か名前を押すと詳細が開く */}
                <button type="button" onClick={() => onViewPromoItem(p)} className="flex flex-col gap-2 text-left" data-testid="admin-promo-open">
                  <span className="relative block w-full">
                    {p.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={p.imageUrl} alt="" className="aspect-square w-full rounded-xl object-cover" />
                    ) : (
                      <span className="flex aspect-square w-full items-center justify-center rounded-xl border-2 border-dashed border-border text-xs text-muted">
                        画像なし
                      </span>
                    )}
                    <span className="absolute right-2 top-2 rounded-full bg-white/90 px-2 py-0.5 text-xs font-semibold text-primary shadow">
                      残{p.stock}個
                    </span>
                  </span>
                  <span className="text-sm font-medium">{p.name}</span>
                </button>
                <div className="flex">
                  <PromoVisibilityBadge item={p} />
                </div>
                <PromoItemStats item={p} />
                <div className="flex gap-1">
                  <PromoMoveButton id={p.id} direction="up" disabled={idx === 0} />
                  <PromoMoveButton id={p.id} direction="down" disabled={idx === promoItems.length - 1} />
                  <button
                    type="button"
                    onClick={() => onEditPromoItem(p)}
                    className="flex-1 rounded-lg border border-border px-3 py-1.5 text-xs hover:border-primary hover:text-primary"
                  >
                    編集
                  </button>
                </div>
              </div>
            ))}
          </div>
          {promoItems.length === 0 ? <p className="text-center text-muted">販促品が登録されていません。</p> : null}
        </div>
      ) : null}

      {tab === "promoOrders" ? (
        <div>
          <div className="mb-3 flex items-center justify-end gap-2">
            <PdfLink
              href="/api/promo/pending-shipment-pdf"
              className="rounded-lg border border-border px-3 py-1.5 text-xs hover:border-primary hover:text-primary"
            >
              発送待ちをPDF出力
            </PdfLink>
            <select
              value={orderFilter}
              onChange={(e) => setOrderFilter(e.target.value as "all" | "pending")}
              className="rounded-lg border border-border px-2 py-1.5 text-xs"
            >
              <option value="all">すべて</option>
              <option value="pending">発送待ち</option>
            </select>
            <select
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value))}
              className="rounded-lg border border-border px-2 py-1.5 text-xs"
            >
              {[10, 20, 50].map((n) => (
                <option key={n} value={n}>
                  表示数{n}件
                </option>
              ))}
            </select>
          </div>

          <ul className="flex flex-col gap-2">
            {visibleOrders.map((o) => {
              const expanded = expandedOrderId === o.id;
              return (
                <li key={o.id} className="rounded-lg border border-border/60 p-3 text-sm">
                  <button
                    type="button"
                    onClick={() => setExpandedOrderId(expanded ? null : o.id)}
                    className="flex w-full items-center justify-between text-left"
                  >
                    <span className="flex items-center gap-2">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={o.itemImageUrl}
                        alt=""
                        className="h-10 w-10 shrink-0 rounded-lg object-cover"
                      />
                      <span>
                        <span className="font-medium">{o.itemName}</span>
                        <span className="ml-2 text-muted">
                          注文者：{o.staffName} 注文日：{o.createdAt} 発送日：{o.status === "SHIPPED" ? "済" : "未定"}
                        </span>
                        {o.external ? (
                          <span className="ml-2 rounded-full bg-sky-100 px-2 py-0.5 text-xs text-sky-800" data-testid="promo-order-external">
                            外部
                          </span>
                        ) : null}
                        {o.status !== "SHIPPED" ? (
                          <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800">発送待ち</span>
                        ) : null}
                      </span>
                    </span>
                    <span className="shrink-0 text-muted">{expanded ? "▲" : "▼"}</span>
                  </button>
                  {expanded ? (
                    <div className="mt-2 border-t border-border/50 pt-2 text-xs">
                      <p>お届け先氏名：{o.shippingRecipientName || "未登録"}</p>
                      <p>
                        郵便番号：{o.shippingPostalCode || "未登録"} 住所：{o.shippingAddress || "未登録"}
                      </p>
                      <p>電話番号：{o.shippingPhone || "未登録"}</p>
                      {o.status !== "SHIPPED" ? (
                        <button
                          type="button"
                          onClick={() => setShipConfirmId(o.id)}
                          className="mt-2 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground"
                        >
                          発送済みにする
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
            {visibleOrders.length === 0 ? <p className="text-center text-muted">注文履歴はありません。</p> : null}
          </ul>
        </div>
      ) : null}

      {shipConfirmOrder ? (
        <ConfirmDialog
          message={`${shipConfirmOrder.itemName}を${shipConfirmOrder.staffName}さんに発送済みにしますか？`}
          confirmLabel="発送済みにする"
          pending={pending}
          danger={false}
          onCancel={() => setShipConfirmId(null)}
          onConfirm={() =>
            startTransition(async () => {
              await markRedemptionShippedAction(shipConfirmOrder.id);
              setShipConfirmId(null);
            })
          }
        />
      ) : null}
    </section>
  );
}

