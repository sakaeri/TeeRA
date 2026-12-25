"use client";

import { NoteAttachmentList, NoteAttachmentPicker } from "@/components/NoteAttachments";
import type { NoteAttachmentInput, NoteAttachmentView } from "@/lib/noteAttachments";
import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ContractConsentWizard, type ContractConsentData } from "@/components/staff/ContractConsentWizard";
import { loadContractConsentAction } from "@/app/staff/contracts/actions";
import {
  updateMyIdDocumentAction,
  updateMyBankInfoAction,
  addStaffRelationshipNoteAction,
  updateMyAddressPhoneAction,
} from "@/app/staff/actions";
import { ImageDropzone } from "@/components/ImageDropzone";
import { TemplateModal, UploadOnlyContractDetail, type Template } from "@/components/company/ContractsView";

const EMPLOYMENT_TYPE_LABEL: Record<string, string> = {
  PART_TIME: "アルバイト",
  FIXED_TERM_EMPLOYEE: "契約社員",
  FULL_TIME: "正社員",
  CONTRACTOR: "業務委託",
  DISPATCH_STAFF: "派遣社員",
};

const WAGE_TYPE_LABEL: Record<string, string> = { HOURLY: "時給", DAILY: "日給", MONTHLY: "月給" };
const STATUS_LABEL: Record<string, string> = {
  PENDING_CONSENT: "承諾待ち",
  ACTIVE: "契約中",
  ENDED: "終了",
};
const STATUS_PILL: Record<string, string> = {
  PENDING_CONSENT: "bg-amber-50 text-amber-700",
  ACTIVE: "bg-emerald-50 text-emerald-700",
  ENDED: "bg-gray-100 text-gray-600",
};

type BankInfo = {
  bankName: string;
  branchName: string;
  accountType: string;
  accountNumber: string;
  accountHolderName: string;
};

// requireIdDocument/requireBankInfo：この契約書（テンプレート）で、同意の前に書類の提出を必須にしているか
type PendingContract = {
  id: string;
  title: string;
  templateDetail: Template;
  requireIdDocument: boolean;
  requireBankInfo: boolean;
};

type TaskRate = {
  id: string;
  taskName: string;
  companyRelationshipId: string | null;
  workplaceLabel: string;
  currentLabel: string;
  versions: { id: string; label: string; effectiveFrom: string }[];
};

type BaseWage = {
  employmentTypeLabel: string;
  jobDescription: string;
  currentLabel: string;
  versions: { id: string; label: string; effectiveFrom: string }[];
};

type Workplace = {
  companyRelationshipId: string;
  name: string;
  workLocation: string | null;
  emergencyContact: string | null;
  notes: { id: string; content: string; createdAt: string; attachments: NoteAttachmentView[] }[];
};

// 業務内容単価を勤務先ごとにグループ化する（同じ勤務先でも業務内容ごとに
// 単価が違うことがあるため、勤務先→業務内容の階層で見せる）。同名の勤務先
// （表示ラベルの偶然の一致）を誤って一つにまとめないよう、companyRelationshipId
// （無ければ「社内」のラベル自体）をキーにする。
function groupTaskRatesByWorkplace(taskRates: TaskRate[]): { key: string; label: string; companyRelationshipId: string | null; rates: TaskRate[] }[] {
  const groups = new Map<string, { key: string; label: string; companyRelationshipId: string | null; rates: TaskRate[] }>();
  for (const r of taskRates) {
    const key = r.companyRelationshipId ?? r.workplaceLabel;
    const group = groups.get(key);
    if (group) group.rates.push(r);
    else groups.set(key, { key, label: r.workplaceLabel, companyRelationshipId: r.companyRelationshipId, rates: [r] });
  }
  return Array.from(groups.values());
}

