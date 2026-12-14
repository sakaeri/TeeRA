"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { PdfLink } from "@/components/PdfLink";
import { WorkReportThread, type WorkReportThreadMessage } from "@/components/WorkReportThread";
import { saveStaffInvoiceAction, withdrawStaffInvoiceAction, issueStaffInvoiceAction, askStaffInvoiceFixAction } from "@/app/staff/actions";
import { saveCompanyStaffInvoiceAction, cancelStaffInvoiceRequestAction, deleteCompanyStaffInvoiceDraftAction } from "@/app/company/payroll/actions";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { computeStaffInvoiceTotals, sanitizeExpenses, type StaffInvoiceExpense } from "@/lib/staffInvoiceTotals";

type Invoice = {
  id: string | null;
  status: "DRAFT" | "SUBMITTED" | "RETURNED" | "APPROVED" | "WITHDRAWN" | "REQUESTED";
  editable: boolean;
  // 請求する人（名前・住所・登録番号）を直せるか（スタッフが確認を依頼された時）
  issuerEditable: boolean;
  workLines: { shiftId: string; description: string; hours: number; rate: number; amount: number; kind?: "ALLOWANCE" | "CANCEL_PAY" | "OVERTIME" }[];
  expenses: StaffInvoiceExpense[];
  note: string;
  issuerName: string;
  issuerAddress: string;
  registrationNumber: string;
  bank: { bankName: string | null; branchName: string | null; accountType: string | null; accountNumber: string | null; accountHolderName: string | null };
  withholding: boolean;
  taxExclusive: boolean;
  workSubtotal: number;
  taxAmount: number;
  withholdingAmount: number;
  expensesTotal: number;
  total: number;
  pendingReportCount: number;
  sequence: number;
  periodEnd: string | null;
  earlierCount: number;
  // この月の最初の日（YYYY-MM-DD）。これより前の勤務は「前の月以前の分」として分けて出す
  periodStart?: string | null;
  // 選んだ月の勤務が無く、前の月以前の分だけの時のその月
  suggestedMonth?: string | null;
  // ✅を外した勤務（下書き・差し戻し中だけ）
  uncheckedShiftIds?: string[];
  submittedAt: string | null;
  reviewedAt: string | null;
  returnReason: string | null;
  // 差し戻しのやりとり（差し戻し・出し直し）
  messages: WorkReportThreadMessage[];
};

const yen = (n: number) => `${n.toLocaleString()}円`;

// 会社が決めた「その他の項目」（設定＞手当の「業務委託の請求書で選ぶ」）。unitPrice=null は下書きを作る時に金額を入れる
export type InvoiceItemOption = { id: string; name: string; unitPrice: number | null; isDeduction: boolean };

type ItemForm = {
  index: number | null;
  label: string;
  quantity: string;
  unitPrice: string;
  // 請求から引くもの（家賃控除など）。単価はマイナスで持つ
  minus: boolean;
  // 会社が決めた項目を選んだ時（名前・足すか引くかは変えられない。決まった単価なら単価も）
  allowanceId: string | null;
  fixedPrice: boolean;
};

// 業務の行（"YYYY-MM-DD 勤務（業務内容）（日給）"）を、日付と内容に分けて見やすくする
function splitLine(description: string) {
  const date = description.match(/^\d{4}-(\d{2})-(\d{2})/);
  const rest = description.replace(/^\d{4}-\d{2}-\d{2} 勤務/, "").replace(/（日給）$/, "");
  return {
    date: date ? `${Number(date[1])}/${Number(date[2])}` : "",
    label: rest.replace(/^（(.+)）/, "$1").replace(/）（/g, "・").replace(/[（）]/g, "") || "勤務",
    isDaily: description.endsWith("（日給）"),
  };
}

