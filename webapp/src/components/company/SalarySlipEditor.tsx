"use client";

import { MonthCancellations, type MonthCancellation } from "@/components/company/MonthCancellations";

import { WorkReportDetailModal } from "@/components/company/WorkReportDetailModal";
import { RateFixList } from "@/components/company/RateFixList";
import { ContractNotice } from "@/components/company/SalaryContractNotice";
import type { SalaryContractNotice } from "@/lib/domain/payroll";
import { PdfLink } from "@/components/PdfLink";
import { TeeShortageNotice } from "@/components/company/TeeShortageNotice";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { WorkReportThread, type WorkReportThreadMessage } from "@/components/WorkReportThread";
import { applyLineOrder } from "@/lib/invoiceLineGrouping";
import { isFixedAmountRow } from "@/lib/quantityUnit";
import { useEffect, useState, useTransition } from "react";
import { isWholeDays } from "@/lib/paidLeaveDays";
import {
  addCustomLineAction,
  updateLineAction,
  deleteLineAction,
  updateDeductionsAction,
  removeDeductionAction,
  restoreRemovedDeductionAction,
  updatePaidLeaveAction,
  setSalarySlipPaymentDayAction,
  setSalarySlipIssueDateAction,
  setSalarySlipNoteAction,
  setSalarySlipGroupShiftLinesAction,
  setSalarySlipShowWorkplaceAction,
  issueSalarySlipAction,
  reopenSalarySlipAction,
  renameUnresolvedTaskNamesAction,
  restoreExcludedSalaryShiftAction,
  includeMissedEarlierShiftsAction,
  dismissMissedEarlierShiftAction,
  restoreExcludedLineKeyAction,
  excludeAutoDeductionAction,
  setSalarySlipLineOrderAction,
  requestSalarySlipToStaffAction,
  cancelSalarySlipRequestAction,
  applySlipRecalcAction,
  reopenIssuedStaffInvoiceAction,
  cancelSalarySlipRevisionAction,
  setContractorTaxExclusiveAction,
} from "@/app/company/payroll/actions";

// rawMinutes：時給の行の、丸める前の実働（分）。丸めで時間が変わった時に出す
type Line = { id: string; kind: string; description: string; hours: number; rate: number; amount: number; rawMinutes?: number | null };

function hm(minutes: number) {
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}
// ratePercentは「雇用保険料」欄で率（例：0.6）を入力したときに、その月の
// 支給合計から逆算した金額と一緒に保存しておく表示用の値。次に開いたとき
// 入力した率を再表示できるようにするためのもので、他の月や他のスタッフに
// は引き継がない（都度その月の支給合計で計算し直す運用）。
// quantity/unitPriceは、追加した控除項目を数量×単価で管理したい場合の
// 表示用の値（例：弁当代 3回×300円）。どちらも無ければ金額を直接入力する
// 従来通りの扱いになる。
type Deduction = { id: string; label: string; amount: number; ratePercent?: number; quantity?: number; unitPrice?: number; auto?: boolean };
type Totals = { grossFromShifts: number; paidLeaveAmount: number; gross: number; totalDeductions: number; net: number };
type UnresolvedShift = {
  shiftId: string;
  workReportId: string;
  date: string;
  taskName: string;
  source: "workReport" | "shift";
  companyRelationshipId: string | null;
  rateId: string | null;
  rateStartsFrom: string | null;
  workplaceName?: string;
};