export function StaffContractsView({
  companyId,
  companyName,
  myName,
  myContracts,
  pendingContracts,
  idDocumentFrontUrl,
  idDocumentBackUrl,
  bankInfo,
  currentAddress,
  currentPhoneNumber,
  baseWage,
  paidLeave,
  taskRates,
  workplaces,
}: {
  companyId: string;
  companyName: string;
  myName: string;
  currentAddress: string | null;
  currentPhoneNumber: string | null;
  myContracts: {
    id: string;
    title: string;
    status: string;
    wageAmountSnapshot: number;
    wageType: string;
    contractStartDate: string;
    templateDetail: Template;
    uploadedDocumentUrl: string | null;
    isUploadOnly: boolean;
    consentedAt: string | null;
    partyName: string | null;
    partyAddress: string | null;
    partyPhoneNumber: string | null;
  }[];
  pendingContracts: PendingContract[];
  idDocumentFrontUrl: string | null;
  idDocumentBackUrl: string | null;
  bankInfo: BankInfo;
  baseWage: BaseWage | null;
  // 有給休暇（付与されたことがある人だけ）
  paidLeave?: { balance: number; nextGrantDate: string | null; canRequest: boolean; expiring: { days: number; lastDay: string } | null } | null;
  taskRates: TaskRate[];
  workplaces: Workplace[];
}) {
  const [pending, startTransition] = useTransition();

  const [frontUrl, setFrontUrl] = useState(idDocumentFrontUrl ?? "");
  const [backUrl, setBackUrl] = useState(idDocumentBackUrl ?? "");
  const [bankName, setBankName] = useState(bankInfo.bankName);
  const [branchName, setBranchName] = useState(bankInfo.branchName);
  const [accountType, setAccountType] = useState(bankInfo.accountType);
  const [accountNumber, setAccountNumber] = useState(bankInfo.accountNumber);
  const [accountHolderName, setAccountHolderName] = useState(bankInfo.accountHolderName);
  const [saved, setSaved] = useState(false);
  // 登録情報（本人確認書類・振込先・住所）は1行ずつの要約にして、押すとモーダルで確認・編集する
  const [infoModal, setInfoModal] = useState<"id" | "bank" | "address" | null>(null);
  const [savedBank, setSavedBank] = useState(bankInfo);
  const [savedAddress, setSavedAddress] = useState({ address: currentAddress ?? "", phoneNumber: currentPhoneNumber ?? "" });
  const [address, setAddress] = useState(currentAddress ?? "");
  const [phoneNumber, setPhoneNumber] = useState(currentPhoneNumber ?? "");
  const [showPastContracts, setShowPastContracts] = useState(false);
  const [expandedRateId, setExpandedRateId] = useState<string | null>(null);
  const [detailContract, setDetailContract] = useState<{
    id: string;
    templateDetail: Template;
    uploadedDocumentUrl?: string | null;
    isUploadOnly: boolean;
    consentedAt?: string | null;
    partyName?: string | null;
    partyAddress?: string | null;
    partyPhoneNumber?: string | null;
  } | null>(null);
  const [openWorkplaceId, setOpenWorkplaceId] = useState<string | null>(null);
  const [newNoteContent, setNewNoteContent] = useState("");
  const [newNoteAttachments, setNewNoteAttachments] = useState<NoteAttachmentInput[]>([]);
  const [noteUploading, setNoteUploading] = useState(false);

  // 確認待ちの契約書は、ポップアップと同じ流れ（内容 → 身分証 → 振込先 → 署名）をその場で開く
  // 開くたびに最新の内容（途中で保存した振込先など）を読み込む
  const [consentData, setConsentData] = useState<ContractConsentData | null>(null);
  const [consentLoading, setConsentLoading] = useState(false);
  const router = useRouter();

  async function openConsent() {
    setConsentLoading(true);
    try {
      const data = await loadContractConsentAction(companyId);
      if (data && data.contracts.length > 0) setConsentData(data);
      else router.refresh();
    } finally {
      setConsentLoading(false);
    }
  }

  const currentContracts = myContracts.filter((c) => c.status !== "ENDED");
  // 過去の契約は、署名（同意／署名済み書面のアップロード）まで済んだものだけ。
  // 間違えて送って署名しないまま終わった契約書は出さない（残っていると揉めるため）
  const pastContracts = myContracts.filter((c) => c.status === "ENDED" && (c.consentedAt || c.uploadedDocumentUrl));

  const rateGroups = groupTaskRatesByWorkplace(taskRates);
  const inHouseRates = rateGroups.filter((g) => !g.companyRelationshipId).flatMap((g) => g.rates);
  const workplaceRateGroups = rateGroups.filter((g): g is typeof g & { companyRelationshipId: string } => !!g.companyRelationshipId);

  function uploadIdDocument(side: "front" | "back", url: string) {
    if (side === "front") setFrontUrl(url);
    else setBackUrl(url);
    startTransition(() => updateMyIdDocumentAction(companyId, side, url));
  }

  // 保存せずに閉じたら、入力途中の内容は元に戻す
  function closeInfoModal() {
    setBankName(savedBank.bankName);
    setBranchName(savedBank.branchName);
    setAccountType(savedBank.accountType);
    setAccountNumber(savedBank.accountNumber);
    setAccountHolderName(savedBank.accountHolderName);
    setAddress(savedAddress.address);
    setPhoneNumber(savedAddress.phoneNumber);
    setInfoModal(null);
  }

  function submitBankInfo() {
    setSaved(false);
    startTransition(async () => {
      await updateMyBankInfoAction(companyId, { bankName, branchName, accountType, accountNumber, accountHolderName });
      setSavedBank({ bankName, branchName, accountType, accountNumber, accountHolderName });
      setSaved(true);
      setInfoModal(null);
      setTimeout(() => setSaved(false), 2000);
    });
  }

  function submitAddressPhone() {
    startTransition(async () => {
      await updateMyAddressPhoneAction(companyId, { address, phoneNumber });
      setSavedAddress({ address, phoneNumber });
      setSaved(true);
      setInfoModal(null);
      setTimeout(() => setSaved(false), 2000);
    });
  }

  function submitNewNote(workplaceCompanyRelationshipId: string) {
    const content = newNoteContent.trim();
    if (!content && newNoteAttachments.length === 0) return;
    startTransition(async () => {
      await addStaffRelationshipNoteAction(companyId, workplaceCompanyRelationshipId, content, newNoteAttachments);
      setNewNoteContent("");
      setNewNoteAttachments([]);
    });
  }

  return (
    <div className="flex flex-col gap-8">
      {pendingContracts.length > 0 ? (
        <section className="rounded-2xl border-2 border-primary bg-white p-6">
          <p className="mb-1 text-xs font-semibold text-primary">新しい契約書があります</p>
          <ul className="mb-3 flex flex-col gap-1 text-sm">
            {pendingContracts.map((c) => (
              <li key={c.id}>
                <span className="font-semibold">{c.title}</span>
                <span className="ml-2 text-muted">
                  {WAGE_TYPE_LABEL[c.templateDetail.wageType]}
                  {c.templateDetail.wageAmount}円
                </span>
              </li>
            ))}
          </ul>
          <p className="mb-3 text-xs text-muted">契約書の内容・身分証明書・振込先情報・署名を順番に確認して同意してください。</p>
          <button
            type="button"
            disabled={consentLoading}
            onClick={openConsent}
            className="rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-60"
          >
            {consentLoading ? "開いています…" : "契約書を確認する"}
          </button>
        </section>
      ) : null}

      {consentData ? (
        <ContractConsentWizard
          data={consentData}
          // 流れの中で保存した書類・振込先・住所を、この画面の表示（入力欄の初期値）にも
          // 反映するため、閉じたら読み込み直す
          onClose={() => window.location.reload()}
          onFinished={() => window.location.reload()}
        />
      ) : null}

      {detailContract?.isUploadOnly ? (
        <UploadOnlyContractDetail
          staffName={myName}
          contract={{
            employmentTypeLabel:
              EMPLOYMENT_TYPE_LABEL[detailContract.templateDetail.employmentType] ??
              detailContract.templateDetail.employmentType,
            jobDescription: detailContract.templateDetail.jobDescription,
            wageLabel: `${WAGE_TYPE_LABEL[detailContract.templateDetail.wageType]}${detailContract.templateDetail.wageAmount}円`,
            contractStartDate: detailContract.templateDetail.contractStartDate,
            uploadedDocumentUrl: detailContract.uploadedDocumentUrl ?? null,
          }}
          onClose={() => setDetailContract(null)}
        />
      ) : detailContract ? (
        <TemplateModal
          readOnly
          companyName={companyName}
          clients={[]}
          editingTemplate={detailContract.templateDetail}
          viewingStaff={{
            name: detailContract.partyName || myName,
            address: detailContract.partyAddress ?? undefined,
            phoneNumber: detailContract.partyPhoneNumber ?? undefined,
            consentedAt: detailContract.consentedAt,
          }}
          pdfUrl={`/api/contracts/${detailContract.id}/pdf`}
          onClose={() => setDetailContract(null)}
        />
      ) : null}

      <section className="rounded-2xl border border-border bg-white/60 p-6">
        <h2 className="mb-4 font-serif-jp text-lg font-bold text-primary">契約中の雇用契約書</h2>
        {currentContracts.length === 0 ? (
          <p className="text-sm text-muted">契約はまだありません。</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {currentContracts.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => setDetailContract(c)}
                  className="flex w-full items-center justify-between gap-3 rounded-lg border border-border/60 p-3 text-left text-sm hover:border-primary"
                >
                  <div>
                    <p className="font-medium">{c.title}</p>
                    <p className="text-xs text-muted">契約開始日: {c.contractStartDate}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS_PILL[c.status]}`}>
                      {STATUS_LABEL[c.status]}
                    </span>
                    <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4 text-muted">
                      <path d="M7.5 5L12.5 10L7.5 15" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
        {pastContracts.length > 0 ? (
          <div className="mt-3">
            <button
              type="button"
              onClick={() => setShowPastContracts((v) => !v)}
              className="text-xs text-muted hover:text-primary"
            >
              {showPastContracts ? "▲ 過去の契約を閉じる" : `▼ 過去の契約（${pastContracts.length}件）`}
            </button>
            {showPastContracts ? (
              <ul className="mt-2 flex flex-col gap-2">
                {pastContracts.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => setDetailContract(c)}
                      className="flex w-full items-center justify-between gap-3 rounded-lg border border-border/50 bg-background/40 p-3 text-left text-sm hover:border-primary"
                    >
                      <div>
                        <p className="font-medium">{c.title}</p>
                        <p className="text-xs text-muted">契約開始日: {c.contractStartDate}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS_PILL[c.status]}`}>
                          {STATUS_LABEL[c.status]}
                        </span>
                        <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4 text-muted">
                          <path d="M7.5 5L12.5 10L7.5 15" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </section>

      {baseWage || taskRates.length > 0 || workplaces.length > 0 ? (
        <section className="rounded-2xl border border-border bg-white/60 p-5">
          <h2 className="mb-1 font-serif-jp text-lg font-bold text-primary">業務単価</h2>
          <ul className="divide-y divide-dashed divide-border">
            {baseWage ? (
              <li className="py-2.5" data-testid="staff-base-wage">
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="text-foreground">基本給（{baseWage.employmentTypeLabel}）</span>
                  <span className="shrink-0 text-foreground">{baseWage.currentLabel}</span>
                </div>
                {baseWage.jobDescription ? <p className="mt-0.5 text-xs text-muted">{baseWage.jobDescription}</p> : null}
                <RateHistory
                  open={expandedRateId === "__base__"}
                  versions={baseWage.versions}
                  onToggle={() => setExpandedRateId(expandedRateId === "__base__" ? null : "__base__")}
                />
              </li>
            ) : null}
            {/* 社内の単価は見出しなしで基本給の下に並べる（勤務先の見出しは依頼主の分だけ） */}
            {inHouseRates.map((r) => (
              <RateRow key={r.id} rate={r} open={expandedRateId === r.id} onToggle={() => setExpandedRateId(expandedRateId === r.id ? null : r.id)} />
            ))}
          </ul>
          {workplaceRateGroups.map((group) => (
            <div key={group.key} className="mt-4">
              <WorkplaceHeading label={group.label} onOpen={() => setOpenWorkplaceId(group.companyRelationshipId)} />
              <ul className="divide-y divide-dashed divide-border">
                {group.rates.map((r) => (
                  <RateRow key={r.id} rate={r} open={expandedRateId === r.id} onToggle={() => setExpandedRateId(expandedRateId === r.id ? null : r.id)} />
                ))}
              </ul>
            </div>
          ))}
          {workplaces
            .filter((w) => !taskRates.some((r) => r.companyRelationshipId === w.companyRelationshipId))
            .map((w) => (
              <div key={w.companyRelationshipId} className="mt-4">
                <WorkplaceHeading label={w.name} onOpen={() => setOpenWorkplaceId(w.companyRelationshipId)} />
                <p className="py-2.5 text-xs text-muted">業務ごとの単価はまだありません</p>
              </div>
            ))}
        </section>
      ) : null}

      {openWorkplaceId
        ? (() => {
            const workplace = workplaces.find((w) => w.companyRelationshipId === openWorkplaceId);
            if (!workplace) return null;
            return (
              <div
                className="fixed inset-0 z-30 flex items-center justify-center bg-black/30 p-4"
                onClick={() => {
                  setOpenWorkplaceId(null);
                  setNewNoteContent("");
                  setNewNoteAttachments([]);
                }}
              >
                <div
                  className="max-h-popup w-full max-w-md overflow-y-auto rounded-2xl bg-white p-6 shadow-lg"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="mb-4 flex items-center justify-between">
                    <h3 className="font-serif-jp text-lg font-bold text-primary">{workplace.name}</h3>
                    <button
                      type="button"
                      onClick={() => {
                        setOpenWorkplaceId(null);
                        setNewNoteContent("");
                        setNewNoteAttachments([]);
                  setNewNoteAttachments([]);
                      }}
                      className="text-muted"
                    >
                      ✕
                    </button>
                  </div>
                  <div className="mb-4 flex flex-col gap-2 text-sm">
                    <div>
                      <p className="text-xs font-semibold text-muted">勤務地</p>
                      <p>{workplace.workLocation || "未設定"}</p>
                    </div>
                    <div>
                      <p className="text-xs font-semibold text-muted">緊急連絡先</p>
                      <p>{workplace.emergencyContact || "未設定"}</p>
                    </div>
                  </div>
                  <div className="border-t border-border/60 pt-4">
                    <p className="mb-2 text-xs font-semibold text-muted">共有メモ</p>
                    <ul className="mb-3 flex flex-col gap-2">
                      {workplace.notes.map((n) => (
                        <li key={n.id} className="rounded-lg border border-border/60 p-3 text-sm">
                          {n.content ? <p className="whitespace-pre-wrap wrap-anywhere">{n.content}</p> : null}
                          <NoteAttachmentList attachments={n.attachments} />
                          <p className="mt-1 text-xs text-muted">{n.createdAt}</p>
                        </li>
                      ))}
                      {workplace.notes.length === 0 ? <p className="text-sm text-muted">まだメモはありません。</p> : null}
                    </ul>
                    <div className="flex flex-col gap-2">
                      <textarea
                        value={newNoteContent}
                        onChange={(e) => setNewNoteContent(e.target.value)}
                        placeholder="他のスタッフにも共有されます"
                        rows={2}
                        className="w-full resize-none rounded-lg border border-border px-3 py-2 text-sm"
                      />
                      <NoteAttachmentPicker
                        value={newNoteAttachments}
                        onChange={setNewNoteAttachments}
                        onUploadingChange={setNoteUploading}
                      />
                      <button
                        type="button"
                        disabled={pending || noteUploading || (!newNoteContent.trim() && newNoteAttachments.length === 0)}
                        onClick={() => submitNewNote(workplace.companyRelationshipId)}
                        className="self-start rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
                      >
                        投稿する
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })()
        : null}

      {paidLeave ? (
        <section className="rounded-2xl border border-border bg-white/60 p-5" data-testid="staff-paid-leave">
          <div className="flex items-center gap-3">
            <h2 className="flex-1 font-serif-jp text-lg font-bold text-primary">有給休暇</h2>
            <p className="text-sm">
              残り <span className="text-lg font-bold tabular-nums text-primary">{paidLeave.balance}</span>日
            </p>
            {paidLeave.canRequest ? (
              <Link
                href={`/staff?request=paid-leave&company=${companyId}`}
                data-testid="use-paid-leave"
                className="rounded-lg bg-primary px-5 py-2 text-sm font-semibold text-primary-foreground"
              >
                使う
              </Link>
            ) : null}
          </div>
          {paidLeave.expiring ? (
            <p className="mt-1 text-xs text-amber-800" data-testid="staff-paid-leave-expiring">
              {paidLeave.expiring.days}日は{Number(paidLeave.expiring.lastDay.slice(0, 4))}年{Number(paidLeave.expiring.lastDay.slice(5, 7))}月{Number(paidLeave.expiring.lastDay.slice(8, 10))}日まで
            </p>
          ) : null}
          {paidLeave.nextGrantDate ? (
            <p className="mt-1 text-xs text-muted">
              次の付与予定日：{Number(paidLeave.nextGrantDate.slice(0, 4))}年{Number(paidLeave.nextGrantDate.slice(5, 7))}月{Number(paidLeave.nextGrantDate.slice(8, 10))}日
            </p>
          ) : null}
        </section>
      ) : null}

      <section className="rounded-2xl border border-border bg-white/60 p-5" data-testid="staff-info-card">
        <h2 className="mb-1 font-serif-jp text-lg font-bold text-primary">登録情報</h2>
        <ul className="divide-y divide-dashed divide-border">
          <InfoSummaryRow
            label="本人確認書類"
            value={!frontUrl && !backUrl ? "未提出" : !frontUrl ? "表面が未提出" : !backUrl ? "裏面が未提出" : "提出済み"}
            missing={!frontUrl || !backUrl}
            onOpen={() => setInfoModal("id")}
          />
          <InfoSummaryRow
            label="振込先"
            value={savedBank.bankName ? `${savedBank.bankName} ${savedBank.branchName}${savedBank.accountType ? `（${savedBank.accountType}）` : ""}` : "未設定"}
            missing={!savedBank.bankName}
            onOpen={() => setInfoModal("bank")}
          />
          <InfoSummaryRow
            label="住所・電話番号"
            value={savedAddress.address || savedAddress.phoneNumber || "未設定"}
            missing={!savedAddress.address && !savedAddress.phoneNumber}
            onOpen={() => setInfoModal("address")}
          />
        </ul>
        {saved ? <p className="mt-2 text-xs text-primary">保存しました</p> : null}
      </section>

      {infoModal ? (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/30 p-4" onClick={closeInfoModal}>
          <div
            className="max-h-popup w-full max-w-md overflow-y-auto rounded-2xl bg-white p-6 shadow-lg"
            onClick={(e) => e.stopPropagation()}
            data-testid="staff-info-modal"
          >
            <div className="mb-4 flex items-center justify-between">
              <h3 className="font-serif-jp text-base font-bold text-primary">
                {infoModal === "id" ? "本人確認書類" : infoModal === "bank" ? "振込先" : "住所・電話番号"}
              </h3>
              <button type="button" onClick={closeInfoModal} className="text-muted hover:text-foreground" aria-label="閉じる">
                ✕
              </button>
            </div>
            {infoModal === "id" ? (
              <div className="flex gap-4">
                <div className="w-1/2">
                  <ImageDropzone label="表面" required imageUrl={frontUrl} onChange={(url) => uploadIdDocument("front", url)} />
                </div>
                <div className="w-1/2">
                  <ImageDropzone label="裏面" required imageUrl={backUrl} onChange={(url) => uploadIdDocument("back", url)} />
                </div>
              </div>
            ) : infoModal === "bank" ? (
              <div className="flex flex-col gap-3">
            <label className="flex flex-col gap-1 text-xs">
              <span className="text-muted">銀行名</span>
              <input
                type="text"
                value={bankName}
                onChange={(e) => setBankName(e.target.value)}
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="text-muted">支店名</span>
              <input
                type="text"
                value={branchName}
                onChange={(e) => setBranchName(e.target.value)}
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="text-muted">口座種別</span>
              <select
                value={accountType}
                onChange={(e) => setAccountType(e.target.value)}
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
              >
                <option value="">未選択</option>
                <option value="普通">普通</option>
                <option value="当座">当座</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="text-muted">口座番号</span>
              <input
                type="text"
                value={accountNumber}
                onChange={(e) => setAccountNumber(e.target.value)}
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="text-muted">口座名義</span>
              <input
                type="text"
                value={accountHolderName}
                onChange={(e) => setAccountHolderName(e.target.value)}
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
              />
            </label>
            <button
                  type="button"
                  disabled={pending}
                  onClick={submitBankInfo}
                  className="mt-1 w-full rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-60"
                >
                  保存する
                </button>
              </div>
            ) : (
              <div className="flex flex-col gap-3">
            <label className="flex flex-col gap-1 text-xs">
              <span className="text-muted">住所</span>
              <input
                type="text"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="text-muted">電話番号</span>
              <input
                type="text"
                value={phoneNumber}
                onChange={(e) => setPhoneNumber(e.target.value)}
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
              />
            </label>
            <button
                  type="button"
                  disabled={pending}
                  onClick={submitAddressPhone}
                  className="mt-1 w-full rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-60"
                >
                  保存する
                </button>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

// 「業務単価」の勤務先の見出し（押すと勤務先の詳細を開く）
function WorkplaceHeading({ label, onOpen }: { label: string; onOpen?: () => void }) {
  const inner = (
    <>
      <span className="min-w-0 truncate">{label}</span>
      {onOpen ? (
        <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4 shrink-0 text-muted">
          <path d="M7.5 5L12.5 10L7.5 15" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ) : null}
    </>
  );
  const cls = "flex w-full items-center justify-between gap-2 border-b border-border pb-1.5 text-left text-sm font-semibold text-primary";
  return onOpen ? (
    <button type="button" onClick={onOpen} className={`${cls} hover:opacity-70`}>
      {inner}
    </button>
  ) : (
    <p className={cls}>{inner}</p>
  );
}

function RateRow({ rate, open, onToggle }: { rate: TaskRate; open: boolean; onToggle: () => void }) {
  return (
    <li className="py-2.5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="text-foreground">{rate.taskName}</span>
        <span className="shrink-0 text-foreground">{rate.currentLabel}</span>
      </div>
      <RateHistory open={open} versions={rate.versions} onToggle={onToggle} />
    </li>
  );
}

// 単価の変更履歴（開閉）
function RateHistory({
  open,
  versions,
  onToggle,
}: {
  open: boolean;
  versions: { id: string; label: string; effectiveFrom: string }[];
  onToggle: () => void;
}) {
  if (versions.length === 0) return null;
  return (
    <>
      <button type="button" onClick={onToggle} className="mt-1.5 text-xs text-muted hover:text-primary">
        {open ? "▲ 履歴を閉じる" : `▼ 履歴（${versions.length}件）`}
      </button>
      {open ? (
        <ul className="mt-1.5 flex flex-col text-xs text-muted">
          {versions.map((v) => (
            <li key={v.id} className="flex items-center justify-between border-t border-border/50 py-1">
              <span>{v.effectiveFrom} 〜</span>
              <span>{v.label}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

// 登録情報の1行（押すとモーダルが開く）。未提出・未設定は赤っぽく出して気づきやすくする
function InfoSummaryRow({ label, value, missing, onOpen }: { label: string; value: string; missing: boolean; onOpen: () => void }) {
  return (
    <li>
      <button type="button" onClick={onOpen} className="flex w-full items-center gap-3 py-3 text-left hover:opacity-70">
        <span className="w-24 shrink-0 text-xs text-muted">{label}</span>
        <span className={`min-w-0 flex-1 truncate text-sm ${missing ? "text-red-600" : "text-foreground"}`}>{value}</span>
        <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4 shrink-0 text-muted">
          <path d="M7.5 5L12.5 10L7.5 15" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    </li>
  );
}
