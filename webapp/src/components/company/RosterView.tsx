"use client";

import { InfoPopupButton } from "@/components/InfoPopupButton";
import { useEffect, useState, useTransition } from "react";
import { EMPTY_NAME, NameFields, isNameComplete } from "@/components/NameFields";
import {
  inviteStaffAction,
  createProxyStaffAction,
  addClientAction,
  addAgencyAction,
  inviteNewClientAction,
  inviteNewAgencyAction,
} from "@/app/company/actions";
import { StaffDetailPanel } from "@/components/company/StaffDetailPanel";
import { ClientDetailPanel } from "@/components/company/ClientDetailPanel";
import { useClickOutside } from "@/lib/useClickOutside";
import { CopyUrlField } from "@/components/CopyUrlField";
import { confirmContractGaps, contractGaps } from "@/lib/contractGaps";
import { ContractGapsNotice, TemplateModal, type Template, type UploadOnlyTemplate, type ClientOption } from "@/components/company/ContractsView";
import { todayJst } from "@/lib/date";

type StaffRow = {
  membershipId: string;
  userId: string;
  name: string;
  email: string;
  isProxy: boolean;
  viaAgencyRelationshipName: string | null;
  teams: { teamId: string; teamName: string; role: string }[];
  monthlyHours: number;
  contractLabel: string;
  contractStatus: "確認済み" | "確認待ち" | "未送付";
};

const CONTRACT_STATUS_STYLE: Record<string, string> = {
  確認済み: "bg-emerald-100 text-emerald-800",
  確認待ち: "bg-amber-100 text-amber-800",
  未送付: "bg-rose-100 text-rose-800",
};

const PROXY_PROMPT_TITLE: Record<"client" | "agency" | "staff", string> = {
  staff: "スタッフを名前だけで登録",
  client: "依頼主を名前だけで登録",
  agency: "派遣会社を名前だけで登録",
};

const ADD_BUTTON_LABEL: Record<Tab, string> = {
  staff: "＋スタッフを追加",
  clients: "＋依頼主を追加",
  agencies: "＋派遣会社を追加",
};

// 追加メニューの見出し（プロトタイプの「依頼主名簿 (i)」「派遣会社名簿 (i)」に対応）。
const ROSTER_LABEL: Partial<Record<Tab, string>> = {
  clients: "依頼主名簿",
  agencies: "派遣会社名簿",
};

// 見出し横の(i)アイコンをクリックすると出す説明文（プロトタイプのツールチップと同じ内容）。
const TAB_DESCRIPTION: Partial<Record<Tab, string>> = {
  clients: "スタッフの配属先の依頼主の名簿です。依頼主ごとに請求書を作成できます。",
  agencies: "自社にスタッフを派遣してくれている会社の名簿です。",
};

type RelationshipRow = {
  id: string;
  name: string;
  isProxy: boolean;
  staffCount: number;
  monthlyShiftCount: number;
  teams: { id: string; name: string }[];
};

type Team = { id: string; name: string };

type ContractTemplateOption = {
  id: string;
  title: string;
  employmentTypeLabel: string;
  wageLabel: string;
  workplaceName: string;
  contractStartDate: string;
};

type Tab = "staff" | "clients" | "agencies";