export function SalarySlipEditor({
  slip,
  staffName,
  staffUserId,
  willUseFreeQuota,
  pdfQuota,
  periodSlot = null,
}: {
  // 業務委託の人の「〜12/31までの勤務 ▾」（勤務内訳の見出しの下に出す）
  periodSlot?: React.ReactNode;
  // 単価をその場で入れる時のスタッフ
  staffUserId: string;
  slip: {
    id: string;
    status: string;
    lines: Line[];
    deductions: Deduction[];
    // ✕で消した控除（控除欄の下から戻せる）
    removedDeductions?: Deduction[];
    paymentDay: string | null;
    issueDate?: string | null;
    note: string | null;
    groupShiftLines: boolean;
    showWorkplace: boolean;
    paidLeaveDaysUsed: number;
    paidLeaveDailyRate: number;
    paidLeaveBalance: number;
    paidLeaveNextGrantDate: string | null;
    // スタッフが有給休暇で申請し、会社が確定した日（この明細の月の分）
    paidLeaveConfirmedDates: string[];
    // 業務委託の契約の人（支払明細）で、有給の記録も使用もない時は有給休暇の欄を出さない
    hidePaidLeave: boolean;
    totals: Totals;
    unresolved: UnresolvedShift[];
    // 発行した後に直している時：今の単価・業務報告で計算し直すと変わるもの
    recalc?: RecalcItem[];
    // スタッフの請求書で受け取った（ので載せていない）勤務の数
    invoicedShiftCount?: number;
    // 雇用契約まわりで勤務が入らない理由（同意待ち・契約がない・開始日より前）
    contractNotice?: SalaryContractNotice | null;
    // ×で外した勤務（「明細に戻す」で戻せる）
    excludedShifts?: { shiftId: string; date: string; taskName: string | null; workplace: string | null; cancelled?: boolean; earlier?: boolean }[];
    // 業務委託の契約の仮スタッフ（確認を依頼せず、会社が支払明細を発行する）
    proxyContractor?: boolean;
    // 前の月までに明細に入っていない承認済みの勤務（入れる／❌）
    unapprovedWork?: UnapprovedWork[];
    missedShifts?: { shiftId: string; date: string; description: string; amount: number; leftover: boolean }[];
    // ✕で外した手当・残業・月給・勤務から入る控除
    excludedLines?: { key: string; label: string; kind: "line" | "deduction" }[];
    // PDFに載る行と、その並び順（▲▼で変える）
    pdfGroups?: { orderKey: string; description: string; hours: number; unit: string | null; rate: number; amount: number; mixedRate?: boolean; memberIds: string[] }[];
    lineOrder?: string[];
    // この月のキャンセル（金額を入れて「明細に入れる」でキャンセル補償の行が入る）
    monthCancellations?: MonthCancellation[];
    issues: { id: string }[];
    // 業務委託の人：この支払明細の内容でスタッフに確認してもらい、請求書にする（雇用の人は null）
    staffRequest?: {
      state: "NONE" | "REQUESTED" | "INVOICED" | "FIX";
      // スタッフが発行した後に、会社が直している途中
      revising: boolean;
      fixReason: string | null;
      messages: WorkReportThreadMessage[];
      invoiceId: string | null;
      // 確認を依頼する時に1件分使うかの説明（「1Teeを使います」など。無料ならnull）
      costNote: string | null;
      taxExclusive: boolean;
      presets?: { name: string; unitPrice: number | null; isDeduction: boolean }[];
    } | null;
  };
  staffName: string;
  willUseFreeQuota: boolean;
  pdfQuota: { remaining: number; quota: number; unlimited?: boolean; monthLabel?: string } | null;
}) {
  const [pending, startTransition] = useTransition();
  const [showAddLineModal, setShowAddLineModal] = useState(false);
  const [showIssueConfirm, setShowIssueConfirm] = useState(false);
  const [teeShortage, setTeeShortage] = useState(false);
  const [paidElsewhere, setPaidElsewhere] = useState(false);

  const isEditable = slip.status === "DRAFT";
  const staffRequest = slip.staffRequest ?? null;
  const [taxExclusive, setTaxExclusive] = useState(staffRequest?.taxExclusive ?? false);
  const [confirmRequest, setConfirmRequest] = useState(false);
  const [requestMessage, setRequestMessage] = useState<{ ok: boolean; text: string } | null>(null);
  // 請求書にした時の金額（報酬に消費税10%を上乗せする人は、その分を足す）
  const invoiceTax = taxExclusive ? Math.floor(slip.totals.gross * 0.1) : 0;
  function requestToStaff() {
    setConfirmRequest(false);
    setRequestMessage(null);
    if (slip.unresolved.length > 0) {
      const names = [...new Set(slip.unresolved.map((u) => `${u.workplaceName ? `${u.workplaceName}の` : ""}${u.taskName}`))].join("・");
      if (!confirm(`${names}の単価が未確認です。基本給で計算したまま確認を依頼しますか？`)) return;
    }
    startTransition(async () => {
      const result = await requestSalarySlipToStaffAction(slip.id);
      setRequestMessage(result.ok ? { ok: true, text: "スタッフに確認を依頼しました ✓ スタッフが発行すると「発行履歴」に入ります。" } : { ok: false, text: result.message });
    });
  }
  function cancelRequest() {
    setRequestMessage(null);
    startTransition(async () => {
      const result = await cancelSalarySlipRequestAction(slip.id);
      if (!result.ok) setRequestMessage({ ok: false, text: result.message });
    });
  }
  // スタッフが発行した請求書を直す・直すのをやめて前に発行した内容に戻す
  function reviseInvoice() {
    setRequestMessage(null);
    startTransition(async () => {
      const result = await reopenIssuedStaffInvoiceAction(slip.id);
      if (!result.ok) setRequestMessage({ ok: false, text: result.message });
    });
  }
  function cancelRevision() {
    if (!confirm("修正をやめて、前に発行した内容に戻します。よろしいですか？")) return;
    setRequestMessage(null);
    startTransition(async () => {
      const result = await cancelSalarySlipRevisionAction(slip.id);
      if (!result.ok) setRequestMessage({ ok: false, text: "ほかの明細や請求書に入れた勤務があるため、元に戻せません。今の内容で確認を依頼してください。" });
    });
  }
  // 押したらすぐ切り替わって見えるように、画面側でも持っておく
  const [groupShiftLines, setGroupShiftLines] = useState(slip.groupShiftLines);
  const [showWorkplace, setShowWorkplace] = useState(slip.showWorkplace);

  // 同月内の再発行、および無料枠内の発行は確認を挟まずそのまま発行する。
  // Teeを実際に課金する時だけ確認ダイアログを出す（無料なのに確認を
  // 挟まれるのは煩わしいという指摘への対応）。
  function issue() {
    startTransition(async () => {
      const result = await issueSalarySlipAction(slip.id);
      setTeeShortage(!result.ok && result.reason === "insufficient_tee");
      setPaidElsewhere(!result.ok && result.reason === "paid_elsewhere");
      setShowIssueConfirm(false);
    });
  }
  function issueOrConfirm() {
    setTeeShortage(false);
    // 単価が決まっていない勤務先×業務内容があれば、基本給で発行していいか確かめる（発行は止めない）
    if (slip.unresolved.length > 0) {
      const names = [...new Set(slip.unresolved.map((u) => `${u.workplaceName ? `${u.workplaceName}の` : ""}${u.taskName}`))].join("・");
      if (!confirm(`${names}の単価が未確認です。基本給で計算したまま発行しますか？`)) return;
    }
    // 確定した有給の入れ忘れ・日額0円のままの発行（払い忘れになる）
    const confirmedLeave = slip.paidLeaveConfirmedDates.length;
    if (!slip.hidePaidLeave && confirmedLeave > slip.paidLeaveDaysUsed) {
      if (!confirm(`有給で確定した休みが${confirmedLeave}日ありますが、明細の使用日数は${slip.paidLeaveDaysUsed}日です。このまま発行しますか？`)) return;
    }
    if (slip.paidLeaveDaysUsed > 0 && slip.paidLeaveDailyRate <= 0) {
      if (!confirm(`有給${slip.paidLeaveDaysUsed}日の日額が0円です。このまま発行しますか？`)) return;
    }
    if (slip.issues.length > 0 || willUseFreeQuota) {
      issue();
    } else {
      setShowIssueConfirm(true);
    }
  }

  // 勤務内訳の1行（「1件ずつ」の表と、「まとめる」で▽を開いた中の両方で使う）
  const renderLine = (l: Line) => (
    <tr key={l.id} className="border-b border-border/60" data-kind={l.kind}>
      <td className="py-1">
        {l.description}
        {l.rawMinutes != null && Math.round(l.hours * 60) !== l.rawMinutes ? (
          <span className="block text-[11px] text-muted" data-testid="rounded-note">
            実働 {hm(l.rawMinutes)} → {hm(Math.round(l.hours * 60))}（丸めて計算）
          </span>
        ) : null}
        {/* 手当は勤務に付けたものから入るので、ここでは直さない（業務報告の詳細で付け外しする） */}
        {l.kind === "ALLOWANCE" ? <span className="ml-1 rounded bg-accent/15 px-1 text-[10px] text-accent">手当</span> : null}
        {/* 残業は単価の「残業あり」から自動で入る（直す時は単価の残業の設定か、勤務の時間を直す） */}
        {l.kind === "OVERTIME" ? <span className="ml-1 rounded bg-indigo-50 px-1 text-[10px] text-indigo-700">残業</span> : null}
        {/* キャンセル補償は、キャンセル料の確認の画面で決めた額（または依頼主のキャンセル規定）から入る */}
        {l.kind === "CANCEL_PAY" ? <span className="ml-1 rounded bg-orange-100 px-1 text-[10px] text-orange-700">キャンセル</span> : null}
      </td>
      <td className="py-1">
        {isEditable && l.kind !== "ALLOWANCE" && l.kind !== "CANCEL_PAY" && l.kind !== "OVERTIME" ? (
          <input
            type="number"
            defaultValue={l.hours}
            onBlur={(e) =>
              startTransition(() => updateLineAction(l.id, Number(e.target.value), l.rate))
            }
            className="w-16 rounded border border-border px-1 py-0.5"
          />
        ) : (
          l.hours
        )}
      </td>
      <td className="py-1">
        {isEditable && l.kind !== "ALLOWANCE" && l.kind !== "CANCEL_PAY" && l.kind !== "OVERTIME" ? (
          <input
            type="number"
            defaultValue={l.rate}
            onBlur={(e) =>
              startTransition(() => updateLineAction(l.id, l.hours, Number(e.target.value)))
            }
            className="w-20 rounded border border-border px-1 py-0.5"
          />
        ) : (
          `${l.rate}円`
        )}
      </td>
      <td className="py-1">{l.amount}円</td>
      <td className="py-1 text-right">
        {isEditable ? (
          <button
            type="button"
            onClick={() => startTransition(() => deleteLineAction(l.id))}
            aria-label={`${l.description}を消す`}
            className="text-xs text-red-600"
          >
            ✕
          </button>
        ) : null}
      </td>
    </tr>
  );

  return (
    <div className="flex flex-col gap-6">
      <p className="-mt-2 text-sm text-muted">
        対象スタッフ：<span className="font-semibold text-foreground">{staffName}</span>
      </p>
      {slip.proxyContractor && isEditable ? (
        <p className="-mt-4 text-xs text-muted" data-testid="proxy-contractor-note">
          仮スタッフなので、スタッフの確認なしで会社が支払明細を発行します。本登録すると「スタッフに確認を依頼」に変わります。
        </p>
      ) : null}
      {staffRequest?.state === "REQUESTED" ? (
        <div className="rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900" data-testid="slip-request-pending">
          <p>スタッフに確認を依頼しています。スタッフが「この内容で発行する」を押すと、請求書になって発行履歴に入ります。</p>
          <button
            type="button"
            disabled={pending}
            onClick={cancelRequest}
            className="mt-2 rounded-lg border border-amber-400 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 disabled:opacity-60"
            data-testid="slip-request-cancel"
          >
            依頼を取り消して直す
          </button>
        </div>
      ) : staffRequest?.state === "INVOICED" ? (
        <div className="rounded-2xl bg-emerald-50 px-4 py-3 text-sm text-emerald-900" data-testid="slip-request-invoiced">
          <p>スタッフが確認して、請求書を発行しました ✓</p>
          {staffRequest.invoiceId ? (
            <PdfLink href={`/api/staff-invoices/${staffRequest.invoiceId}/pdf`} className="mt-1 inline-block font-semibold text-primary underline">
              請求書のPDFを見る
            </PdfLink>
          ) : null}
          <button
            type="button"
            disabled={pending}
            onClick={reviseInvoice}
            className="mt-2 block rounded-lg border border-emerald-400 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-900 disabled:opacity-60"
            data-testid="slip-invoice-revise"
          >
            内容を修正する
          </button>
        </div>
      ) : staffRequest?.state === "FIX" ? (
        <div className="rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-900" data-testid="slip-request-fix">
          <p className="font-semibold">スタッフから「直してほしい」と返ってきました。</p>
          <p className="mt-1 whitespace-pre-wrap wrap-anywhere">{staffRequest.fixReason}</p>
          {staffRequest.messages.length > 0 ? (
            <div className="mt-2">
              <WorkReportThread messages={staffRequest.messages} viewer="COMPANY" />
            </div>
          ) : null}
        </div>
      ) : null}

      {staffRequest?.revising ? (
        <div className="flex items-center justify-between gap-3 rounded-2xl bg-accent/10 px-4 py-3 text-sm text-primary" data-testid="slip-invoice-revising">
          <p>発行した請求書を修正中</p>
          <button
            type="button"
            disabled={pending}
            onClick={cancelRevision}
            className="shrink-0 rounded-lg border border-border bg-white px-3 py-1.5 text-xs text-muted disabled:opacity-60"
          >
            修正をやめる
          </button>
        </div>
      ) : null}

      {slip.invoicedShiftCount ? (
        <p className="rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-900" data-testid="invoiced-shift-note">
          {slip.lines.some((l) => l.kind === "SHIFT")
            ? `${slip.invoicedShiftCount}件の勤務は、スタッフの請求書で受け取り済みのため載せていません。`
            : "この月の勤務は、すべてスタッフの請求書で受け取り済みです。"}
        </p>
      ) : null}
      {slip.contractNotice ? <ContractNotice notice={slip.contractNotice} staffName={staffName} staffUserId={staffUserId} /> : null}
      {isEditable && slip.unapprovedWork && slip.unapprovedWork.length > 0 ? <UnapprovedWorkNotice items={slip.unapprovedWork} /> : null}
      {slip.unresolved.length > 0 ? <UnresolvedWarning salarySlipId={slip.id} staffUserId={staffUserId} unresolved={slip.unresolved} /> : null}
      {isEditable && slip.recalc && slip.recalc.length > 0 ? <RecalcNotice salarySlipId={slip.id} items={slip.recalc} /> : null}
      {isEditable && slip.missedShifts && slip.missedShifts.some((m) => m.leftover) ? (
        <MissedEarlierShifts salarySlipId={slip.id} items={slip.missedShifts.filter((m) => m.leftover)} leftover />
      ) : null}
      {isEditable && slip.missedShifts && slip.missedShifts.some((m) => !m.leftover) ? (
        <MissedEarlierShifts salarySlipId={slip.id} items={slip.missedShifts.filter((m) => !m.leftover)} />
      ) : null}

      <section className="rounded-2xl border border-border bg-white/60 p-6">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-serif-jp text-lg font-bold text-primary">勤務内訳</h2>
          <span className="rounded-full bg-accent/20 px-2 py-0.5 text-xs text-accent">
            {slip.status === "DRAFT" ? "下書き" : slip.status === "REQUESTED" ? "スタッフの確認待ち" : slip.status === "INVOICED" ? "請求書を発行済み" : "発行済み"}
          </span>
        </div>
        {periodSlot}
        {/* PDFへの載せ方を先に選び、下の内訳はPDFと同じ行・同じ順で並べる（請求書と同じ） */}
        <p className="mb-1 text-xs text-muted">PDFへの載せ方</p>
        <div role="radiogroup" aria-label="勤務内訳の載せ方" className="mb-1 flex gap-2">
          {[
            { value: true, label: "まとめる" },
            { value: false, label: "1件ずつ" },
          ].map((o) => {
            const selected = groupShiftLines === o.value;
            return (
              <button
                key={o.label}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={!isEditable}
                onClick={() => {
                  setGroupShiftLines(o.value);
                  startTransition(() => setSalarySlipGroupShiftLinesAction(slip.id, o.value));
                }}
                className={`flex-1 rounded-lg border px-3 py-2 text-sm font-semibold disabled:opacity-60 ${
                  selected ? "border-primary bg-primary text-primary-foreground" : "border-border bg-white text-foreground"
                }`}
              >
                {o.label}
              </button>
            );
          })}
        </div>
        <p className="mb-3 text-xs text-muted">
          {groupShiftLines
            ? `${showWorkplace ? "勤務先・業務内容" : "業務内容"}・単価が同じ勤務を1行にまとめ、時間を合計して載せます（日給は日数を合計）。`
            : `勤務1件ずつを、日付・${showWorkplace ? "勤務先・業務内容" : "業務内容"}つきで、日付順に載せます。`}
          {groupShiftLines && isEditable ? "下の並びがそのままPDFの順番です。▲▼で順番を変えられ、翌月にも引き継ぎます。行を押すと1件ずつ直せます。" : ""}
        </p>
        {groupShiftLines && slip.pdfGroups ? (
          <SalaryLineGroups
            salarySlipId={slip.id}
            groups={slip.pdfGroups}
            lines={slip.lines}
            initialOrder={slip.lineOrder ?? []}
            editable={isEditable}
            renderLine={renderLine}
          />
        ) : (
          <div className="overflow-x-auto">
          <table className="w-full min-w-max text-sm">
            <thead>
              <tr className="border-b border-border text-left text-muted">
                <th className="py-1">内容</th>
                <th className="py-1">数量</th>
                <th className="py-1">単価</th>
                <th className="py-1">金額</th>
                <th className="py-1" />
              </tr>
            </thead>
            <tbody>
              {slip.lines.map(renderLine)}
            </tbody>
          </table>
          </div>
        )}

        {isEditable && slip.excludedLines && slip.excludedLines.length > 0 ? (
          <ExcludedLines salarySlipId={slip.id} items={slip.excludedLines} />
        ) : null}
        {isEditable && slip.excludedShifts && slip.excludedShifts.length > 0 ? (
          <ExcludedShifts salarySlipId={slip.id} items={slip.excludedShifts} />
        ) : null}

        {isEditable && (slip.monthCancellations?.length ?? 0) > 0 ? (
          <div className="mt-3">
            <MonthCancellations kind="payroll" salarySlipId={slip.id} items={slip.monthCancellations!} />
          </div>
        ) : null}

        {isEditable ? (
          <div className="mt-3">
            <button
              type="button"
              onClick={() => setShowAddLineModal(true)}
              className="rounded-lg border border-primary px-3 py-1.5 text-sm text-primary"
            >
              ＋追加
            </button>
          </div>
        ) : null}
      </section>

      {showAddLineModal ? (
        <AddLineModal
          title="勤務内訳に行を追加"
          presets={(staffRequest?.presets ?? []).filter((p) => !p.isDeduction)}
          onClose={() => setShowAddLineModal(false)}
          onSubmit={(desc, hours, rate) =>
            startTransition(async () => {
              await addCustomLineAction(slip.id, desc, hours, rate);
              setShowAddLineModal(false);
            })
          }
        />
      ) : null}

      {slip.hidePaidLeave ? null : <PaidLeaveSection slip={slip} isEditable={isEditable} pending={pending} startTransition={startTransition} />}
      <DeductionsSection
        key={slip.deductions.map((d) => d.id).join(",")}
        slip={slip}
        gross={slip.totals.gross}
        isEditable={isEditable}
        startTransition={startTransition}
      />
      <PaymentInfoSection slip={slip} isEditable={isEditable} startTransition={startTransition} />

      <section className="rounded-2xl border border-border bg-white/60 p-6">
        <h2 className="mb-3 font-serif-jp text-lg font-bold text-primary">PDFの載せ方</h2>
        <p className="mb-1 mt-3 text-xs text-muted">明細の書き方</p>
        <div role="radiogroup" aria-label="明細の書き方" className="mb-1 flex gap-2">
          {[
            { value: true, label: "勤務先と業務内容" },
            { value: false, label: "業務内容だけ" },
          ].map((o) => {
            const selected = showWorkplace === o.value;
            return (
              <button
                key={o.label}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={!isEditable}
                onClick={() => {
                  setShowWorkplace(o.value);
                  startTransition(() => setSalarySlipShowWorkplaceAction(slip.id, o.value));
                }}
                className={`flex-1 rounded-lg border px-3 py-2 text-sm font-semibold disabled:opacity-60 ${
                  selected ? "border-primary bg-primary text-primary-foreground" : "border-border bg-white text-foreground"
                }`}
              >
                {o.label}
              </button>
            );
          })}
        </div>
        <p className="text-xs text-muted">
          {showWorkplace ? "" : "勤務先が違っても、同じ業務内容・単価ならまとめます。"}
          翌月の明細も、ここで選んだ載せ方で始まります。
        </p>

        {isEditable || slip.status === "REQUESTED" ? (
          <PdfLink sample href={`/api/salary-slips/${slip.id}/pdf`} className="mt-3 inline-block text-sm font-semibold text-primary underline">
            見本のPDFを見る{staffRequest ? "（請求書の形）" : ""}
          </PdfLink>
        ) : null}
      </section>

      <section className="rounded-2xl border-2 border-primary bg-white/60 p-6">
        <div className="flex flex-col gap-1 text-sm sm:flex-row sm:items-center sm:justify-between">
          <span>
            支給合計 {slip.totals.gross.toLocaleString()}円 ／ 控除合計 {slip.totals.totalDeductions.toLocaleString()}円
          </span>
          <span className="text-lg font-bold text-primary">差引支給額 {slip.totals.net.toLocaleString()}円</span>
        </div>
        {staffRequest ? (
          <div className="mt-3 flex flex-col gap-1.5 border-t border-border pt-3 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={taxExclusive}
                disabled={!isEditable || pending}
                onChange={(e) => {
                  setTaxExclusive(e.target.checked);
                  startTransition(() => setContractorTaxExclusiveAction(slip.id, e.target.checked));
                }}
                data-testid="slip-tax-exclusive"
              />
              請求書で報酬に消費税（10%）を上乗せする
            </label>
            {taxExclusive ? (
              <p className="text-xs text-muted" data-testid="slip-invoice-total">
                請求書の金額：{(slip.totals.net + invoiceTax).toLocaleString()}円（消費税{invoiceTax.toLocaleString()}円を含む）
              </p>
            ) : null}
          </div>
        ) : null}

        {staffRequest && (isEditable || slip.status === "REQUESTED" || slip.status === "INVOICED") ? (
          isEditable ? (
            <div className="mt-4 flex flex-col gap-2">
              {pdfQuota ? (
                <p className="text-xs text-muted">
                  {pdfQuota.unlimited
                    ? "PDF発行は無制限です（エンタープライズプラン）"
                    : `${pdfQuota.monthLabel ?? "今月"}の無料発行枠（会社全体・給与明細と請求書の合算）：残り${pdfQuota.remaining}/${pdfQuota.quota}件`}
                </p>
              ) : null}
              <p className="text-xs text-muted">業務委託の人は、この内容をスタッフに確認してもらい、スタッフが「この内容で発行する」を押すと請求書になります。</p>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => setConfirmRequest(true)}
                  className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
                  data-testid="slip-request"
                >
                  スタッフに確認を依頼
                </button>
              </div>
            </div>
          ) : null
        ) : isEditable ? (
          <div className="mt-4 flex flex-col gap-2">
            {pdfQuota ? (
              <p className="text-xs text-muted">
                {pdfQuota.unlimited
                  ? "PDF発行は無制限です（エンタープライズプラン）"
                  : `${pdfQuota.monthLabel ?? "今月"}の無料発行枠（会社全体・給与明細と請求書の合算）：残り${pdfQuota.remaining}/${pdfQuota.quota}件`}
              </p>
            ) : null}
            <div className="flex gap-2">
              <button
                type="button"
                disabled={pending}
                onClick={issueOrConfirm}
                className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
              >
                PDFで明細を発行する
              </button>
            </div>
          </div>
        ) : slip.status !== "ISSUED" ? null : (
          // 発行済みのPDFは下の発行履歴から直接開けるため、何も編集して
          // いない状態での「再発行する」ボタンは、同じ内容の重複PDFが
          // 増えるだけで実質的な意味が無く、紛らわしいので置かない。
          // 発行し直したい場合は「内容を修正する」→編集→発行、の流れになる。
          <div className="mt-4 flex gap-2">
            <button
              type="button"
              disabled={pending}
              onClick={() => startTransition(() => reopenSalarySlipAction(slip.id))}
              className="rounded-lg border border-primary px-4 py-2 text-sm text-primary disabled:opacity-60"
            >
              内容を修正する
            </button>
          </div>
        )}

        {requestMessage ? (
          <p className={`mt-3 rounded-xl px-4 py-2 text-sm ${requestMessage.ok ? "bg-emerald-50 text-emerald-900" : "bg-red-50 text-red-800"}`}>{requestMessage.text}</p>
        ) : null}
        {confirmRequest ? (
          <ConfirmDialog
            message={`この内容でスタッフに確認を依頼しますか？${staffRequest?.costNote ? `（${staffRequest.costNote}）` : ""}スタッフが「この内容で発行する」を押すと、請求書になります。`}
            confirmLabel="確認を依頼する"
            pending={pending}
            onConfirm={requestToStaff}
            onCancel={() => setConfirmRequest(false)}
          />
        ) : null}
        {teeShortage ? (
          <TeeShortageNotice>発行には1Teeが必要です。給料明細は下書きのまま残っているので、チャージしてからもう一度発行してください。</TeeShortageNotice>
        ) : null}
        {paidElsewhere ? (
          <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="paid-elsewhere">
            ほかの明細や請求書に入っている勤務があったので、外しました。確かめて、もう一度発行してください。
          </p>
        ) : null}
        {showIssueConfirm ? (
          <div className="mt-4 rounded-lg border border-accent bg-accent/10 p-4 text-sm">
            {/* willUseFreeQuotaの時はissueOrConfirmが確認を挟まず即発行する
                ため、ここに来るのは必ずTee課金が発生するケースだけ。 */}
            <p className="mb-3">1Teeを課金して発行します。よろしいですか？</p>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={pending}
                onClick={issue}
                className="rounded-lg bg-primary px-4 py-1.5 text-sm font-semibold text-primary-foreground"
              >
                発行する
              </button>
              <button
                type="button"
                onClick={() => setShowIssueConfirm(false)}
                className="rounded-lg border border-border px-4 py-1.5 text-sm"
              >
                キャンセル
              </button>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}

type ItemPreset = { name: string; unitPrice: number | null };

// 会社が決めた項目（設定＞手当の「業務委託の請求書で選ぶ」）を押すと、名前と単価が入る
function PresetChips({ presets, onPick }: { presets: ItemPreset[]; onPick: (p: ItemPreset) => void }) {
  if (presets.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5" data-testid="item-presets">
      {presets.map((p) => (
        <button
          key={p.name}
          type="button"
          onClick={() => onPick(p)}
          className="rounded-full border border-sky-300 bg-sky-50 px-2.5 py-1 text-xs text-sky-800"
        >
          {p.name}
          {p.unitPrice !== null ? ` ${p.unitPrice.toLocaleString()}円` : ""}
        </button>
      ))}
    </div>
  );
}

function AddLineModal({
  title,
  presets = [],
  onClose,
  onSubmit,
}: {
  title: string;
  presets?: ItemPreset[];
  onClose: () => void;
  onSubmit: (desc: string, hours: number, rate: number) => void;
}) {
  const [desc, setDesc] = useState("");
  const [hours, setHours] = useState("");
  const [rate, setRate] = useState("");
  // 数量は空欄でもよい（年末調整還付金など金額が決まっている行）。空欄は数量1として扱い、PDFには金額だけ載る
  const canSubmit = desc && rate;

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4" onClick={onClose}>
      <div className="max-h-popup w-full overflow-y-auto max-w-sm rounded-2xl bg-white p-6 shadow-lg" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <h3 className="font-serif-jp text-lg font-bold text-primary">{title}</h3>
          <button type="button" onClick={onClose} className="text-muted">
            ✕
          </button>
        </div>
        <div className="flex flex-col gap-3">
          <PresetChips
            presets={presets}
            onPick={(p) => {
              setDesc(p.name);
              if (!hours) setHours("1");
              setRate(p.unitPrice !== null ? String(p.unitPrice) : "");
            }}
          />
          <label className="flex flex-col gap-1 text-xs">
            内容
            <input
              type="text"
              value={desc}
              onChange={(e) => setDesc(e.target.value)}
              className="rounded-lg border border-border px-2 py-1.5 text-sm"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs">
            数量
            <input
              type="number"
              value={hours}
              placeholder="空欄なら金額のみ"
              onChange={(e) => setHours(e.target.value)}
              data-testid="add-line-quantity"
              className="rounded-lg border border-border px-2 py-1.5 text-sm"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs">
            単価
            <input
              type="number"
              value={rate}
              onChange={(e) => setRate(e.target.value)}
              className="rounded-lg border border-border px-2 py-1.5 text-sm"
            />
          </label>
        </div>
        <div className="mt-5 flex gap-2">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 rounded-lg border border-border px-4 py-2 text-sm font-semibold"
          >
            キャンセル
          </button>
          <button
            type="button"
            disabled={!canSubmit}
            onClick={() => onSubmit(desc, hours ? Number(hours) : 1, Number(rate))}
            className="flex-1 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
          >
            追加する
          </button>
        </div>
      </div>
    </div>
  );
}

type RecalcItem = { key: string; date: string | null; label: string; before: number | null; after: number | null; detail: string | null; manual: boolean };

// 発行した後に単価や業務報告が変わった勤務。「直す」を押したものだけ、今の計算に変わる
function RecalcNotice({ salarySlipId, items }: { salarySlipId: string; items: RecalcItem[] }) {
  const [pending, startTransition] = useTransition();
  const apply = (keys: string[]) => startTransition(() => applySlipRecalcAction(salarySlipId, keys));
  // 手で直した行は、まとめて直す時は触らない
  const auto = items.filter((i) => !i.manual);
  const yen = (n: number | null) => (n === null ? "なし" : `${n < 0 ? "−" : ""}${Math.abs(n).toLocaleString()}円`);
  return (
    <section className="rounded-2xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-950" data-testid="slip-recalc">
      <div className="mb-1 flex items-center justify-between gap-2">
        <p className="font-semibold">発行した後に変わった計算</p>
        {auto.length > 1 ? (
          <button
            type="button"
            disabled={pending}
            onClick={() => apply(auto.map((i) => i.key))}
            className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-60"
          >
            まとめて直す
          </button>
        ) : null}
      </div>
      <ul className="divide-y divide-sky-200/70">
        {items.map((i) => (
          <li key={i.key} className="flex items-center justify-between gap-3 py-2" data-testid="slip-recalc-row">
            <span className="min-w-0 flex-1">
              <span className="block truncate">
                {i.date ? <span className="mr-2 text-muted">{`${Number(i.date.slice(5, 7))}/${Number(i.date.slice(8, 10))}`}</span> : null}
                {i.label}
                {i.manual ? <span className="ml-1 rounded bg-white px-1 text-[10px] text-muted">手で直した行</span> : null}
              </span>
              <span className="block tabular-nums">
                {yen(i.before)} → <span className="font-semibold">{yen(i.after)}</span>
              </span>
              {i.detail ? <span className="block text-xs text-muted">{i.detail}</span> : null}
            </span>
            <button
              type="button"
              disabled={pending}
              onClick={() => apply([i.key])}
              className="shrink-0 rounded-lg border border-primary bg-white px-3 py-1.5 text-xs font-semibold text-primary disabled:opacity-60"
            >
              直す
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function UnresolvedWarning({
  salarySlipId,
  staffUserId,
  unresolved,
}: {
  salarySlipId: string;
  staffUserId: string;
  unresolved: UnresolvedShift[];
}) {
  // 表記ゆれ（業務内容名の違い）を直す欄は、必要な時だけ開く
  const [showRename, setShowRename] = useState(false);
  const [pending, startTransition] = useTransition();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showRenameForm, setShowRenameForm] = useState(false);
  const [newTaskName, setNewTaskName] = useState("");

  function toggle(shiftId: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(shiftId)) next.delete(shiftId);
      else next.add(shiftId);
      return next;
    });
  }

  function submitRename() {
    if (!newTaskName.trim() || selectedIds.size === 0) return;
    const items = unresolved
      .filter((u) => selectedIds.has(u.shiftId))
      .map((u) => ({ shiftId: u.shiftId, workReportId: u.workReportId, source: u.source }));
    startTransition(async () => {
      await renameUnresolvedTaskNamesAction(salarySlipId, items, newTaskName);
      setSelectedIds(new Set());
      setShowRenameForm(false);
      setNewTaskName("");
    });
  }

  return (
    <section className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
      <p className="mb-2 font-semibold">勤務先×業務内容の単価が決まっていない勤務があります（今は基本給で仮に計算しています）</p>
      <RateFixList kind="staff" items={unresolved} staffUserId={staffUserId} />
      <button type="button" onClick={() => setShowRename((v) => !v)} className="mt-3 text-xs text-amber-900 underline">
        {showRename ? "業務内容名を直す欄を閉じる" : "業務内容名の表記ゆれを直す"}
      </button>
      {showRename ? (
        <div className="mt-2">
      <ul className="flex flex-col gap-1">
        {unresolved.map((u) => (
          <li key={u.shiftId} className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={selectedIds.has(u.shiftId)}
              onChange={() => toggle(u.shiftId)}
              disabled={pending}
            />
            <span>
              {u.date} ／ {u.taskName}
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs">
        スタッフ詳細の「業務内容単価」で該当の業務内容に単価を設定するか、表記ゆれ（例：「キャディ」と「キャディ業務」）が原因の場合は下でまとめて業務内容名を直せます。次回の編集画面表示時に自動で反映されます。
      </p>

      {!showRenameForm ? (
        <button
          type="button"
          disabled={selectedIds.size === 0}
          onClick={() => setShowRenameForm(true)}
          className="mt-3 rounded-lg border border-amber-400 px-3 py-1.5 text-xs text-amber-900 disabled:opacity-60"
        >
          選択した{selectedIds.size}件の業務内容名をまとめて変更
        </button>
      ) : (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-0.5 text-xs">
            正しい業務内容名
            <input
              type="text"
              value={newTaskName}
              onChange={(e) => setNewTaskName(e.target.value)}
              placeholder="例：キャディ業務"
              className="rounded-lg border border-amber-400 bg-white px-2 py-1.5 text-sm text-foreground"
            />
          </label>
          <button
            type="button"
            disabled={pending || !newTaskName.trim()}
            onClick={submitRename}
            className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-60"
          >
            {selectedIds.size}件を変更する
          </button>
          <button
            type="button"
            onClick={() => {
              setShowRenameForm(false);
              setNewTaskName("");
            }}
            className="rounded-lg border border-border px-3 py-1.5 text-xs"
          >
            キャンセル
          </button>
        </div>
      )}
        </div>
      ) : null}
    </section>
  );
}

function PaidLeaveSection({
  slip,
  isEditable,
  pending,
  startTransition,
}: {
  slip: {
    id: string;
    paidLeaveDaysUsed: number;
    paidLeaveDailyRate: number;
    paidLeaveBalance: number;
    paidLeaveNextGrantDate: string | null;
    paidLeaveConfirmedDates: string[];
  };
  isEditable: boolean;
  pending: boolean;
  startTransition: (fn: () => void | Promise<void>) => void;
}) {
  const [daysUsed, setDaysUsed] = useState(slip.paidLeaveDaysUsed);
  const [dailyRate, setDailyRate] = useState(slip.paidLeaveDailyRate);
  const valid = isWholeDays(daysUsed) && Number.isInteger(dailyRate) && dailyRate >= 0;
  // この明細で使える日数（残日数と、この明細でもう使った分）
  const usable = slip.paidLeaveBalance + slip.paidLeaveDaysUsed;
  function saveDays(days: number) {
    if (days > slip.paidLeaveDaysUsed && days > usable && !confirm(`使える有給は${Math.max(0, usable)}日です。${days}日で保存しますか？`)) return;
    setDaysUsed(days);
    startTransition(() => updatePaidLeaveAction(slip.id, { paidLeaveDaysUsed: days, paidLeaveDailyRate: dailyRate }));
  }

  return (
    <section className="rounded-2xl border border-border bg-white/60 p-6">
      <h2 className="mb-3 font-serif-jp text-lg font-bold text-primary">有給休暇</h2>
      <p className="mb-3 text-xs text-muted">
        残日数: {slip.paidLeaveBalance}日
        {slip.paidLeaveNextGrantDate ? `／次回付与予定日: ${slip.paidLeaveNextGrantDate}` : ""}
        （付与・繰越はスタッフ詳細から管理します）
      </p>
      {slip.paidLeaveConfirmedDates.length > 0 ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-950" data-testid="paid-leave-confirmed">
          <span>
            有給休暇で確定した休み：{slip.paidLeaveConfirmedDates.length}日（
            {slip.paidLeaveConfirmedDates.map((d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`).join("・")}）
          </span>
          {isEditable && slip.paidLeaveDaysUsed !== slip.paidLeaveConfirmedDates.length ? (
            <button
              type="button"
              disabled={pending || !(Number.isInteger(dailyRate) && dailyRate >= 0)}
              data-testid="paid-leave-apply-confirmed"
              onClick={() => saveDays(slip.paidLeaveConfirmedDates.length)}
              className="shrink-0 rounded-md border border-amber-400 bg-white px-2 py-1 font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-60"
            >
              使用日数を{slip.paidLeaveConfirmedDates.length}日にする
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="flex items-end gap-3">
        <label className="flex flex-col gap-1 text-xs">
          使用日数
          <input
            type="number"
            min={0}
            step={1}
            value={daysUsed}
            disabled={!isEditable}
            onChange={(e) => setDaysUsed(Number(e.target.value))}
            className="w-20 rounded-lg border border-border px-2 py-1.5 text-sm"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs">
          日額
          <input
            type="number"
            min={0}
            step={1}
            value={dailyRate}
            disabled={!isEditable}
            onChange={(e) => setDailyRate(Number(e.target.value))}
            className="w-24 rounded-lg border border-border px-2 py-1.5 text-sm"
          />
        </label>
        {isEditable ? (
          <button
            type="button"
            disabled={pending || !valid}
            onClick={() => saveDays(daysUsed)}
            className="rounded-lg border border-primary px-3 py-1.5 text-sm text-primary disabled:opacity-60"
          >
            保存
          </button>
        ) : null}
      </div>
      {isEditable && !valid ? (
        <p className="mt-2 text-xs text-red-600" data-testid="paid-leave-error">
          {isWholeDays(daysUsed) ? "日額は0円以上の整数で入れてください" : "有給は1日単位で入れてください"}
        </p>
      ) : null}
    </section>
  );
}

function DeductionsSection({
  slip,
  gross,
  isEditable,
  startTransition,
}: {
  slip: { id: string; deductions: Deduction[]; removedDeductions?: Deduction[]; staffRequest?: { presets?: (ItemPreset & { isDeduction: boolean })[] } | null };
  gross: number;
  isEditable: boolean;
  startTransition: (fn: () => void | Promise<void>) => void;
}) {
  const [deductions, setDeductions] = useState(slip.deductions);
  const [showAddModal, setShowAddModal] = useState(false);

  function save(next: Deduction[]) {
    setDeductions(next);
    startTransition(() => updateDeductionsAction(slip.id, next));
  }

  // 率指定（雇用保険料）の控除は、支給合計（勤務内訳の編集等）が変わる
  // たびに金額を自動で再計算する。以前は率の入力欄を一度消して入れ直す
  // までは古い支給合計のままの金額が残ってしまうバグがあった。
  useEffect(() => {
    Promise.resolve().then(() => {
      setDeductions((prev) => {
        let changed = false;
        const next = prev.map((d) => {
          if (d.ratePercent == null) return d;
          const amount = Math.round((gross * d.ratePercent) / 100);
          if (amount === d.amount) return d;
          changed = true;
          return { ...d, amount };
        });
        if (!changed) return prev;
        startTransition(() => updateDeductionsAction(slip.id, next));
        return next;
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gross]);

  return (
    <section className="rounded-2xl border border-border bg-white/60 p-6">
      <h2 className="mb-3 font-serif-jp text-lg font-bold text-primary">控除</h2>
      <div className="flex flex-col gap-2">
        {deductions.map((d, i) => (
          <div key={d.id} className="flex items-center gap-2 text-sm" data-testid="deduction-row">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <span className="w-24 shrink-0 sm:w-32">{d.label}</span>
            {d.auto ? (
              // 勤務に付けた「給料から引くもの」（食堂の利用など）から自動で入る。直す時は勤務（業務報告の詳細）で付け外しする
              <span className="flex items-center gap-1 text-xs text-muted" data-testid="auto-deduction">
                {d.quantity}回 × {(d.unitPrice ?? 0).toLocaleString()}円（＝{d.amount.toLocaleString()}円）
                <span className="rounded bg-rose-50 px-1 text-[10px] text-rose-700">勤務から</span>
              </span>
            ) : d.label === "雇用保険料" ? (
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  step="0.01"
                  key={`${d.id}-rate-${d.ratePercent ?? ""}`}
                  defaultValue={d.ratePercent ?? ""}
                  disabled={!isEditable}
                  placeholder="率"
                  // 率を入力すると支給合計×率で金額欄を自動計算する。率は
                  // この月のこの欄にだけ記録される表示用の値で、他の月や
                  // 他のスタッフには引き継がない（都度その月の支給合計で
                  // 計算し直す運用のため）。
                  onBlur={(e) => {
                    const rateStr = e.target.value;
                    if (rateStr === "") {
                      const next = [...deductions];
                      next[i] = { ...d, ratePercent: undefined };
                      save(next);
                      return;
                    }
                    const rate = Number(rateStr);
                    const amount = Math.round((gross * rate) / 100);
                    const next = [...deductions];
                    next[i] = { ...d, amount, ratePercent: rate };
                    save(next);
                  }}
                  className="w-16 rounded-lg border border-border px-2 py-1 text-sm"
                />
                <span className="text-xs text-muted">%（＝{d.amount}円）</span>
              </div>
            ) : d.quantity != null && d.unitPrice != null ? (
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  key={`${d.id}-qty-${d.quantity}`}
                  defaultValue={d.quantity}
                  disabled={!isEditable}
                  onBlur={(e) => {
                    const quantity = Number(e.target.value);
                    if (quantity === d.quantity) return;
                    const unitPrice = d.unitPrice ?? 0;
                    const next = [...deductions];
                    next[i] = { ...d, quantity, amount: Math.round(quantity * unitPrice) };
                    save(next);
                  }}
                  className="w-14 rounded-lg border border-border px-2 py-1 text-sm"
                />
                <span className="text-xs text-muted">×</span>
                <input
                  type="number"
                  key={`${d.id}-unit-${d.unitPrice}`}
                  defaultValue={d.unitPrice}
                  disabled={!isEditable}
                  onBlur={(e) => {
                    const unitPrice = Number(e.target.value);
                    if (unitPrice === d.unitPrice) return;
                    const quantity = d.quantity ?? 0;
                    const next = [...deductions];
                    next[i] = { ...d, unitPrice, amount: Math.round(quantity * unitPrice) };
                    save(next);
                  }}
                  className="w-20 rounded-lg border border-border px-2 py-1 text-sm"
                />
                <span className="text-xs text-muted">円（＝{d.amount}円）</span>
              </div>
            ) : (
              <>
                <input
                  type="number"
                  defaultValue={d.amount}
                  key={`${d.id}-amt-${d.amount}`}
                  disabled={!isEditable}
                  // valueで常に制御すると、入力中に先頭の0が消えずに残り
                  // 続けるブラウザのnumber inputの挙動（例：08900のように
                  // 表示されてしまう）があるため、他の金額欄（勤務内訳の
                  // 時間/単価等）と同じくdefaultValue+onBlurの非制御方式に
                  // する。
                  onBlur={(e) => {
                    const amount = Number(e.target.value);
                    if (amount === d.amount) return;
                    const next = [...deductions];
                    next[i] = { ...d, amount };
                    save(next);
                  }}
                  className="w-28 rounded-lg border border-border px-2 py-1 text-sm"
                />
                <span className="text-xs text-muted">円</span>
              </>
            )}
            </div>
            {isEditable ? (
              <button
                type="button"
                aria-label={`${d.label}を消す`}
                onClick={() => {
                  if (d.auto) {
                    // 勤務から入る控除は、作り直しても戻らないように覚えておく（「✕で外した項目」から戻せる）
                    setDeductions(deductions.filter((x) => x.id !== d.id));
                    startTransition(() => excludeAutoDeductionAction(slip.id, d.id));
                    return;
                  }
                  // 手で入れた控除も「消した控除」に残す（何を消したか分かり、戻せる）
                  setDeductions(deductions.filter((x) => x.id !== d.id));
                  startTransition(() => removeDeductionAction(slip.id, d.id));
                }}
                // スクロールのついでに押さないよう、目立たない色で入力欄から離して右端に置く
                className="ml-auto flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted/70 hover:bg-red-50 hover:text-red-600"
              >
                ✕
              </button>
            ) : null}
          </div>
        ))}
      </div>
      {isEditable ? (
        <div className="mt-3">
          <button
            type="button"
            onClick={() => setShowAddModal(true)}
            className="rounded-lg border border-primary px-3 py-1.5 text-sm text-primary"
          >
            ＋追加
          </button>
        </div>
      ) : null}

      {isEditable && slip.removedDeductions && slip.removedDeductions.length > 0 ? (
        <RemovedDeductions salarySlipId={slip.id} items={slip.removedDeductions} />
      ) : null}

      {showAddModal ? (
        <AddDeductionModal
          presets={(slip.staffRequest?.presets ?? []).filter((p) => p.isDeduction)}
          onClose={() => setShowAddModal(false)}
          onSubmit={(label, quantity, unitPrice) => {
            save([
              ...deductions,
              quantity === null
                ? { id: `custom-${Date.now()}`, label, amount: Math.round(unitPrice) }
                : { id: `custom-${Date.now()}`, label, amount: Math.round(quantity * unitPrice), quantity, unitPrice },
            ]);
            setShowAddModal(false);
          }}
        />
      ) : null}
    </section>
  );
}

function isDateString(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function PaymentInfoSection({
  slip,
  isEditable,
  startTransition,
}: {
  slip: { id: string; paymentDay: string | null; issueDate?: string | null; note: string | null };
  isEditable: boolean;
  startTransition: (fn: () => void | Promise<void>) => void;
}) {
  const [paymentDay, setPaymentDay] = useState(slip.paymentDay ?? "");
  const [issueDate, setIssueDate] = useState(slip.issueDate ?? "");
  const [note, setNote] = useState(slip.note ?? "");

  return (
    <section className="rounded-2xl border border-border bg-white/60 p-6">
      <h2 className="mb-3 font-serif-jp text-lg font-bold text-primary">発行日・支払日・備考</h2>
      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-xs">
          発行日
          <input
            type="date"
            aria-label="発行日"
            value={isDateString(issueDate) ? issueDate : ""}
            disabled={!isEditable}
            onChange={(e) => {
              const value = e.target.value;
              setIssueDate(value);
              if (isEditable) startTransition(() => setSalarySlipIssueDateAction(slip.id, value));
            }}
            className="rounded-lg border border-border bg-white px-2 py-1.5 text-sm"
          />
          <span className="text-muted">PDFに載る発行日です。空のままなら、発行した日が入ります。</span>
        </label>
        <label className="flex flex-col gap-1 text-xs">
          支払日
          <input
            type="date"
            aria-label="支払日"
            value={isDateString(paymentDay) ? paymentDay : ""}
            disabled={!isEditable}
            onChange={(e) => {
              const value = e.target.value;
              setPaymentDay(value);
              if (isEditable) startTransition(() => setSalarySlipPaymentDayAction(slip.id, value));
            }}
            className="rounded-lg border border-border bg-white px-2 py-1.5 text-sm"
          />
          {paymentDay && !isDateString(paymentDay) ? (
            <span className="text-muted">以前の入力：{paymentDay}（カレンダーで選び直してください）</span>
          ) : (
            <span className="text-muted">翌月の明細は、この日の1か月後で始まります。</span>
          )}
        </label>
        <label className="flex flex-col gap-1 text-xs">
          備考
          <textarea
            value={note}
            disabled={!isEditable}
            onChange={(e) => setNote(e.target.value)}
            onBlur={() => {
              if (isEditable) startTransition(() => setSalarySlipNoteAction(slip.id, note));
            }}
            rows={2}
            className="rounded-lg border border-border px-2 py-1.5 text-sm"
          />
        </label>
      </div>
    </section>
  );
}

function AddDeductionModal({
  presets = [],
  onClose,
  onSubmit,
}: {
  presets?: ItemPreset[];
  onClose: () => void;
  onSubmit: (label: string, quantity: number | null, unitPrice: number) => void;
}) {
  const [label, setLabel] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [unitPrice, setUnitPrice] = useState("");
  // 数量は空欄でもよい。空欄なら単価をそのまま金額にする（数量×単価の形にはしない）
  const canSubmit = label && unitPrice;

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4" onClick={onClose}>
      <div className="max-h-popup w-full overflow-y-auto max-w-sm rounded-2xl bg-white p-6 shadow-lg" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <h3 className="font-serif-jp text-lg font-bold text-primary">控除項目を追加</h3>
          <button type="button" onClick={onClose} className="text-muted">
            ✕
          </button>
        </div>
        <div className="flex flex-col gap-3">
          <PresetChips
            presets={presets}
            onPick={(p) => {
              setLabel(p.name);
              setUnitPrice(p.unitPrice !== null ? String(p.unitPrice) : "");
            }}
          />
          <label className="flex flex-col gap-1 text-xs">
            項目名
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className="rounded-lg border border-border px-2 py-1.5 text-sm"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs">
            数量
            <input
              type="number"
              value={quantity}
              placeholder="空欄なら金額のみ"
              onChange={(e) => setQuantity(e.target.value)}
              data-testid="add-deduction-quantity"
              className="rounded-lg border border-border px-2 py-1.5 text-sm"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs">
            単価
            <input
              type="number"
              value={unitPrice}
              onChange={(e) => setUnitPrice(e.target.value)}
              className="rounded-lg border border-border px-2 py-1.5 text-sm"
            />
          </label>
        </div>
        <div className="mt-5 flex gap-2">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 rounded-lg border border-border px-4 py-2 text-sm font-semibold"
          >
            キャンセル
          </button>
          <button
            type="button"
            disabled={!canSubmit}
            onClick={() => onSubmit(label, quantity ? Number(quantity) : null, Number(unitPrice))}
            className="flex-1 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
          >
            追加する
          </button>
        </div>
      </div>
    </div>
  );
}

// ✕で消した控除。名前と金額を出して、押し間違えてもすぐ戻せるようにする
function RemovedDeductions({ salarySlipId, items }: { salarySlipId: string; items: Deduction[] }) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  return (
    <div className="mt-3 text-xs" data-testid="removed-deductions">
      <button type="button" onClick={() => setOpen((v) => !v)} className="font-semibold text-foreground/80 underline">
        {open ? "▲ 閉じる" : `▼ 消した控除（${items.length}件）`}
      </button>
      {open ? (
        <ul className="mt-2 flex flex-col divide-y divide-border/60">
          {items.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
              <span className="min-w-0">
                {d.label}
                <span className="ml-1 text-muted">
                  {d.ratePercent != null ? `${d.ratePercent}%（${d.amount.toLocaleString()}円）` : `${d.amount.toLocaleString()}円`}
                </span>
              </span>
              <button
                type="button"
                disabled={pending}
                onClick={() => startTransition(() => restoreRemovedDeductionAction(salarySlipId, d.id))}
                className="shrink-0 rounded-md border border-primary/40 px-2 py-0.5 font-semibold text-primary disabled:opacity-60"
              >
                控除に戻す
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

// ×で外した勤務。理由がわからないまま戻せなくならないよう、明細の下に出して戻せるようにする
// ✕で外した手当・残業・月給・勤務から入る控除（戻すと次に開いた時に入り直す）
function ExcludedLines({ salarySlipId, items }: { salarySlipId: string; items: { key: string; label: string; kind: "line" | "deduction" }[] }) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  return (
    <div className="mt-3 text-xs" data-testid="excluded-salary-lines">
      <button type="button" onClick={() => setOpen((v) => !v)} className="font-semibold text-foreground/80 underline">
        {open ? "▲ 閉じる" : `▼ ✕で外した手当・控除など（${items.length}件）`}
      </button>
      {open ? (
        <ul className="mt-2 flex flex-col divide-y divide-border/60">
          {items.map((m) => (
            <li key={m.key} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
              <span className="min-w-0">
                {m.label}
                {m.kind === "deduction" ? <span className="ml-1 text-muted">（控除）</span> : null}
              </span>
              <button
                type="button"
                disabled={pending}
                onClick={() => startTransition(() => restoreExcludedLineKeyAction(salarySlipId, m.key))}
                className="shrink-0 rounded-md border border-primary/40 px-2 py-0.5 font-semibold text-primary disabled:opacity-60"
              >
                明細に戻す
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

type UnapprovedWork = { shiftId: string; date: string; workplaceName: string; statusLabel: string; canApprove: boolean };

// この期間の未承認の勤務（承認するまで明細に入らない）。ここから開いて承認できる
function UnapprovedWorkNotice({ items }: { items: UnapprovedWork[] }) {
  const [openShiftId, setOpenShiftId] = useState<string | null>(null);
  return (
    <section className="rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900" data-testid="unapproved-work">
      <p className="font-semibold">まだ承認されていない勤務が{items.length}件あります</p>
      <ul className="mt-1 flex flex-col divide-y divide-amber-200">
        {items.map((w) => (
          <li key={w.shiftId} className="flex items-center gap-2 py-1.5">
            <span className="min-w-0 flex-1">
              {Number(w.date.slice(5, 7))}/{Number(w.date.slice(8, 10))}　{w.workplaceName}
              <span className="ml-2 text-xs">{w.statusLabel}</span>
            </span>
            <button
              type="button"
              onClick={() => setOpenShiftId(w.shiftId)}
              className={`shrink-0 rounded-md px-2.5 py-1 text-xs font-semibold ${w.canApprove ? "bg-primary text-primary-foreground" : "border border-amber-400 bg-white"}`}
            >
              {w.canApprove ? "確認する" : "見る"}
            </button>
          </li>
        ))}
      </ul>
      {openShiftId ? <WorkReportDetailModal shiftId={openShiftId} onClose={() => setOpenShiftId(null)} /> : null}
    </section>
  );
}

// 前の月までに明細に入っていない承認済みの勤務（明細を発行した後に承認した勤務など）。
// 「入れる」でこの明細に入り、「❌」で払わない（この月の「✕で外した勤務」に残り、翌月からは出ない）
// 前の月までの入れ忘れ／前の月を途中までにした残り（leftover）。「入れる」でこの明細に入れる、❌で払わない
function MissedEarlierShifts({
  salarySlipId,
  items,
  leftover = false,
}: {
  salarySlipId: string;
  items: { shiftId: string; date: string; description: string; amount: number }[];
  leftover?: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  return (
    <section
      className={`rounded-2xl px-4 py-3 text-sm ${leftover ? "bg-sky-50 text-sky-900" : "bg-amber-50 text-amber-900"}`}
      data-testid={leftover ? "leftover-shifts" : "missed-shifts"}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold">{leftover ? `前の月の残り（${items.length}件）` : `前の月までの、明細に入っていない勤務（${items.length}件）`}</p>
        {items.length > 1 ? (
          <button
            type="button"
            disabled={pending}
            onClick={() => startTransition(() => includeMissedEarlierShiftsAction(salarySlipId, items.map((m) => m.shiftId)))}
            className="rounded-lg border border-amber-400 bg-white px-3 py-1 text-xs font-semibold disabled:opacity-60"
          >
            まとめて入れる
          </button>
        ) : null}
      </div>
      <p className="mt-1 text-xs">
        {leftover
          ? "前の月を途中までの分にしたので、その後の勤務です。この明細に入れると一緒に払えます。"
          : "明細を出した後に承認した勤務などです。この明細に入れるか、払わないものは❌にしてください。"}
      </p>
      <ul className="mt-2 flex flex-col divide-y divide-amber-200">
        {items.map((m) => (
          <li key={m.shiftId} className="flex items-center gap-2 py-1.5" data-testid="missed-shift-row">
            <span className="min-w-0 flex-1">
              {md(m.date)}　{m.description.slice(11)}
              <span className="ml-1 text-xs">{m.amount.toLocaleString()}円</span>
            </span>
            <button
              type="button"
              disabled={pending}
              onClick={() => startTransition(() => includeMissedEarlierShiftsAction(salarySlipId, [m.shiftId]))}
              className="shrink-0 rounded-md bg-primary px-2.5 py-1 text-xs font-semibold text-primary-foreground disabled:opacity-60"
            >
              入れる
            </button>
            <button
              type="button"
              disabled={pending}
              aria-label={`${md(m.date)}の勤務を入れない`}
              onClick={() => startTransition(() => dismissMissedEarlierShiftAction(salarySlipId, m.shiftId))}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-amber-800/70 hover:bg-amber-100 disabled:opacity-60"
            >
              ❌
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ExcludedShifts({
  salarySlipId,
  items,
}: {
  salarySlipId: string;
  items: { shiftId: string; date: string; taskName: string | null; workplace: string | null; cancelled?: boolean; earlier?: boolean }[];
}) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  return (
    <div className="mt-3 text-xs" data-testid="excluded-salary-shifts">
      <button type="button" onClick={() => setOpen((v) => !v)} className="font-semibold text-foreground/80 underline">
        {open ? "▲ 閉じる" : `▼ ×で外した勤務・キャンセル（${items.length}件）`}
      </button>
      {open ? (
        <ul className="mt-2 flex flex-col divide-y divide-border/60">
          {items.map((m) => (
            <li key={m.shiftId} className="flex flex-wrap items-center justify-between gap-2 py-1.5" data-testid="excluded-salary-shift-row">
              <span className="min-w-0">
                {Number(m.date.slice(5, 7))}/{Number(m.date.slice(8, 10))}　{[m.workplace, m.taskName].filter(Boolean).join("・")}
                {m.cancelled ? <span className="ml-1 text-muted">（キャンセル）払わないことにした</span> : null}
                {m.earlier ? <span className="ml-1 text-muted">（前の月の勤務）</span> : null}
              </span>
              <button
                type="button"
                disabled={pending}
                onClick={() => startTransition(() => restoreExcludedSalaryShiftAction(salarySlipId, m.shiftId))}
                className="shrink-0 rounded-md border border-primary/40 px-2 py-0.5 font-semibold text-primary disabled:opacity-60"
              >
                {m.cancelled || m.earlier ? "戻す" : "明細に戻す"}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

// 「まとめる」の時の勤務内訳。PDFと同じ行・同じ順で並べる（請求書と同じ）
// ・▲▼で行の順番を変える（押すたびに保存。翌月の明細にも引き継ぐ）
// ・まとめた行を押す（▽）と、中の勤務を1件ずつ直せる。1件だけの行（手で足した行など）はそのまま直せる
function SalaryLineGroups({
  salarySlipId,
  groups,
  lines,
  initialOrder,
  editable,
  renderLine,
}: {
  salarySlipId: string;
  groups: { orderKey: string; description: string; hours: number; unit: string | null; rate: number; amount: number; mixedRate?: boolean; memberIds: string[] }[];
  lines: Line[];
  initialOrder: string[];
  editable: boolean;
  renderLine: (l: Line) => React.ReactNode;
}) {
  const [order, setOrder] = useState(initialOrder);
  // 開いているかは行のIDで覚える（単価を直して別のまとまりに移っても、開いたままにする）
  const [openLineIds, setOpenLineIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const ordered = applyLineOrder(groups, order);
  const lineById = new Map(lines.map((l) => [l.id, l]));

  function move(index: number, delta: number) {
    const to = index + delta;
    if (to < 0 || to >= ordered.length) return;
    const keys = ordered.map((r) => r.orderKey);
    [keys[index], keys[to]] = [keys[to], keys[index]];
    setOrder(keys);
    setError(null);
    startTransition(async () => {
      try {
        await setSalarySlipLineOrderAction(salarySlipId, keys);
      } catch {
        setError("順番を保存できませんでした。画面を開き直してください");
      }
    });
  }

  function toggle(memberIds: string[], open: boolean) {
    setOpenLineIds((prev) => {
      const next = new Set(prev);
      for (const id of memberIds) {
        if (open) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  }

  if (ordered.length === 0) return <p className="py-4 text-center text-sm text-muted">まだ勤務がありません。</p>;

  const unitLabel = (u: string | null) => (u === "DAY" ? "日" : u === "COUNT" ? "回" : u === "HOUR" ? "時間" : "");
  return (
    <div className="flex flex-col gap-2" data-testid="salary-line-groups">
      {error ? <p className="text-xs text-red-600">{error}</p> : null}
      {ordered.map((g, i) => {
        const members = g.memberIds.map((id) => lineById.get(id)).filter((l): l is Line => Boolean(l));
        const open = g.memberIds.some((id) => openLineIds.has(id));
        return (
          <div key={g.orderKey} className="rounded-xl border border-border bg-white" data-testid="salary-line-group">
            <div className="flex items-stretch gap-1">
              {editable && ordered.length > 1 ? (
                <div className="flex shrink-0 flex-col justify-center border-r border-border/60 px-1">
                  <button
                    type="button"
                    aria-label="上へ"
                    disabled={i === 0}
                    onClick={() => move(i, -1)}
                    className="rounded px-1.5 py-0.5 text-xs text-primary hover:bg-primary/10 disabled:opacity-20"
                  >
                    ▲
                  </button>
                  <button
                    type="button"
                    aria-label="下へ"
                    disabled={i === ordered.length - 1}
                    onClick={() => move(i, 1)}
                    className="rounded px-1.5 py-0.5 text-xs text-primary hover:bg-primary/10 disabled:opacity-20"
                  >
                    ▼
                  </button>
                </div>
              ) : null}
              <button
                type="button"
                onClick={() => toggle(g.memberIds, open)}
                aria-expanded={open}
                className="flex min-w-0 flex-1 items-center gap-2 px-2 py-2 text-left"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold" data-testid="salary-line-group-label">
                    {g.description}
                  </span>
                  {/* 月給・営業手当など決まった額の行（数量1）は「1 × 150,000円」と出さず、金額だけにする */}
                  {isFixedAmountRow(g) && members.length === 1 ? null : (
                    <span className="block text-xs text-muted">
                      {g.hours}
                      {unitLabel(g.unit)}
                      {g.mixedRate ? "" : ` × ${g.rate.toLocaleString()}円`}・{members.length}件
                    </span>
                  )}
                </span>
                <span className="shrink-0 text-sm font-semibold">{g.amount.toLocaleString()}円</span>
                <span className="shrink-0 text-xs text-muted">{open ? "▲閉じる" : "▽1件ずつ"}</span>
              </button>
            </div>
            {open ? (
              <div className="overflow-x-auto border-t border-border/60 bg-gray-50 px-3 py-1">
                <table className="w-full min-w-max text-sm">
                  <tbody>{members.map(renderLine)}</tbody>
                </table>
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