export function StaffInvoiceEditor({
  companyId,
  companyName,
  targetMonth,
  invoice,
  nextHref = null,
  itemOptions = [],
  mode = "staff",
  staffUserId = null,
  requestCostNote = null,
}: {
  companyId: string;
  companyName: string;
  targetMonth: string;
  invoice: Invoice;
  // 提出した後、まだ請求していない勤務が残っている時の「次の請求書を作る」
  nextHref?: string | null;
  itemOptions?: InvoiceItemOption[];
  // company＝会社が下書きを作る画面／staff＝スタッフの画面
  mode?: "staff" | "company";
  // 会社の画面：対象のスタッフ
  staffUserId?: string | null;
  // 会社の画面：確認を依頼する時に1件分使うかの説明（「1Teeを使います」など。無料ならnull）
  requestCostNote?: string | null;
}) {
  const isCompany = mode === "company";
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);
  const [withdrawError, setWithdrawError] = useState<string | null>(null);
  const canWithdraw = !isCompany && Boolean(invoice.id) && (invoice.status === "SUBMITTED" || invoice.status === "RETURNED");
  const issuerEditable = !isCompany && invoice.issuerEditable;
  // スタッフ：会社が作った請求書を確かめる（直せるのは名前・住所・登録番号だけ）
  const reviewing = !isCompany && invoice.status === "REQUESTED";
  const [fixForm, setFixForm] = useState<string | null>(null);
  const [confirmIssue, setConfirmIssue] = useState(false);
  const [confirmRequest, setConfirmRequest] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // 会社：源泉徴収・消費税（スタッフごとの設定。次からの請求書にも使う）
  const [withholding, setWithholding] = useState(invoice.withholding);
  const [taxExclusive, setTaxExclusive] = useState(invoice.taxExclusive);
  function withdraw() {
    if (!invoice.id) return;
    setWithdrawError(null);
    startTransition(async () => {
      const result = await withdrawStaffInvoiceAction(invoice.id!);
      if (!result.ok) {
        setWithdrawError(result.message);
        setConfirmWithdraw(false);
        return;
      }
      router.replace(`/staff/invoices?month=${targetMonth}`);
    });
  }
  const [expenses, setExpenses] = useState<StaffInvoiceExpense[]>(invoice.expenses);
  // 「その他の項目」の入力ポップアップ（index=null は新しく足す）
  const [itemForm, setItemForm] = useState<ItemForm | null>(null);
  const freeForm = (): ItemForm => ({ index: null, label: "", quantity: "1", unitPrice: "", minus: false, allowanceId: null, fixedPrice: false });
  const optionForm = (o: InvoiceItemOption, index: number | null = null, quantity = "1"): ItemForm => ({
    index,
    label: o.name,
    quantity,
    unitPrice: o.unitPrice != null ? String(o.unitPrice) : "",
    minus: o.isDeduction,
    allowanceId: o.id,
    fixedPrice: o.unitPrice != null,
  });
  const formItem = (f: ItemForm) =>
    sanitizeExpenses([
      { label: f.label, quantity: Number(f.quantity), unitPrice: (f.minus ? -1 : 1) * Number(f.unitPrice), ...(f.allowanceId ? { allowanceId: f.allowanceId } : {}) },
    ])[0];
  const [note, setNote] = useState(invoice.note);
  const [issuerName, setIssuerName] = useState(invoice.issuerName);
  const [issuerAddress, setIssuerAddress] = useState(invoice.issuerAddress);
  const [registrationNumber, setRegistrationNumber] = useState(invoice.registrationNumber);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const editable = invoice.editable;
  // ✅を外した勤務は、この請求書には入れず、未請求のまま次の請求書に入る
  const [unchecked, setUnchecked] = useState<Set<string>>(() => new Set(invoice.uncheckedShiftIds ?? []));
  function toggleLine(shiftId: string) {
    setUnchecked((prev) => {
      const next = new Set(prev);
      if (next.has(shiftId)) next.delete(shiftId);
      else next.add(shiftId);
      return next;
    });
  }
  const includedWorkLines = editable ? invoice.workLines.filter((l) => !unchecked.has(l.shiftId)) : invoice.workLines;

  // 前の月以前の未請求の勤務は、その月の勤務と分けて出す（最初は✅なし。入れるかはスタッフが選ぶ）
  const lineDate = (l: { description: string }) => l.description.slice(0, 10);
  const earlierLines = invoice.periodStart ? invoice.workLines.filter((l) => lineDate(l) < invoice.periodStart!) : [];
  const currentLines = invoice.periodStart ? invoice.workLines.filter((l) => lineDate(l) >= invoice.periodStart!) : invoice.workLines;
  const splitEarlier = editable && earlierLines.length > 0 && currentLines.length > 0;
  const earlierShiftIds = [...new Set(earlierLines.map((l) => l.shiftId))];
  const earlierShiftCount = new Set(earlierLines.filter((l) => !l.kind).map((l) => l.shiftId)).size;
  function setEarlierChecked(checked: boolean) {
    setUnchecked((prev) => {
      const next = new Set(prev);
      for (const id of earlierShiftIds) {
        if (checked) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  }

  // 勤務の行（手当の行は、その日の勤務の下に「＋帯同手当」で出す。✅は勤務と一緒に付け外しされる）
  function renderWorkLines(lines: Invoice["workLines"]) {
    return (
          <ul className="divide-y divide-border/60 text-sm">
            {/* 手当の行は、その日の勤務の下に「＋帯同手当」で出す（✅は勤務と一緒に付け外しされる） */}
            {lines
              .filter((l) => l.kind !== "ALLOWANCE" || !invoice.workLines.some((w) => !w.kind && w.shiftId === l.shiftId))
              .map((l) => {
              const v = splitLine(l.description);
              const allowances = l.kind ? [] : invoice.workLines.filter((a) => a.kind === "ALLOWANCE" && a.shiftId === l.shiftId);
              const off = editable && unchecked.has(l.shiftId);
              return (
                // 直せる間は、行のどこを押しても✅を付け外しできる（小さい四角を狙わなくていいように）
                <li
                  key={`${l.shiftId}-${l.description}`}
                  onClick={editable ? () => toggleLine(l.shiftId) : undefined}
                  className={`flex items-center justify-between gap-3 py-2 ${off ? "opacity-50" : ""} ${editable ? "cursor-pointer select-none" : ""}`}
                  data-testid="staff-invoice-line-row"
                >
                  <span className="flex min-w-0 items-center">
                    {editable ? (
                      <input
                        type="checkbox"
                        checked={!off}
                        onChange={() => toggleLine(l.shiftId)}
                        // 行の押下と二重に切り替わらないように
                        onClick={(e) => e.stopPropagation()}
                        aria-label={`${v.date}の勤務をこの請求書に入れる`}
                        className="mr-2 h-4 w-4 shrink-0 accent-primary"
                        data-testid="staff-invoice-line-check"
                      />
                    ) : null}
                    <span className="min-w-0">
                    <span className="mr-2 text-muted">{v.date}</span>
                    {l.kind ? l.description.slice(11) : v.label}
                    {!l.kind || l.kind === "OVERTIME" ? (
                      <span className="ml-2 text-xs text-muted">
                        {v.isDaily && !l.kind ? "1日" : `${l.hours}時間`} × {yen(l.rate)}
                      </span>
                    ) : null}
                    {allowances.map((a) => (
                      <span key={a.description} className="block text-xs text-muted" data-testid="staff-invoice-allowance">
                        ＋{a.description.slice(11)} {yen(a.amount)}
                      </span>
                    ))}
                    </span>
                  </span>
                  <span className={`shrink-0 font-medium ${off ? "line-through" : ""}`}>
                    {yen(l.amount + allowances.reduce((sum, a) => sum + a.amount, 0))}
                  </span>
                </li>
              );
            })}
          </ul>
    );
  }

  const cleanExpenses = sanitizeExpenses(expenses);
  const totals = editable
    ? computeStaffInvoiceTotals({
        workLines: includedWorkLines,
        expenses: cleanExpenses,
        withholding: isCompany ? withholding : invoice.withholding,
        taxExclusive: isCompany ? taxExclusive : invoice.taxExclusive,
      })
    : invoice;
  const bankFilled = Boolean(invoice.bank.bankName && invoice.bank.accountNumber);

  const [ty, tm] = targetMonth.split("-").map(Number);
  const suggestedLabel = invoice.suggestedMonth ? `${Number(invoice.suggestedMonth.slice(5, 7))}月分` : null;
  const suggestedHref = invoice.suggestedMonth
    ? isCompany
      ? `/company/payroll?month=${invoice.suggestedMonth}&contractorInvoice=${staffUserId}`
      : `/staff/invoices?month=${invoice.suggestedMonth}&newFor=${companyId}`
    : null;

  // 会社：下書きの保存・スタッフに確認を依頼
  function saveCompany(request: boolean) {
    setMessage(null);
    setConfirmRequest(false);
    startTransition(async () => {
      const result = await saveCompanyStaffInvoiceAction({
        staffUserId: staffUserId!,
        targetMonth,
        sequence: invoice.sequence,
        request,
        input: { expenses: cleanExpenses, note, uncheckedShiftIds: [...unchecked], withholding, taxExclusive },
      });
      if (result.ok) {
        setMessage({ ok: true, text: request ? "スタッフに確認を依頼しました ✓ スタッフが発行すると「発行履歴」に入ります。" : "下書きを保存しました ✓" });
        router.refresh();
      } else {
        setMessage({ ok: false, text: result.message });
      }
    });
  }
  // 会社：確認の依頼を取り消す・下書きを消す
  function companyAction(kind: "cancel" | "delete") {
    if (!invoice.id) return;
    setMessage(null);
    setConfirmDelete(false);
    startTransition(async () => {
      const result = kind === "cancel" ? await cancelStaffInvoiceRequestAction(invoice.id!) : await deleteCompanyStaffInvoiceDraftAction(invoice.id!);
      if (!result.ok) {
        setMessage({ ok: false, text: result.message });
        return;
      }
      if (kind === "delete") router.replace(`/company/payroll?month=${targetMonth}`);
      else router.refresh();
    });
  }
  // スタッフ：この内容で発行する・直してほしい
  function issue() {
    if (!invoice.id) return;
    setMessage(null);
    setConfirmIssue(false);
    startTransition(async () => {
      const result = await issueStaffInvoiceAction({ invoiceId: invoice.id!, issuerName, issuerAddress, registrationNumber });
      if (result.ok) {
        setMessage({ ok: true, text: "請求書を発行しました ✓" });
        router.refresh();
      } else {
        setMessage({ ok: false, text: result.message });
      }
    });
  }
  function askFix() {
    if (!invoice.id || fixForm === null) return;
    setMessage(null);
    startTransition(async () => {
      const result = await askStaffInvoiceFixAction(invoice.id!, fixForm);
      if (result.ok) {
        setFixForm(null);
        setMessage({ ok: true, text: "会社に「直してほしい」と送りました ✓ 直した請求書が届いたら、お知らせします。" });
        router.refresh();
      } else {
        setMessage({ ok: false, text: result.message });
      }
    });
  }

  function save(submit: boolean) {
    setMessage(null);
    if (
      submit &&
      editable &&
      suggestedLabel &&
      !confirm(`${ty}年${tm}月の勤務はありません。入っているのは前の月以前の勤務だけです。このまま${tm}月分として出しますか？\n（${suggestedLabel}として出すときは「キャンセル」を押して、上の「${suggestedLabel}にする」を押してください）`)
    )
      return;
    if (submit && !confirm(`${companyName}に請求書を提出します。提出すると、会社が確認するまで直せません。よろしいですか？`)) return;
    startTransition(async () => {
      const result = await saveStaffInvoiceAction({
        companyId,
        targetMonth,
        sequence: invoice.sequence,
        periodEnd: invoice.periodEnd,
        submit,
        input: { expenses: cleanExpenses, note, issuerName, issuerAddress, registrationNumber, uncheckedShiftIds: [...unchecked] },
      });
      if (result.ok) {
        setMessage({ ok: true, text: submit ? "請求書を提出しました ✓ 会社が確認すると、お知らせが届きます。" : "下書きを保存しました ✓" });
        // 「＋新しく作成」から開いた時（newFor）に出し直すと、まだ残っている勤務で次の1枚が開いてしまうので、
        // 今の1枚（何枚目か）のURLにしてから出し直す
        const params = new URLSearchParams({ month: targetMonth, company: companyId, seq: String(invoice.sequence) });
        router.replace(`/staff/invoices?${params.toString()}`, { scroll: false });
      } else {
        setMessage({ ok: false, text: result.message });
      }
    });
  }

  const card = "rounded-2xl bg-white p-4 shadow-sm ring-1 ring-black/5";
  // ラベル（薄い色）の中に置くので、入力した文字の色はここで決める
  const input = "w-full rounded-lg border border-border bg-white px-3 py-2 text-sm text-foreground read-only:bg-background disabled:bg-background disabled:text-muted";

  return (
    <div className="flex flex-col gap-4" data-testid="staff-invoice-editor">
      {isCompany ? (
        invoice.status === "REQUESTED" ? (
          <div className="rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900" data-testid="company-invoice-requested">
            <p>スタッフに確認を依頼しています。スタッフが「この内容で発行する」を押すと、発行履歴に入ります。</p>
            <button
              type="button"
              disabled={pending}
              onClick={() => companyAction("cancel")}
              className="mt-2 rounded-lg border border-amber-400 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 disabled:opacity-60"
            >
              依頼を取り消して直す
            </button>
          </div>
        ) : invoice.status === "APPROVED" ? (
          <div className="rounded-2xl bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
            <p>スタッフが発行しました ✓</p>
          </div>
        ) : invoice.returnReason ? (
          <div className="rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-900" data-testid="company-invoice-fix-requested">
            <p className="font-semibold">スタッフから「直してほしい」と返ってきました。</p>
            <p className="mt-1 whitespace-pre-wrap wrap-anywhere">{invoice.returnReason}</p>
            {invoice.messages.length > 0 ? (
              <div className="mt-2">
                <WorkReportThread messages={invoice.messages} viewer="COMPANY" />
              </div>
            ) : null}
          </div>
        ) : null
      ) : reviewing ? (
        <div className="rounded-2xl bg-sky-50 px-4 py-3 text-sm text-sky-900" data-testid="staff-invoice-review-help">
          <p className="font-semibold">{companyName}が請求書を作りました。</p>
          <p className="mt-1">
            内容を確かめて、よければ「この内容で発行する」を押してください。違うところがあれば「直してほしい」で会社に知らせてください。
          </p>
        </div>
      ) : invoice.status === "SUBMITTED" ? (
        <div className="rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <p>提出済みです。会社が確認するまでお待ちください。</p>
          {invoice.messages.length > 0 ? (
            <div className="mt-2">
              <WorkReportThread messages={invoice.messages} viewer="STAFF" />
            </div>
          ) : null}
        </div>
      ) : invoice.status === "APPROVED" ? (
        <div className="rounded-2xl bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          <p>会社が承認しました ✓</p>
          {invoice.messages.length > 0 ? (
            <div className="mt-2">
              <WorkReportThread messages={invoice.messages} viewer="STAFF" />
            </div>
          ) : null}
        </div>
      ) : invoice.status === "WITHDRAWN" ? (
        <div className="rounded-2xl bg-gray-100 px-4 py-3 text-sm text-gray-700">
          <p>この請求書は取り下げました。入っていた勤務は、別の請求書に入れられます。</p>
        </div>
      ) : invoice.status === "RETURNED" ? (
        <div className="rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-900">
          <p className="font-semibold">会社から差し戻されました。内容を確かめて、もう一度提出してください。</p>
          {invoice.returnReason ? <p className="mt-1 whitespace-pre-wrap wrap-anywhere">理由：{invoice.returnReason}</p> : null}
          {invoice.messages.length > 0 ? (
            <div className="mt-2">
              <WorkReportThread messages={invoice.messages} viewer="STAFF" />
            </div>
          ) : null}
          <p className="mt-1 text-xs text-red-900/80" data-testid="staff-invoice-returned-help">
            勤務の行は、最新の業務報告から自動で入り直しています（会社が直した内容・付けた手当も入っています）。直すところが無ければ、そのまま「もう一度提出する」を押してください。
          </p>
        </div>
      ) : null}

      {canWithdraw ? (
        <div className="flex flex-col items-end gap-1">
          <button
            type="button"
            disabled={pending}
            onClick={() => setConfirmWithdraw(true)}
            className="text-xs text-muted underline hover:text-red-700 disabled:opacity-60"
          >
            この請求書を取り下げる
          </button>
          {withdrawError ? <p className="text-xs text-red-700">{withdrawError}</p> : null}
        </div>
      ) : null}
      {confirmWithdraw ? (
        <ConfirmDialog
          message="この請求書を取り下げますか？入っていた勤務は未請求に戻り、別の請求書に入れられます。"
          confirmLabel="取り下げる"
          pending={pending}
          onConfirm={withdraw}
          onCancel={() => setConfirmWithdraw(false)}
        />
      ) : null}

      {!isCompany && nextHref ? (
        <a
          href={nextHref}
          className="rounded-2xl border border-primary bg-white px-4 py-3 text-center text-sm font-semibold text-primary"
          data-testid="staff-invoice-next"
        >
          まだ請求していない勤務があります → 次の請求書を作る
        </a>
      ) : null}

      {editable && suggestedHref ? (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900" data-testid="staff-invoice-suggest-month">
          <p>
            {tm}月の勤務はありません。入っているのは前の月以前の勤務だけなので、{suggestedLabel}として{isCompany ? "作る" : "出す"}のが普通です。
          </p>
          <a href={suggestedHref} className="mt-2 inline-block rounded-lg bg-primary px-3 py-1.5 text-sm font-semibold text-white">
            {suggestedLabel}にする
          </a>
        </div>
      ) : null}

      {editable && invoice.earlierCount > 0 && !splitEarlier ? (
        <p className="rounded-2xl bg-sky-50 px-4 py-3 text-xs text-sky-900" data-testid="staff-invoice-earlier">
          前の月以前に請求していなかった勤務が{invoice.earlierCount}件あるので、この請求書に入れています（明細の日付で分かります）。
        </p>
      ) : null}

      {splitEarlier ? (
        <section className="rounded-2xl border border-sky-200 bg-sky-50/70 p-4 sm:p-5" data-testid="staff-invoice-earlier-box">
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-sky-900">前の月以前で、まだ請求していない勤務が{earlierShiftCount}件あります</h2>
            {earlierShiftIds.every((id) => !unchecked.has(id)) ? (
              <button
                type="button"
                onClick={() => setEarlierChecked(false)}
                className="rounded-md border border-sky-300 bg-white px-2 py-0.5 text-xs font-semibold text-sky-900"
              >
                全部外す
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setEarlierChecked(true)}
                className="rounded-md border border-sky-300 bg-white px-2 py-0.5 text-xs font-semibold text-sky-900"
              >
                全部入れる
              </button>
            )}
          </div>
          <p className="mb-2 text-xs text-sky-900/80">
            この請求書に入れる分に✅を付けてください。入れなかった勤務は未請求のまま残り、次の請求書でまた選べます。
          </p>
          {renderWorkLines(earlierLines)}
        </section>
      ) : null}


      {editable && invoice.pendingReportCount > 0 ? (
        <p className="rounded-2xl bg-background px-4 py-3 text-xs text-muted">
          この月に、まだ会社が承認していない業務報告が{invoice.pendingReportCount}件あります。承認されるまで請求書には入りません。
        </p>
      ) : null}

      <section className={card}>
        <h2 className="mb-2 text-sm font-semibold text-primary">
          {splitEarlier ? `${tm}月の勤務` : "勤務"}（承認済みで、まだ請求していない業務報告から自動で入ります）
        </h2>
        {invoice.workLines.length === 0 ? (
          <p className="text-sm text-muted">まだ請求していない承認済みの勤務はありません。</p>
        ) : (
          renderWorkLines(splitEarlier ? currentLines : invoice.workLines)
        )}
        {editable && invoice.workLines.length > 0 ? (
          <p className="mt-2 text-xs text-muted">✅を外した勤務はこの請求書に入らず、まだ請求していない分として次の請求書に入れられます。</p>
        ) : null}
        {isCompany ? null : <p className="mt-2 text-xs text-muted">金額は会社が決めた単価で計算されます。違っている時は、会社に連絡してください。</p>}
      </section>

      <section className={card}>
        <h2 className="mb-2 text-sm font-semibold text-primary">その他の項目</h2>
        {expenses.length === 0 && !editable ? <p className="text-sm text-muted">なし</p> : null}
        <ul className="divide-y divide-border/60 text-sm">
          {expenses.map((e, i) => (
            <li key={i}>
              <button
                type="button"
                disabled={!editable}
                onClick={() => {
                  const o = e.allowanceId ? itemOptions.find((x) => x.id === e.allowanceId) : undefined;
                  setItemForm(
                    o
                      ? { ...optionForm(o, i, String(e.quantity)), unitPrice: o.unitPrice != null ? String(o.unitPrice) : String(Math.abs(e.unitPrice)) }
                      : {
                          index: i,
                          label: e.label,
                          quantity: String(e.quantity),
                          unitPrice: String(Math.abs(e.unitPrice)),
                          minus: e.unitPrice < 0,
                          // しまわれた項目の行は、名前・単価を変えずに数量だけ直せる
                          allowanceId: e.allowanceId ?? null,
                          fixedPrice: Boolean(e.allowanceId),
                        },
                  );
                }}
                className="flex w-full items-center justify-between gap-3 py-2 text-left disabled:cursor-default"
              >
                <span className="min-w-0">
                  {e.label}
                  <span className="ml-2 text-xs text-muted">
                    {e.unitPrice < 0
                      ? e.quantity !== 1
                        ? `請求から引く・${e.quantity} × ${yen(-e.unitPrice)}`
                        : "請求から引く"
                      : `${e.quantity} × ${yen(e.unitPrice)}`}
                  </span>
                </span>
                <span className={`shrink-0 font-medium ${e.amount < 0 ? "text-red-700" : ""}`}>{yen(e.amount)}</span>
              </button>
            </li>
          ))}
        </ul>
        {editable && expenses.length < 20 ? (
          <button
            type="button"
            onClick={() => setItemForm(freeForm())}
            className="mt-2 rounded-lg border border-dashed border-primary/50 px-3 py-1.5 text-xs font-semibold text-primary"
          >
            ＋その他の項目を足す
          </button>
        ) : null}
        <p className="mt-2 text-xs text-muted">
          交通費などの実費の精算や、家賃控除など請求から引くものは、消費税・源泉徴収はかけずに計算します。手当など報酬にあたるものは、会社に相談してください。
        </p>
      </section>

      <section className={card}>
        <dl className="flex flex-col gap-1.5 text-sm">
          <div className="flex justify-between">
            <dt className="text-muted">報酬（勤務）</dt>
            <dd>{yen(totals.workSubtotal)}</dd>
          </div>
          {(isCompany && editable ? taxExclusive : invoice.taxExclusive) ? (
            <div className="flex justify-between">
              <dt className="text-muted">消費税（10%）</dt>
              <dd>{yen(totals.taxAmount)}</dd>
            </div>
          ) : null}
          {(isCompany && editable ? withholding : invoice.withholding) ? (
            <div className="flex justify-between">
              <dt className="text-muted">源泉徴収税</dt>
              <dd>−{yen(totals.withholdingAmount)}</dd>
            </div>
          ) : null}
          {totals.expensesTotal !== 0 ? (
            <div className="flex justify-between">
              <dt className="text-muted">その他の項目</dt>
              <dd>{yen(totals.expensesTotal)}</dd>
            </div>
          ) : null}
          <div className="mt-1 flex justify-between border-t border-border pt-2 text-base font-bold text-primary">
            <dt>ご請求金額</dt>
            <dd data-testid="staff-invoice-total">{yen(totals.total)}</dd>
          </div>
        </dl>
        {isCompany && editable ? (
          <div className="mt-3 flex flex-col gap-1.5 border-t border-border pt-3 text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={withholding} onChange={(e) => setWithholding(e.target.checked)} />
              源泉徴収する（報酬から引く）
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={taxExclusive} onChange={(e) => setTaxExclusive(e.target.checked)} />
              報酬に消費税（10%）を上乗せする
            </label>
            <p className="text-xs text-muted">このスタッフの設定として、次からの請求書にも使います。</p>
          </div>
        ) : (
          <p className="mt-2 text-xs text-muted">
            消費税は{invoice.taxExclusive ? "報酬に10%を上乗せ" : "報酬に含む"}、源泉徴収は{invoice.withholding ? "あり" : "なし"}です（会社の設定です）。
          </p>
        )}
      </section>

      <section className={card}>
        <h2 className="mb-2 text-sm font-semibold text-primary">請求する人</h2>
        {isCompany ? (
          <p className="mb-2 text-xs text-muted">名前・住所・登録番号は、スタッフが確認する時に直せます（振込先はスタッフの登録から入ります）。</p>
        ) : null}
        <div className="flex flex-col gap-2">
          <label className="text-xs text-muted">
            名前
            <input className={input} value={issuerName} disabled={!issuerEditable} onChange={(e) => setIssuerName(e.target.value)} />
          </label>
          <label className="text-xs text-muted">
            住所
            <input className={input} value={issuerAddress} disabled={!issuerEditable} onChange={(e) => setIssuerAddress(e.target.value)} />
          </label>
          <label className="text-xs text-muted">
            インボイスの登録番号（持っている人だけ。例：T1234567890123）
            <input
              className={input}
              value={registrationNumber}
              disabled={!issuerEditable}
              placeholder="無ければ空欄のまま"
              onChange={(e) => setRegistrationNumber(e.target.value)}
            />
          </label>
          <div className="text-xs text-muted">
            振込先
            <p className="mt-1 rounded-lg bg-background px-3 py-2 text-sm text-foreground">
              {bankFilled
                ? `${invoice.bank.bankName} ${invoice.bank.branchName ?? ""} ${invoice.bank.accountType ?? ""} ${invoice.bank.accountNumber} ${invoice.bank.accountHolderName ?? ""}`
                : "未登録"}
            </p>
            {issuerEditable ? (
              <Link href={`/staff/contracts/${companyId}`} className="mt-1 inline-block text-primary underline">
                振込先を{bankFilled ? "直す" : "登録する"}（契約書の画面）
              </Link>
            ) : null}
          </div>
          <label className="text-xs text-muted">
            備考（任意）
            <textarea className={input} rows={2} value={note} disabled={!editable} onChange={(e) => setNote(e.target.value)} />
          </label>
        </div>
      </section>

      {message ? (
        <p className={`rounded-xl px-4 py-2 text-sm ${message.ok ? "bg-emerald-50 text-emerald-900" : "bg-red-50 text-red-800"}`}>{message.text}</p>
      ) : null}

      {isCompany ? (
        editable ? (
          <div className="flex flex-col gap-2">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={pending}
                onClick={() => saveCompany(false)}
                className="rounded-lg border border-primary px-4 py-2.5 text-sm font-semibold text-primary disabled:opacity-60"
              >
                下書きを保存
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => setConfirmRequest(true)}
                className="rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-60"
                data-testid="company-invoice-request"
              >
                スタッフに確認を依頼
              </button>
            </div>
            {invoice.id ? (
              <button type="button" disabled={pending} onClick={() => setConfirmDelete(true)} className="self-end text-xs text-muted underline hover:text-red-700">
                この下書きを消す
              </button>
            ) : null}
          </div>
        ) : null
      ) : reviewing ? (
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={pending}
            onClick={() => setFixForm("")}
            className="rounded-lg border border-primary px-4 py-2.5 text-sm font-semibold text-primary disabled:opacity-60"
          >
            直してほしい
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={() => setConfirmIssue(true)}
            className="rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-60"
            data-testid="staff-invoice-issue"
          >
            この内容で発行する
          </button>
        </div>
      ) : editable ? (
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={pending}
              onClick={() => save(false)}
              className="rounded-lg border border-primary px-4 py-2.5 text-sm font-semibold text-primary disabled:opacity-60"
            >
              下書きを保存
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => save(true)}
              className="rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-60"
            >
              {invoice.status === "RETURNED" ? "もう一度提出する" : "提出する"}
            </button>
          </div>
        ) : null}
      {confirmRequest ? (
        <ConfirmDialog
          message={`${suggestedLabel ? `${tm}月の勤務はなく、前の月以前の勤務だけが入っています。${tm}月分のままでよければ進めてください。` : ""}この内容でスタッフに確認を依頼しますか？${requestCostNote ? `（${requestCostNote}）` : ""}スタッフが「この内容で発行する」を押すと、請求書になります。`}
          confirmLabel="確認を依頼する"
          pending={pending}
          onConfirm={() => saveCompany(true)}
          onCancel={() => setConfirmRequest(false)}
        />
      ) : null}
      {confirmDelete ? (
        <ConfirmDialog
          message="この下書きを消しますか？入っていた勤務は、また次の下書きに入ります。"
          confirmLabel="消す"
          pending={pending}
          onConfirm={() => companyAction("delete")}
          onCancel={() => setConfirmDelete(false)}
        />
      ) : null}
      {confirmIssue ? (
        <ConfirmDialog
          message={`この内容で${companyName}への請求書を発行しますか？発行すると直せません。`}
          confirmLabel="発行する"
          pending={pending}
          onConfirm={issue}
          onCancel={() => setConfirmIssue(false)}
        />
      ) : null}
      {fixForm !== null ? (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/30 p-4" onClick={() => setFixForm(null)}>
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-lg" onClick={(e) => e.stopPropagation()} data-testid="staff-invoice-fix-form">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="font-serif-jp text-lg font-bold text-primary">直してほしいところ</h3>
              <button type="button" onClick={() => setFixForm(null)} className="text-muted" aria-label="閉じる">
                ✕
              </button>
            </div>
            <textarea
              className={input}
              rows={4}
              value={fixForm}
              placeholder="例：11/15の交通費が入っていません"
              onChange={(e) => setFixForm(e.target.value)}
            />
            <button
              type="button"
              disabled={pending || !fixForm.trim()}
              onClick={askFix}
              className="mt-3 w-full rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-40"
            >
              会社に送る
            </button>
          </div>
        </div>
      ) : null}

      {invoice.id && invoice.status !== "DRAFT" && invoice.status !== "REQUESTED" ? (
        <PdfLink href={`/api/staff-invoices/${invoice.id}/pdf`} className="text-center text-sm font-semibold text-primary underline">
          請求書のPDFを見る
        </PdfLink>
      ) : null}
      {itemForm ? (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/30 p-4" onClick={() => setItemForm(null)}>
          <div className="max-h-popup w-full overflow-y-auto max-w-sm rounded-2xl bg-white p-5 shadow-lg" onClick={(e) => e.stopPropagation()} data-testid="staff-invoice-item-form">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="font-serif-jp text-lg font-bold text-primary">{itemForm.index === null ? "その他の項目を足す" : "その他の項目を直す"}</h3>
              <button type="button" onClick={() => setItemForm(null)} className="text-muted" aria-label="閉じる">
                ✕
              </button>
            </div>
            <div className="flex flex-col gap-2">
              {itemForm.index === null && itemOptions.length > 0 ? (
                <div className="flex flex-col gap-1" data-testid="staff-invoice-item-options">
                  <span className="text-xs text-muted">会社が決めた項目</span>
                  <div className="flex flex-wrap gap-1.5">
                    {itemOptions.map((o) => (
                      <button
                        key={o.id}
                        type="button"
                        aria-pressed={itemForm.allowanceId === o.id}
                        onClick={() => setItemForm(optionForm(o))}
                        className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                          itemForm.allowanceId === o.id ? "border-primary bg-primary text-primary-foreground" : "border-border bg-white text-primary"
                        }`}
                      >
                        {o.name}
                        {o.unitPrice != null ? <span className="ml-1 font-normal">{o.isDeduction ? "−" : ""}{yen(o.unitPrice)}</span> : null}
                      </button>
                    ))}
                    <button
                      type="button"
                      aria-pressed={itemForm.allowanceId === null}
                      onClick={() => setItemForm(freeForm())}
                      className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                        itemForm.allowanceId === null ? "border-primary bg-primary text-primary-foreground" : "border-dashed border-border bg-white text-muted"
                      }`}
                    >
                      自由に入力する
                    </button>
                  </div>
                </div>
              ) : null}
              {itemForm.allowanceId ? (
                <p className="rounded-lg bg-background px-3 py-2 text-sm font-semibold" data-testid="staff-invoice-item-fixed">
                  {itemForm.label}
                  <span className={`ml-2 text-xs font-normal ${itemForm.minus ? "text-red-700" : "text-muted"}`}>
                    {itemForm.minus ? "請求から引く" : "請求に足す"}
                  </span>
                </p>
              ) : (
              <>
              <div className="grid grid-cols-2 gap-1 rounded-lg bg-background p-1 text-sm" role="radiogroup" aria-label="足すか引くか">
                {[
                  { minus: false, label: "請求に足す" },
                  { minus: true, label: "請求から引く" },
                ].map((o) => (
                  <button
                    key={o.label}
                    type="button"
                    role="radio"
                    aria-checked={itemForm.minus === o.minus}
                    onClick={() => setItemForm({ ...itemForm, minus: o.minus, quantity: o.minus ? "1" : itemForm.quantity })}
                    className={`rounded-md px-2 py-1.5 font-semibold ${itemForm.minus === o.minus ? "bg-white text-primary shadow-sm" : "text-muted"}`}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
              <label className="text-xs text-muted">
                項目名
                <input
                  className={input}
                  placeholder={itemForm.minus ? "例：家賃控除（12月分）" : "例：交通費（10/5 電車）・備品代など"}
                  value={itemForm.label}
                  onChange={(e) => setItemForm({ ...itemForm, label: e.target.value })}
                />
              </label>
              </>
              )}
              <div className={itemForm.minus && !itemForm.allowanceId ? "" : "grid grid-cols-2 gap-2"}>
                <label className={`text-xs text-muted ${itemForm.minus && !itemForm.allowanceId ? "hidden" : ""}`}>
                  数量
                  <input
                    className={`${input} text-right`}
                    inputMode="decimal"
                    value={itemForm.quantity}
                    onChange={(e) => setItemForm({ ...itemForm, quantity: e.target.value.replace(/[^\d.]/g, "") })}
                  />
                </label>
                <label className="text-xs text-muted">
                  {itemForm.minus && !itemForm.allowanceId ? "引く金額（円）" : "単価（円）"}
                  <input
                    className={`${input} text-right`}
                    inputMode="numeric"
                    readOnly={itemForm.fixedPrice}
                    value={itemForm.unitPrice}
                    onChange={(e) => setItemForm({ ...itemForm, unitPrice: e.target.value.replace(/[^\d]/g, "") })}
                  />
                </label>
              </div>
              <p className="text-right text-sm">
                金額{" "}
                <span className={`font-semibold ${itemForm.minus ? "text-red-700" : "text-primary"}`}>
                  {yen((itemForm.minus ? -1 : 1) * Math.round((Number(itemForm.quantity) || 0) * (Number(itemForm.unitPrice) || 0)))}
                </span>
              </p>
            </div>
            <div className="mt-4 flex items-center justify-between gap-2">
              {itemForm.index !== null ? (
                <button
                  type="button"
                  onClick={() => {
                    setExpenses(expenses.filter((_, j) => j !== itemForm.index));
                    setItemForm(null);
                  }}
                  className="rounded-lg px-3 py-2 text-sm text-red-700"
                >
                  消す
                </button>
              ) : (
                <span />
              )}
              <button
                type="button"
                disabled={!formItem(itemForm)}
                onClick={() => {
                  const item = formItem(itemForm);
                  if (!item) return;
                  setExpenses(itemForm.index === null ? [...expenses, item] : expenses.map((x, j) => (j === itemForm.index ? item : x)));
                  setItemForm(null);
                }}
                className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-40"
              >
                {itemForm.index === null ? "追加する" : "直す"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