export function RosterView({
  staff,
  companyName,
  clients,
  agencies,
  teams,
  templates,
  contractTemplates,
  uploadOnlyTemplates,
  knownTaskNames,
  initialStaffId,
  initialStaffTab,
  initialTab,
  initialClientId,
  initialClientTab,
  initialAddMenu = false,
  initialInviteStaff = false,
  isCompanyScopeAdmin,
  myManagedTeams,
}: {
  staff: StaffRow[];
  companyName: string;
  clients: RelationshipRow[];
  agencies: RelationshipRow[];
  teams: Team[];
  templates: ContractTemplateOption[];
  contractTemplates: Template[];
  uploadOnlyTemplates: UploadOnlyTemplate[];
  knownTaskNames: string[];
  initialStaffId?: string;
  initialStaffTab?: "contracts";
  initialTab?: "clients" | "agencies";
  // 請求書の「単価を設定する」から来たとき、その依頼主の詳細（単価タブ）を開く
  initialClientId?: string;
  initialClientTab?: "rates";
  initialAddMenu?: boolean;
  initialInviteStaff?: boolean;
  isCompanyScopeAdmin: boolean;
  myManagedTeams: Team[];
}) {
  const [tab, setTab] = useState<Tab>(initialTab ?? "staff");
  const [selectedStaffId, setSelectedStaffId] = useState<string | null>(initialStaffId ?? null);
  const [selectedRelationshipId, setSelectedRelationshipId] = useState<string | null>(initialClientId ?? null);
  const [selectedRelationshipKind, setSelectedRelationshipKind] = useState<"client" | "agency" | null>(
    initialClientId ? "client" : null,
  );
  const [showInviteStaffModal, setShowInviteStaffModal] = useState(initialInviteStaff);
  const [showInviteRelationshipModal, setShowInviteRelationshipModal] = useState<"client" | "agency" | null>(null);
  const [pending, startTransition] = useTransition();
  const [showAddMenu, setShowAddMenu] = useState(initialAddMenu);
  // 「よく使う操作」から来た時の指定（?add=1・invite=staff）は一度開いたら消す（再読み込みで
  // 何度も開かないように）
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.has("add") || url.searchParams.has("invite")) {
      url.searchParams.delete("add");
      url.searchParams.delete("invite");
      window.history.replaceState(null, "", url);
    }
  }, []);

  const [teamFilter, setTeamFilter] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  // 実体のない（TeeRAを使っていない）派遣会社にタグ付けされているスタッフは
  // 自社スタッフの名簿には出さない（その派遣会社の詳細パネル側だけに出す）。
  const ownStaff = staff.filter((s) => !s.viaAgencyRelationshipName);
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const staffAfterTeamFilter = teamFilter ? ownStaff.filter((s) => s.teams.some((t) => t.teamId === teamFilter)) : ownStaff;
  const filteredStaff = normalizedQuery
    ? staffAfterTeamFilter.filter((s) => s.name.toLowerCase().includes(normalizedQuery))
    : staffAfterTeamFilter;
  const clientsAfterTeamFilter = teamFilter ? clients.filter((c) => c.teams.some((t) => t.id === teamFilter)) : clients;
  const filteredClients = normalizedQuery
    ? clientsAfterTeamFilter.filter((c) => c.name.toLowerCase().includes(normalizedQuery))
    : clientsAfterTeamFilter;
  const agenciesAfterTeamFilter = teamFilter ? agencies.filter((a) => a.teams.some((t) => t.id === teamFilter)) : agencies;
  const filteredAgencies = normalizedQuery
    ? agenciesAfterTeamFilter.filter((a) => a.name.toLowerCase().includes(normalizedQuery))
    : agenciesAfterTeamFilter;
  // 今月動いている人・相手を上に（同じなら元の順番のまま）
  const sortedStaff = [...filteredStaff].sort((a, b) => b.monthlyHours - a.monthlyHours);
  const sortedClients = [...filteredClients].sort((a, b) => b.monthlyShiftCount - a.monthlyShiftCount);
  const sortedAgencies = [...filteredAgencies].sort((a, b) => b.monthlyShiftCount - a.monthlyShiftCount);
  const totalCount = tab === "staff" ? ownStaff.length : tab === "clients" ? clients.length : agencies.length;
  const shownCount = tab === "staff" ? filteredStaff.length : tab === "clients" ? filteredClients.length : filteredAgencies.length;
  const [proxyApprovalTiming, setProxyApprovalTiming] = useState<"EACH" | "MONTHLY">("EACH");
  const [proxyNamePromptFor, setProxyNamePromptFor] = useState<
    "client" | "agency" | "staff" | null
  >(null);
  const [proxyNameInput, setProxyNameInput] = useState("");
  const [proxyPersonName, setProxyPersonName] = useState(EMPTY_NAME);
  const [proxyTeamId, setProxyTeamId] = useState("");
  const addMenuRef = useClickOutside<HTMLDivElement>(showAddMenu, () => setShowAddMenu(false));

  // 依頼主/派遣会社は会社全体の資産なのでチームスコープの概念が無く、
  // 本部管理者/編集者だけが追加できる。スタッフは自チーム内であれば
  // マネージャーも追加できる（canManage(membership, teamId)と対応）。
  const canAddStaff = isCompanyScopeAdmin || myManagedTeams.length > 0;
  const canAddClientsOrAgencies = isCompanyScopeAdmin;
  const canShowAddButton = tab === "staff" ? canAddStaff : canAddClientsOrAgencies;
  // マネージャーが複数チームを管理している場合だけ選ばせる — 1つだけなら
  // 自動的にそのチーム宛にする。本部管理者/編集者はチーム未指定のまま
  // （今まで通りの挙動）。
  const proxyStaffTeamId = isCompanyScopeAdmin
    ? undefined
    : myManagedTeams.length === 1
      ? myManagedTeams[0].id
      : proxyTeamId || undefined;
  const needsProxyTeamChoice = !isCompanyScopeAdmin && myManagedTeams.length > 1;

  function openRelationship(id: string, kind: "client" | "agency") {
    setSelectedRelationshipId(id);
    setSelectedRelationshipKind(kind);
  }

  function handleCreateProxy(kind: "client" | "agency" | "staff") {
    if (!(kind === "staff" ? isNameComplete(proxyPersonName) : proxyNameInput.trim())) return;
    if (kind === "staff" && needsProxyTeamChoice && !proxyTeamId) return;
    startTransition(async () => {
      if (kind === "staff") {
        await createProxyStaffAction(proxyPersonName, proxyStaffTeamId);
      } else if (kind === "client") {
        await addClientAction(proxyNameInput.trim(), proxyTeamId || undefined, proxyApprovalTiming);
        setProxyApprovalTiming("EACH");
        setTab("clients");
      } else {
        await addAgencyAction(proxyNameInput.trim(), proxyTeamId || undefined);
        setTab("agencies");
      }
      setProxyTeamId("");
      setProxyNamePromptFor(null);
      setProxyNameInput("");
      setProxyPersonName(EMPTY_NAME);
    });
  }

  return (
    <div>
      <div className="mb-4 flex items-center gap-1 overflow-x-auto border-b border-border">
        <TabButton active={tab === "staff"} onClick={() => setTab("staff")} className="hidden sm:inline-flex">
          スタッフ一覧
        </TabButton>
        <MobileTabSelect
          active={tab === "staff"}
          value={teamFilter}
          defaultLabel="スタッフ一覧"
          teams={teams}
          onActivate={() => setTab("staff")}
          onChange={(v) => {
            setTab("staff");
            setTeamFilter(v);
          }}
        />
        <TabButton active={tab === "clients"} onClick={() => setTab("clients")} className="hidden sm:inline-flex">
          依頼主一覧
        </TabButton>
        <MobileTabSelect
          active={tab === "clients"}
          value={teamFilter}
          defaultLabel="依頼主一覧"
          teams={teams}
          onActivate={() => setTab("clients")}
          onChange={(v) => {
            setTab("clients");
            setTeamFilter(v);
          }}
        />
        <TabButton active={tab === "agencies"} onClick={() => setTab("agencies")} className="hidden sm:inline-flex">
          派遣会社一覧
        </TabButton>
        <MobileTabSelect
          active={tab === "agencies"}
          value={teamFilter}
          defaultLabel="派遣会社一覧"
          teams={teams}
          onActivate={() => setTab("agencies")}
          onChange={(v) => {
            setTab("agencies");
            setTeamFilter(v);
          }}
        />
      </div>

      {/* スマホも1行。検索欄をタップしている間だけ、件数と追加ボタンを隠して検索欄を広げる */}
      <div className="mb-4 flex items-center gap-2">
        <p aria-live="polite" className={`shrink-0 whitespace-nowrap text-sm text-muted ${searchFocused ? "hidden sm:block" : ""}`}>
          {shownCount === totalCount ? (
            <>
              登録数 <span className="font-semibold text-foreground">{totalCount}件</span>
            </>
          ) : (
            <>
              {totalCount}件中 <span className="font-semibold text-foreground">{shownCount}件</span>
            </>
          )}
        </p>
        <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
          <div className={`relative min-w-0 transition-all ${searchFocused ? "flex-1 sm:w-72 sm:flex-none" : "w-32 sm:w-56"}`}>
            <svg
              className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
              viewBox="0 0 20 20"
              fill="currentColor"
              aria-hidden="true"
            >
              <path fillRule="evenodd" d="M9 3.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11zM2 9a7 7 0 1112.45 4.39l3.08 3.08a.75.75 0 11-1.06 1.06l-3.08-3.08A7 7 0 012 9z" clipRule="evenodd" />
            </svg>
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setSearchFocused(false)}
              placeholder={tab === "staff" ? "氏名で検索" : "名称で検索"}
              aria-label={tab === "staff" ? "氏名で検索" : "名称で検索"}
              className={`h-9 w-full rounded-lg border border-border bg-white pl-8 text-sm [&::-webkit-search-cancel-button]:hidden ${searchQuery ? "pr-7" : "pr-2"}`}
            />
            {searchQuery ? (
              <button
                type="button"
                // 押した瞬間に検索欄のフォーカスが外れて縮まないようにする
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setSearchQuery("")}
                aria-label="検索をクリア"
                className="absolute right-1.5 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full bg-muted/20 text-xs text-muted"
              >
                ×
              </button>
            ) : null}
          </div>
          <select
            value={teamFilter}
            onChange={(e) => setTeamFilter(e.target.value)}
            aria-label="チームで絞り込む"
            className="hidden h-9 rounded-lg border border-border bg-white px-3 text-sm sm:block"
          >
            <option value="">全社（すべて表示）</option>
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          {canShowAddButton ? (
          <div className={`relative shrink-0 ${searchFocused ? "hidden sm:block" : ""}`} ref={addMenuRef}>
          <button
            type="button"
            onClick={() => setShowAddMenu((v) => !v)}
            className="h-9 shrink-0 whitespace-nowrap rounded-lg bg-primary px-3 text-sm font-semibold text-primary-foreground sm:px-4"
          >
            {ADD_BUTTON_LABEL[tab]}
          </button>
          {showAddMenu ? (
            <div className="absolute right-0 z-10 mt-2 w-56 rounded-lg border border-border bg-white shadow-md">
              {ROSTER_LABEL[tab] ? (
                <div className="border-b border-border px-4 py-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-semibold text-muted">{ROSTER_LABEL[tab]}</span>
                    <InfoPopupButton title={ROSTER_LABEL[tab]}>{TAB_DESCRIPTION[tab]}</InfoPopupButton>
                  </div>
                </div>
              ) : null}
              <button
                type="button"
                disabled={pending}
                className="block w-full px-4 py-2 text-left text-sm hover:bg-background"
                onClick={() => {
                  setShowAddMenu(false);
                  if (tab === "staff") setShowInviteStaffModal(true);
                  else setShowInviteRelationshipModal(tab === "clients" ? "client" : "agency");
                }}
              >
                招待URLを送る
                <span className="block text-xs text-muted">{tab === "staff" ? "本人が自分で登録します" : "相手の会社もTeeRAを使えます"}</span>
              </button>
              <button
                type="button"
                className="block w-full px-4 py-2 text-left text-sm hover:bg-background"
                onClick={() => {
                  setShowAddMenu(false);
                  setProxyNamePromptFor(tab === "staff" ? "staff" : tab === "clients" ? "client" : "agency");
                }}
              >
                名前だけ登録する
                <span className="block text-xs text-muted">あとから招待もできます</span>
              </button>
            </div>
          ) : null}
        </div>
        ) : null}
        </div>
      </div>

      {proxyNamePromptFor ? (
        <div
          className="fixed inset-0 z-30 flex items-center justify-center bg-black/30 p-4"
          onClick={() => {
            setProxyNamePromptFor(null);
            setProxyNameInput("");
            setProxyTeamId("");
          }}
        >
          <div className="max-h-popup w-full overflow-y-auto max-w-sm rounded-2xl bg-white p-6 shadow-lg" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <h3 className="font-serif-jp text-lg font-bold text-primary">
                {PROXY_PROMPT_TITLE[proxyNamePromptFor]}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setProxyNamePromptFor(null);
                  setProxyNameInput("");
                  setProxyTeamId("");
                }}
                className="text-muted"
              >
                ✕
              </button>
            </div>
            {proxyNamePromptFor === "staff" ? (
              <div className="mb-4">
                <NameFields value={proxyPersonName} onChange={setProxyPersonName} autoFocus />
              </div>
            ) : (
              <input
                type="text"
                autoFocus
                value={proxyNameInput}
                onChange={(e) => setProxyNameInput(e.target.value)}
                placeholder="名称を入力"
                className="mb-4 w-full rounded-lg border border-border px-3 py-2 text-sm"
              />
            )}
            {proxyNamePromptFor === "staff" && needsProxyTeamChoice ? (
              <div className="mb-4">
                <label className="mb-1 block text-xs text-muted">どのチームに追加しますか？</label>
                <select
                  value={proxyTeamId}
                  onChange={(e) => setProxyTeamId(e.target.value)}
                  className="w-full rounded-lg border border-border px-3 py-2 text-sm"
                >
                  <option value="">選択してください</option>
                  {myManagedTeams.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
            {proxyNamePromptFor === "client" ? (
              <div className="mb-4">
                <label className="mb-1 block text-xs text-muted">業務報告の承認（依頼主に確認するタイミング）</label>
                <select
                  value={proxyApprovalTiming}
                  onChange={(e) => setProxyApprovalTiming(e.target.value as "EACH" | "MONTHLY")}
                  className="w-full rounded-lg border border-border px-3 py-2 text-sm"
                >
                  <option value="EACH">その都度承認する</option>
                  <option value="MONTHLY">締め日にまとめて承認する</option>
                </select>
              </div>
            ) : null}
            {(proxyNamePromptFor === "client" || proxyNamePromptFor === "agency") && teams.length > 0 ? (
              <div className="mb-4">
                <label className="mb-1 block text-xs text-muted">チームと紐付ける（任意）</label>
                <select
                  value={proxyTeamId}
                  onChange={(e) => setProxyTeamId(e.target.value)}
                  className="w-full rounded-lg border border-border px-3 py-2 text-sm"
                >
                  <option value="">紐付けない（あとから設定できます）</option>
                  {teams.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
            <button
              type="button"
              disabled={
                pending ||
                !(proxyNamePromptFor === "staff" ? isNameComplete(proxyPersonName) : proxyNameInput.trim()) ||
                (proxyNamePromptFor === "staff" && needsProxyTeamChoice && !proxyTeamId)
              }
              onClick={() => handleCreateProxy(proxyNamePromptFor)}
              className="w-full rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
            >
              作成
            </button>
          </div>
        </div>
      ) : null}

      {tab === "staff" ? (
        <div className="hidden overflow-hidden rounded-xl border border-border sm:block">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border bg-background/60 text-left text-xs text-muted">
                <th className="px-4 py-3 font-semibold">氏名</th>
                <th className="px-4 py-3 font-semibold">今月稼働</th>
                <th className="px-4 py-3 font-semibold">契約内容</th>
                <th className="px-4 py-3 font-semibold">チーム</th>
                <th className="px-4 py-3 font-semibold">契約書</th>
              </tr>
            </thead>
            <tbody className="bg-white">
              {sortedStaff.map((s) => (
                <tr
                  key={s.membershipId}
                  className="cursor-pointer border-b border-border/60 last:border-b-0 hover:bg-background/60"
                  onClick={() => setSelectedStaffId(s.userId)}
                >
                  <td className="px-4 py-3.5 font-medium">
                    {s.name}
                    {s.isProxy ? (
                      <span className="ml-2 rounded-full bg-accent/20 px-2 py-0.5 text-xs text-accent">
                        仮
                      </span>
                    ) : null}
                  </td>
                  <td className="px-4 py-3.5 text-muted">{s.monthlyHours}h</td>
                  <td className="px-4 py-3.5 text-muted">{s.contractLabel}</td>
                  <td className="px-4 py-3.5">
                    <div className="flex flex-wrap gap-1">
                      {s.teams.length === 0 ? (
                        <span className="text-muted">—</span>
                      ) : (
                        s.teams.map((t) => (
                          <span
                            key={t.teamId}
                            className="rounded-md bg-emerald-100 px-2 py-1 text-xs font-medium text-emerald-900"
                          >
                            {t.teamName}
                          </span>
                        ))
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3.5">
                    <span className={`rounded-md px-2 py-1 text-xs font-semibold ${CONTRACT_STATUS_STYLE[s.contractStatus]}`}>
                      {s.contractStatus}
                    </span>
                  </td>
                </tr>
              ))}
              {filteredStaff.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-muted">
                    スタッフが登録されていません。
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      ) : null}

      {tab === "staff" ? (
        <div className="flex flex-col gap-2 sm:hidden">
          {sortedStaff.map((s) => (
            <button
              key={s.membershipId}
              type="button"
              onClick={() => setSelectedStaffId(s.userId)}
              className="flex items-start justify-between gap-2 rounded-xl border border-border/60 bg-white p-3 text-left"
            >
              <div className="flex min-w-0 flex-col gap-1">
                <span className="font-medium">
                  {s.name}
                  {s.isProxy ? (
                    <span className="ml-2 rounded-full bg-accent/20 px-2 py-0.5 text-xs text-accent">仮</span>
                  ) : null}
                </span>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                  <span>今月稼働 {s.monthlyHours}h</span>
                  <span>{s.contractLabel}</span>
                </div>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <span className={`rounded-md px-2 py-1 text-xs font-semibold ${CONTRACT_STATUS_STYLE[s.contractStatus]}`}>
                  {s.contractStatus}
                </span>
                {s.teams.length > 0 ? (
                  <div className="flex flex-wrap justify-end gap-1">
                    {s.teams.map((t) => (
                      <span key={t.teamId} className="rounded-md bg-emerald-100 px-2 py-1 text-xs font-medium text-emerald-900">
                        {t.teamName}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            </button>
          ))}
          {filteredStaff.length === 0 ? <p className="py-8 text-center text-muted">スタッフが登録されていません。</p> : null}
        </div>
      ) : null}

      {tab === "clients" ? (
        <RelationshipTable rows={sortedClients} onRowClick={(id) => openRelationship(id, "client")} />
      ) : null}

      {tab === "agencies" ? (
        <RelationshipTable rows={sortedAgencies} onRowClick={(id) => openRelationship(id, "agency")} showTeamColumn={false} />
      ) : null}

      {selectedStaffId ? (
        <StaffDetailPanel
          userId={selectedStaffId}
          companyName={companyName}
          clients={clients.map((c) => ({ id: c.id, name: c.name }))}
          contractTemplates={contractTemplates}
          uploadOnlyTemplates={uploadOnlyTemplates}
          canCreateTemplate={isCompanyScopeAdmin}
          knownTaskNames={knownTaskNames}
          allTeams={teams}
          initialTab={selectedStaffId === initialStaffId ? initialStaffTab : undefined}
          onClose={() => setSelectedStaffId(null)}
        />
      ) : null}
      {selectedRelationshipId && selectedRelationshipKind ? (
        <ClientDetailPanel
          relationshipId={selectedRelationshipId}
          kind={selectedRelationshipKind}
          initialTab={selectedRelationshipId === initialClientId ? initialClientTab : undefined}
          knownTaskNames={knownTaskNames}
          allTeams={teams}
          onOpenStaff={(userId) => {
            setSelectedRelationshipId(null);
            setSelectedRelationshipKind(null);
            // 後ろの一覧もスタッフ一覧に切り替えて、そのスタッフの詳細を開く
            setTab("staff");
            setSelectedStaffId(userId);
          }}
          onClose={() => {
            setSelectedRelationshipId(null);
            setSelectedRelationshipKind(null);
          }}
        />
      ) : null}
      {showInviteStaffModal ? (
        <InviteStaffModal
          templates={templates}
          contractTemplates={contractTemplates}
          clients={clients.map((c) => ({ id: c.id, name: c.name }))}
          companyName={companyName}
          isCompanyScopeAdmin={isCompanyScopeAdmin}
          myManagedTeams={myManagedTeams}
          onClose={() => setShowInviteStaffModal(false)}
        />
      ) : null}
      {showInviteRelationshipModal ? (
        <InviteRelationshipModal kind={showInviteRelationshipModal} onClose={() => setShowInviteRelationshipModal(null)} />
      ) : null}
    </div>
  );
}

function InviteStaffModal({
  templates,
  contractTemplates,
  clients,
  companyName,
  isCompanyScopeAdmin,
  myManagedTeams,
  onClose,
}: {
  templates: ContractTemplateOption[];
  contractTemplates: Template[];
  clients: ClientOption[];
  companyName: string;
  isCompanyScopeAdmin: boolean;
  myManagedTeams: Team[];
  onClose: () => void;
}) {
  const [templateId, setTemplateId] = useState("");
  const [contractStartDate, setContractStartDate] = useState("");
  const [teamId, setTeamId] = useState("");
  const [pending, startTransition] = useTransition();
  const [url, setUrl] = useState<string | null>(null);
  const [templateModalMode, setTemplateModalMode] = useState<"new" | "duplicate" | null>(null);
  const selectedTemplate = templates.find((t) => t.id === templateId);
  const selectedFullTemplate = contractTemplates.find((t) => t.id === templateId);
  const contractGapList = selectedFullTemplate ? contractGaps(selectedFullTemplate) : [];
  const needsTeamChoice = !isCompanyScopeAdmin && myManagedTeams.length > 1;

  const effectiveTeamId = isCompanyScopeAdmin
    ? undefined
    : myManagedTeams.length === 1
      ? myManagedTeams[0].id
      : teamId || undefined;

  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/30 p-4" onClick={onClose}>
      <div className="max-h-popup w-full overflow-y-auto max-w-md rounded-2xl bg-white p-6 shadow-lg" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between">
          <h3 className="font-serif-jp text-lg font-bold text-primary">スタッフを招待する</h3>
          <button type="button" onClick={onClose} className="text-muted">
            ✕
          </button>
        </div>
        <p className="mb-4 text-sm text-muted">
          このURLを共有してください。1回のみ使用できます。URLを開いた方はログインまたは新規アカウント作成後、自動的に自社の直雇用スタッフとして追加されます。
        </p>

        {needsTeamChoice ? (
          <div className="mb-4">
            <label className="mb-1 block text-xs text-muted">どのチームに追加しますか？</label>
            <select
              value={teamId}
              onChange={(e) => setTeamId(e.target.value)}
              className="w-full rounded-lg border border-border px-3 py-2 text-sm"
            >
              <option value="">選択してください</option>
              {myManagedTeams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}

        {templates.length > 0 ? (
          <div className="mb-4">
            <label className="mb-1 block text-xs text-muted">どのテンプレートで契約書を発行しますか？</label>
            <select
              value={templateId}
              onChange={(e) => {
                setTemplateId(e.target.value);
                const t = templates.find((opt) => opt.id === e.target.value);
                setContractStartDate(t?.contractStartDate ?? "");
              }}
              className="w-full rounded-lg border border-border px-3 py-2 text-sm"
            >
              <option value="">選択しない</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
            {selectedTemplate ? (
              <div className="mt-3 rounded-lg border border-border bg-background p-3 text-xs text-muted">
                <p>雇用形態: {selectedTemplate.employmentTypeLabel}</p>
                <p>賃金: {selectedTemplate.wageLabel}</p>
                <p>就業場所: {selectedTemplate.workplaceName}</p>
                <label className="mt-2 flex flex-col gap-1">
                  このスタッフの雇用開始日
                  <input
                    type="date"
                    value={contractStartDate}
                    onChange={(e) => setContractStartDate(e.target.value)}
                    className="rounded-lg border border-border px-2 py-1.5 text-sm text-foreground"
                  />
                </label>
              </div>
            ) : null}
            {contractGapList.length > 0 ? (
              <div className="mt-3">
                <ContractGapsNotice gaps={contractGapList}>
                  契約書に「未設定」と載ります。{isCompanyScopeAdmin ? "設定＞契約関連のテンプレートの編集で入れられます。" : ""}
                </ContractGapsNotice>
              </div>
            ) : null}
            <div className="mt-2 flex flex-col items-start gap-1 text-xs sm:flex-row sm:items-center sm:gap-3">
              <button
                type="button"
                onClick={() => setTemplateModalMode("new")}
                className="font-semibold text-primary underline"
              >
                ＋ 新規テンプレートを作成する
              </button>
              {selectedFullTemplate ? (
                <button
                  type="button"
                  onClick={() => setTemplateModalMode("duplicate")}
                  className="font-semibold text-primary underline"
                >
                  このテンプレートを複製して新規作成
                </button>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="mb-4 rounded-lg border border-dashed border-border bg-background p-3 text-xs text-muted">
            契約書テンプレートがまだありません。
            <button
              type="button"
              onClick={() => setTemplateModalMode("new")}
              className="ml-1 font-semibold text-primary underline"
            >
              ＋ 新規テンプレートを作成する
            </button>
          </div>
        )}

        {templateModalMode ? (
          <TemplateModal
            clients={clients}
            companyName={companyName}
            editingTemplate={templateModalMode === "duplicate" ? selectedFullTemplate : undefined}
            duplicateAsNew={templateModalMode === "duplicate"}
            onSaved={(created) => {
              setTemplateId(created.id);
              setContractStartDate(todayJst());
            }}
            onClose={() => setTemplateModalMode(null)}
          />
        ) : null}

        {!url ? (
          <button
            type="button"
            disabled={pending || (needsTeamChoice && !teamId)}
            onClick={() => {
              if (!confirmContractGaps(contractGapList)) return;
              startTransition(async () => {
                const generated = await inviteStaffAction(
                  effectiveTeamId,
                  templateId || undefined,
                  templateId ? contractStartDate || undefined : undefined,
                );
                setUrl(generated);
              });
            }}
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

// 依頼主/派遣会社を「本アカウントを招待」で追加する場合のポップアップ。
// URLを発行しただけではまだ何も名簿には追加されない — 相手が招待を開いて
// 自社として受け取るボタンを押した時点で、初めて名簿にその会社が現れる。
function InviteRelationshipModal({
  kind,
  onClose,
}: {
  kind: "client" | "agency";
  onClose: () => void;
}) {
  const [pending, startTransition] = useTransition();
  const [url, setUrl] = useState<string | null>(null);

  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/30 p-4" onClick={onClose}>
      <div className="max-h-popup w-full overflow-y-auto max-w-md rounded-2xl bg-white p-6 shadow-lg" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between">
          <h3 className="font-serif-jp text-lg font-bold text-primary">
            {kind === "client" ? "依頼主を招待する" : "派遣会社を招待する"}
          </h3>
          <button type="button" onClick={onClose} className="text-muted">
            ✕
          </button>
        </div>
        <p className="mb-4 text-sm text-muted">
          このURLを共有してください。1回のみ使用できます。URLを開いた会社が「この会社として招待を受け取る」を押すと、
          {kind === "client" ? "依頼主として" : "派遣会社として"}この名簿に追加されます。
        </p>

        {!url ? (
          <button
            type="button"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                const generated = kind === "client" ? await inviteNewClientAction() : await inviteNewAgencyAction();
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

function TabButton({
  active,
  onClick,
  children,
  className = "",
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-sm font-semibold ${
        active ? "border-accent text-primary" : "border-transparent text-muted"
      } ${className}`}
    >
      {children}
    </button>
  );
}

function MobileTabSelect({
  active,
  value,
  defaultLabel,
  teams,
  onActivate,
  onChange,
}: {
  active: boolean;
  value: string;
  defaultLabel: string;
  teams: Team[];
  onActivate: () => void;
  onChange: (value: string) => void;
}) {
  // 非アクティブな間はただのボタンにしておく — ネイティブselectのまま
  // タップと同時にタブを切り替えると、OS側のピッカーが開こうとする動きと
  // 競合し、閉じきらなかったピッカーの残像が一瞬別の場所に表示されて
  // 「チーム選択が出た」ように見えるバグがあった（中身が空の一覧だと
  // 隠れる物が無いため特に目立つ）。アクティブになったタブだけ実際の
  // selectにすることで、タブ切替の瞬間にピッカーが開く余地を無くす。
  if (!active) {
    return (
      <button
        type="button"
        onClick={onActivate}
        className="shrink-0 whitespace-nowrap border-b-2 border-transparent py-2 pl-3 pr-6 text-sm font-semibold text-muted sm:hidden"
      >
        {defaultLabel}
      </button>
    );
  }
  return (
    <span className="relative shrink-0 sm:hidden">
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="appearance-none whitespace-nowrap border-b-2 border-accent bg-transparent py-2 pl-3 pr-6 text-sm font-semibold text-primary"
      >
        <option value="">{defaultLabel}</option>
        {teams.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </select>
      <svg
        className="pointer-events-none absolute right-1 top-1/2 h-3 w-3 -translate-y-1/2 text-muted"
        viewBox="0 0 20 20"
        fill="currentColor"
      >
        <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 10.94l3.71-3.71a.75.75 0 111.06 1.06l-4.24 4.25a.75.75 0 01-1.06 0L5.21 8.29a.75.75 0 01.02-1.08z" clipRule="evenodd" />
      </svg>
    </span>
  );
}

function RelationshipTable({
  rows,
  onRowClick,
  showTeamColumn = true,
}: {
  rows: RelationshipRow[];
  onRowClick: (id: string) => void;
  showTeamColumn?: boolean;
}) {
  return (
    <>
      <div className="hidden overflow-hidden rounded-xl border border-border sm:block">
        <div className="overflow-x-auto">
        <table className="w-full min-w-max text-sm">
          <thead>
            <tr className="border-b border-border bg-background/60 text-left text-xs text-muted">
              <th className="px-4 py-3 font-semibold">名称</th>
              {showTeamColumn ? <th className="px-4 py-3 font-semibold">チーム</th> : null}
              <th className="px-4 py-3 font-semibold">今月のシフト</th>
              <th className="px-4 py-3 font-semibold">スタッフ人数</th>
            </tr>
          </thead>
          <tbody className="bg-white">
            {rows.map((r) => (
              <tr
                key={r.id}
                className="cursor-pointer border-b border-border/60 last:border-b-0 hover:bg-background/60"
                onClick={() => onRowClick(r.id)}
              >
                <td className="px-4 py-3.5">
                  {r.name}
                  {r.isProxy ? (
                    <span className="ml-2 rounded-full bg-accent/20 px-2 py-0.5 text-xs text-accent">
                      仮
                    </span>
                  ) : null}
                </td>
                {showTeamColumn ? (
                  <td className="px-4 py-3.5">
                    <div className="flex flex-wrap gap-1">
                      {r.teams.length === 0 ? (
                        <span className="text-muted">—</span>
                      ) : (
                        r.teams.map((t) => (
                          <span key={t.id} className="rounded-md bg-emerald-100 px-2 py-1 text-xs font-medium text-emerald-900">
                            {t.name}
                          </span>
                        ))
                      )}
                    </div>
                  </td>
                ) : null}
                <td className="px-4 py-3.5 text-muted">{r.monthlyShiftCount}件</td>
                <td className="px-4 py-3.5 text-muted">{r.staffCount}名</td>
              </tr>
            ))}
            {rows.length === 0 ? (
              <tr>
                <td colSpan={4} className="py-8 text-center text-muted">
                  登録されていません。
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
        </div>
      </div>

      <div className="flex flex-col gap-2 sm:hidden">
        {rows.map((r) => (
          <button
            key={r.id}
            type="button"
            onClick={() => onRowClick(r.id)}
            className="flex items-start justify-between gap-2 rounded-xl border border-border/60 bg-white p-3 text-left"
          >
            <div className="flex min-w-0 flex-col gap-1">
              <span className="font-medium">
                {r.name}
                {r.isProxy ? (
                  <span className="ml-2 rounded-full bg-accent/20 px-2 py-0.5 text-xs text-accent">仮</span>
                ) : null}
              </span>
              <span className="text-xs text-muted">
                今月のシフト {r.monthlyShiftCount}件・スタッフ {r.staffCount}名
              </span>
            </div>
            {showTeamColumn && r.teams.length > 0 ? (
              <div className="flex shrink-0 flex-wrap justify-end gap-1">
                {r.teams.map((t) => (
                  <span key={t.id} className="rounded-md bg-emerald-100 px-2 py-1 text-xs font-medium text-emerald-900">
                    {t.name}
                  </span>
                ))}
              </div>
            ) : null}
          </button>
        ))}
        {rows.length === 0 ? <p className="py-8 text-center text-muted">登録されていません。</p> : null}
      </div>
    </>
  );
}
