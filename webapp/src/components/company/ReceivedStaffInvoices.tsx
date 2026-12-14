"use client";

import Link from "next/link";
import { WorkReportThread, type WorkReportThreadMessage } from "@/components/WorkReportThread";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { PdfLink } from "@/components/PdfLink";
import { RateFixList, type RateFixItem } from "@/components/company/RateFixList";
import {
  openStaffInvoiceAction,
  reviewStaffInvoiceAction,
  unapproveStaffInvoiceAction,
  changeStaffInvoiceMonthAction,
  updateContractorSettingsAction,
  updateContractorShowWorkplaceAction,
  deleteReceivedStaffInvoiceAction,
} from "@/app/company/payroll/actions";
import { ConfirmDialog } from "@/components/ConfirmDialog";

// 削除できる請求書（前の仕組みでスタッフから届いたもの。承認済みは「承認を取り消す」で確認待ちに戻してから）
const DELETABLE = new Set(["SUBMITTED", "RETURNED", "WITHDRAWN"]);
const DELETE_MESSAGE =
  "この請求書を削除しますか？入っていた勤務は払っていない扱いに戻り、支払明細で作り直せます。スタッフには知らせません。開いた時に使ったTee・無料枠は戻りません。";

const STATUS_LABEL: Record<string, { text: string; className: string }> = {
  SUBMITTED: { text: "確認待ち", className: "bg-amber-100 text-amber-800" },
  RETURNED: { text: "差し戻し中", className: "bg-red-100 text-red-800" },
  APPROVED: { text: "承認済み", className: "bg-emerald-100 text-emerald-800" },
  WITHDRAWN: { text: "取り下げ", className: "bg-gray-100 text-gray-600" },
};

export type ReceivedInvoiceRow = {
  id: string;
  staffName: string;
  status: string;
  opened: boolean;
  freeToOpen: boolean;
  // 同じ月の何枚目か（週払いなど）と、対象期間（前月以前の分を含む・◯日まで の時）
  sequence?: number;
  periodRangeLabel?: string | null;
};

// 一覧：中身（金額）は開くまで出さない。開く時に「1件分使います」と確かめる
export function ReceivedStaffInvoiceList({
  rows,
  targetMonth,
  quota,
}: {
  rows: ReceivedInvoiceRow[];
  targetMonth: string;
  quota: { remaining: number; unlimited: boolean; quota: number };
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [m] = [Number(targetMonth.slice(5, 7))];
  const [infoOpen, setInfoOpen] = useState(false);
  const [deleting, setDeleting] = useState<ReceivedInvoiceRow | null>(null);

  function remove(row: ReceivedInvoiceRow) {
    setDeleting(null);
    setError(null);
    startTransition(async () => {
      const result = await deleteReceivedStaffInvoiceAction(row.id);
      if (!result.ok) setError(result.message);
      router.refresh();
    });
  }

  function open(row: ReceivedInvoiceRow) {
    setError(null);
    const href = `/company/payroll?month=${targetMonth}&staffInvoice=${row.id}`;
    if (row.opened) {
      router.push(href);
      return;
    }
    const cost = row.freeToOpen
      ? "この月の支払明細を発行済みなので、無料で開けます。"
      : quota.unlimited
        ? "開くと、今のプランの発行枠を1件使います（無制限）。"
        : quota.quota > 0 && quota.remaining > 0
          ? `開くと、${m}月分の無料枠を1件使います（残り${quota.remaining}件）。`
          : "開くと1Teeを使います（無料枠を使い切っています）。";
    if (!confirm(`${row.staffName}さんの請求書を開きます。\n${cost}\n同じ人の同じ月の分は、直して再提出されても追加はかかりません。`)) return;
    startTransition(async () => {
      const result = await openStaffInvoiceAction(row.id);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      router.push(href);
    });
  }

  return (
    <section className="mt-10" data-testid="received-staff-invoices">
      {/* スマホでは見出しが1行に収まらないので、意味の切れ目（「業務委託のスタッフから」「届いた請求書」）で折り返す */}
      <div className="mb-3 flex items-start gap-1.5">
        <h2 className="font-serif-jp text-base font-bold leading-snug text-primary sm:text-lg">
          <span className="inline-block">業務委託のスタッフから</span>
          <span className="inline-block">届いた請求書</span>
        </h2>
        {/* 説明は「ⓘ」を押した時だけ出す（一覧の上に長い文が並ばないように） */}
        <button
          type="button"
          aria-label="説明を見る"
          onClick={() => setInfoOpen(true)}
          className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-muted text-[11px] font-bold text-muted sm:mt-1"
        >
          i
        </button>
      </div>
      {infoOpen ? (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/30 p-4" onClick={() => setInfoOpen(false)}>
          <div
            role="dialog"
            aria-label="業務委託のスタッフから届いた請求書について"
            className="max-h-popup w-full overflow-y-auto max-w-sm rounded-2xl bg-white p-5 shadow-lg"
            onClick={(e) => e.stopPropagation()}
            data-testid="received-staff-invoices-info"
          >
            <div className="mb-3 flex items-start justify-between gap-3">
              <h3 className="font-serif-jp text-base font-bold text-primary">業務委託のスタッフから届いた請求書</h3>
              <button type="button" onClick={() => setInfoOpen(false)} className="text-muted" aria-label="閉じる">
                ✕
              </button>
            </div>
            <ul className="list-disc space-y-1.5 pl-5 text-sm text-foreground">
              <li>承認するまでここに出て、承認すると「発行履歴」に移ります。</li>
              <li>開くと1件分（プランの無料枠か1Tee）を使います。</li>
              <li>同じ人の同じ月は1回だけです。その月の支払明細を発行済みなら無料です。</li>
              <li>直したい時は削除して、支払明細で作り直してスタッフに確認を依頼してください。</li>
            </ul>
            <button
              type="button"
              onClick={() => setInfoOpen(false)}
              className="mt-4 w-full rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
            >
              閉じる
            </button>
          </div>
        </div>
      ) : null}
      {error ? (
        <p className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
          {error}{" "}
          <Link href="/company/wallet" className="underline">
            チャージする
          </Link>
        </p>
      ) : null}
      {rows.length === 0 ? <p className="text-sm text-muted">まだ届いていません。</p> : null}
      <ul className="flex flex-col gap-1">
        {rows.map((r) => {
          const st = STATUS_LABEL[r.status];
          return (
            <li key={r.id} className="flex items-center gap-1">
              <button
                type="button"
                disabled={pending}
                onClick={() => open(r)}
                aria-label={`${r.staffName}さんの請求書${r.sequence && r.sequence > 1 ? `（${r.sequence}枚目）` : ""}を${r.opened ? "見る" : "開く"}`}
                className="flex w-full items-center gap-3 rounded-lg border border-border bg-white/60 px-4 py-2.5 text-left text-sm hover:bg-background disabled:opacity-60"
                data-testid="received-staff-invoice-row"
              >
                {/* 1行目：名前（折り返さない）と状態、2行目：対象期間。カード全体を押すと開く */}
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="min-w-0 truncate whitespace-nowrap font-medium">
                      {r.staffName}
                      {r.sequence && r.sequence > 1 ? `（${r.sequence}枚目）` : ""}
                    </span>
                    <span className="ml-auto flex shrink-0 items-center gap-1">
                      {!r.opened ? <span className="whitespace-nowrap rounded-full bg-primary/10 px-2 py-0.5 text-xs text-primary">未開封</span> : null}
                      {st ? <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs ${st.className}`}>{st.text}</span> : null}
                    </span>
                  </span>
                  {r.periodRangeLabel ? <span className="mt-0.5 block text-xs text-muted">{r.periodRangeLabel}</span> : null}
                </span>
                <span aria-hidden className="shrink-0 text-lg leading-none text-muted">›</span>
              </button>
              {/* 一覧からも削除できる（開かずに消せばTeeも使わない） */}
              {DELETABLE.has(r.status) ? (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => setDeleting(r)}
                  className="shrink-0 rounded-lg px-2 py-2 text-xs text-red-700 hover:bg-red-50 disabled:opacity-60"
                  data-testid="received-staff-invoice-delete"
                >
                  削除
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {deleting ? (
        <ConfirmDialog
          message={`${deleting.staffName}さんの請求書を削除します。${deleting.opened ? DELETE_MESSAGE : DELETE_MESSAGE.replace("開いた時に使ったTee・無料枠は戻りません。", "")}`}
          confirmLabel="削除する"
          pending={pending}
          onConfirm={() => remove(deleting)}
          onCancel={() => setDeleting(null)}
        />
      ) : null}
    </section>
  );
}

export type ReceivedInvoiceDetail = {
  id: string;
  staffName: string;
  targetMonth: string;
  status: string;
  submittedAt: string;
  periodRangeLabel: string | null;
  lines: { shiftId: string; label: string; isDaily: boolean; isAllowance?: boolean; hours: number; rate: number; amount: number }[];
  showWorkplace: boolean;
  expenses: { label: string; quantity: number; unitPrice: number; amount: number; allowanceId?: string }[];
  note: string | null;
  issuerName: string | null;
  issuerAddress: string | null;
  registrationNumber: string | null;
  bankLine: string | null;
  withholding: boolean;
  taxExclusive: boolean;
  workSubtotal: number;
  taxAmount: number;
  withholdingAmount: number;
  expensesTotal: number;
  total: number;
  returnReason: string | null;
  // 差し戻しのやりとり（差し戻し・出し直し）
  messages: WorkReportThreadMessage[];
  staffUserId: string;
  // 今の単価で計算し直すと金額が変わる勤務（提出した時の金額 → 今の単価の金額）
  rateChanged: { shiftId: string; date: string; before: number; after: number }[];
  // 単価が決まらず基本給で計算している勤務
  rateUnresolved: RateFixItem[];
};

const yen = (n: number) => `${n.toLocaleString()}円`;

export function ReceivedStaffInvoiceView({ invoice }: { invoice: ReceivedInvoiceDetail }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [y, m] = invoice.targetMonth.split("-").map(Number);
  const st = STATUS_LABEL[invoice.status];
  const reviewable = invoice.status === "SUBMITTED";
  const deletable = DELETABLE.has(invoice.status);

  function approve() {
    setMessage(null);
    if (!confirm(`${invoice.staffName}さんの${m}月分の請求書（${yen(invoice.total)}）を承認します。よろしいですか？`)) return;
    startTransition(async () => {
      const result = await reviewStaffInvoiceAction(invoice.id, "approve");
      if (!result.ok) {
        setMessage({ ok: false, text: result.message });
        return;
      }
      setMessage({ ok: true, text: "承認しました ✓ スタッフに知らせました。" });
      router.refresh();
    });
  }

  function remove() {
    setConfirmDelete(false);
    setMessage(null);
    startTransition(async () => {
      const result = await deleteReceivedStaffInvoiceAction(invoice.id);
      if (!result.ok) {
        setMessage({ ok: false, text: result.message });
        return;
      }
      router.push(`/company/payroll?month=${result.targetMonth}`);
    });
  }

  function unapprove() {
    setMessage(null);
    if (!confirm(`${invoice.staffName}さんの${m}月分の請求書の承認を取り消して、「確認待ち」に戻します。スタッフには知らせません。よろしいですか？`)) return;
    startTransition(async () => {
      const result = await unapproveStaffInvoiceAction(invoice.id);
      if (!result.ok) {
        setMessage({ ok: false, text: result.message });
        return;
      }
      setMessage({ ok: true, text: "承認を取り消しました。もう一度承認するか、削除して支払明細で作り直してください。" });
      router.refresh();
    });
  }

  const [monthEdit, setMonthEdit] = useState<string | null>(null);
  function changeMonth() {
    if (!monthEdit || monthEdit === invoice.targetMonth) return setMonthEdit(null);
    const [ny, nm] = monthEdit.split("-").map(Number);
    if (!confirm(`${invoice.staffName}さんの請求書を${ny}年${nm}月分に変えます。金額はそのままで、スタッフに知らせます。よろしいですか？`)) return;
    setMessage(null);
    startTransition(async () => {
      const result = await changeStaffInvoiceMonthAction(invoice.id, monthEdit);
      if (!result.ok) {
        setMessage({ ok: false, text: result.message });
        return;
      }
      setMonthEdit(null);
      router.push(`/company/payroll?month=${result.targetMonth}&staffInvoice=${invoice.id}`);
    });
  }

  function changeSettings(next: { withholding: boolean; taxExclusive: boolean }) {
    startTransition(async () => {
      await updateContractorSettingsAction(invoice.id, next.withholding, next.taxExclusive);
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-4" data-testid="received-staff-invoice">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-serif-jp text-lg font-bold text-primary">
          {invoice.staffName}さんの請求書（{y}年{m}月分）
        </h2>
        {st ? <span className={`rounded-full px-2 py-0.5 text-xs ${st.className}`}>{st.text}</span> : null}
      </div>
      <p className="text-xs text-muted">
        提出日 {invoice.submittedAt}
        {invoice.periodRangeLabel ? `　対象期間：${invoice.periodRangeLabel}` : ""}
        {monthEdit === null ? (
          <button type="button" onClick={() => setMonthEdit(invoice.targetMonth)} className="ml-2 font-semibold text-primary underline">
            対象月を変える
          </button>
        ) : null}
      </p>
      {monthEdit !== null ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-background px-3 py-2 text-sm">
          <label className="flex items-center gap-2">
            <span className="text-xs text-muted">対象月</span>
            <input
              type="month"
              aria-label="請求書の対象月"
              value={monthEdit}
              onChange={(e) => setMonthEdit(e.target.value)}
              className="rounded-lg border border-border bg-white px-2 py-1 text-sm"
            />
          </label>
          <button type="button" disabled={pending} onClick={changeMonth} className="rounded-lg bg-primary px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-60">
            変える
          </button>
          <button type="button" onClick={() => setMonthEdit(null)} className="text-xs text-muted underline">
            やめる
          </button>
          <span className="w-full text-[11px] text-muted">金額や勤務の行はそのままで、どの月の請求書かだけを変えます。スタッフに知らせます。</span>
        </div>
      ) : null}
      {invoice.status === "RETURNED" && invoice.returnReason ? (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">差し戻した理由：{invoice.returnReason}（直す時は、この請求書を削除して支払明細で作り直してください）</p>
      ) : null}
      {invoice.messages.length > 0 ? <WorkReportThread messages={invoice.messages} viewer="COMPANY" defaultOpen={invoice.status === "SUBMITTED"} /> : null}

      {invoice.rateUnresolved.length > 0 ? (
        <section className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900" data-testid="received-invoice-unresolved">
          <p className="mb-2 font-semibold">業務内容の単価が決まらず、基本給で計算している勤務があります</p>
          <RateFixList kind="staff" items={invoice.rateUnresolved} staffUserId={invoice.staffUserId} />
          <p className="mt-2 text-xs">単価を直したら、この請求書を削除して支払明細で作り直すと、直した単価で計算されます。</p>
        </section>
      ) : null}
      {invoice.rateChanged.length > 0 ? (
        <section className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900" data-testid="received-invoice-rate-changed">
          <p className="font-semibold">今の単価で計算すると、金額が変わる勤務があります</p>
          <ul className="mt-1 text-xs">
            {invoice.rateChanged.map((c) => (
              <li key={c.shiftId}>
                {Number(c.date.slice(5, 7))}/{Number(c.date.slice(8, 10))}：{yen(c.before)} → {yen(c.after)}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs">請求書の金額は、スタッフが出した時の単価のままです。削除して支払明細で作り直すと、今の単価で計算し直されます。</p>
        </section>
      ) : null}

      <section className="rounded-2xl border border-border bg-white/60 p-4">
        <ul className="divide-y divide-border/60 text-sm">
          {invoice.lines.map((l) => (
            <li key={`${l.shiftId}-${l.label}`} className="flex justify-between gap-3 py-1.5" data-testid="received-invoice-line">
              <span>
                {l.label}
                {l.isAllowance ? null : (
                  <span className="ml-2 text-xs text-muted">
                    {l.isDaily ? 1 : Math.round(l.hours * 100) / 100} × {yen(l.rate)}
                  </span>
                )}
              </span>
              <span className="shrink-0">{yen(l.amount)}</span>
            </li>
          ))}
          {invoice.expenses.map((e, i) => (
            <li key={`e${i}`} className="flex justify-between gap-3 py-1.5">
              <span>
                {e.label}
                <span className="ml-2 text-xs text-muted">
                  {e.unitPrice < 0
                    ? e.quantity !== 1
                      ? `${e.quantity} × ${yen(-e.unitPrice)}（請求から引く）`
                      : "（請求から引く）"
                    : `${e.quantity} × ${yen(e.unitPrice)}（その他の項目）`}
                </span>
                {e.allowanceId ? <span className="ml-1 rounded bg-sky-50 px-1 text-[10px] text-sky-700">設定の項目</span> : null}
              </span>
              <span className={`shrink-0 ${e.amount < 0 ? "text-red-700" : ""}`}>{yen(e.amount)}</span>
            </li>
          ))}
        </ul>
        <dl className="mt-3 flex flex-col gap-1 border-t border-border pt-3 text-sm">
          <div className="flex justify-between">
            <dt className="text-muted">報酬（{invoice.taxExclusive ? "税抜" : "税込"}）</dt>
            <dd>{yen(invoice.workSubtotal)}</dd>
          </div>
          {invoice.taxExclusive ? (
            <div className="flex justify-between">
              <dt className="text-muted">消費税（10%）</dt>
              <dd>{yen(invoice.taxAmount)}</dd>
            </div>
          ) : null}
          {invoice.withholding ? (
            <div className="flex justify-between">
              <dt className="text-muted">源泉徴収税</dt>
              <dd>−{yen(invoice.withholdingAmount)}</dd>
            </div>
          ) : null}
          {invoice.expensesTotal !== 0 ? (
            <div className="flex justify-between">
              <dt className="text-muted">その他の項目</dt>
              <dd>{yen(invoice.expensesTotal)}</dd>
            </div>
          ) : null}
          <div className="flex justify-between text-base font-bold text-primary">
            <dt>請求金額（振り込む金額）</dt>
            <dd data-testid="received-invoice-total">{yen(invoice.total)}</dd>
          </div>
        </dl>
      </section>

      <section className="rounded-2xl border border-border bg-white/60 p-4 text-sm">
        <p className="mb-1">
          <span className="text-muted">請求者：</span>
          {invoice.issuerName}
          {invoice.issuerAddress ? `（${invoice.issuerAddress}）` : ""}
        </p>
        <p className="mb-1">
          <span className="text-muted">登録番号：</span>
          {invoice.registrationNumber ?? "なし"}
        </p>
        <p className="mb-1">
          <span className="text-muted">振込先：</span>
          {invoice.bankLine ?? "未登録"}
        </p>
        {invoice.note ? (
          <p className="whitespace-pre-wrap wrap-anywhere">
            <span className="text-muted">備考：</span>
            {invoice.note}
          </p>
        ) : null}
      </section>

      {invoice.status === "APPROVED" ? (
        <section className="rounded-2xl border border-border bg-white/60 p-4 text-sm" data-testid="received-invoice-settings-readonly">
          <h3 className="mb-2 font-semibold text-primary">この請求書の扱い</h3>
          <ul className="flex flex-col gap-1 text-sm">
            <li>源泉徴収：{invoice.withholding ? "する" : "しない"}</li>
            <li>消費税：{invoice.taxExclusive ? "報酬に10%を上乗せ" : "報酬は税込"}</li>
            <li>明細の書き方：{invoice.showWorkplace ? "勤務先と業務内容" : "業務内容だけ"}</li>
          </ul>
          <p className="mt-2 text-xs text-muted">承認済みなので変えられません。変える時は、下の「承認を取り消す」で確認待ちに戻してください。</p>
        </section>
      ) : (
        <section className="rounded-2xl border border-border bg-white/60 p-4 text-sm">
          <h3 className="mb-2 font-semibold text-primary">この人の請求書の扱い（会社が決めます）</h3>
          <label className="mb-1.5 flex items-center gap-2">
            <input
              type="checkbox"
              checked={invoice.withholding}
              disabled={pending}
              onChange={(e) => changeSettings({ withholding: e.target.checked, taxExclusive: invoice.taxExclusive })}
            />
            源泉徴収する（報酬の10.21%、100万円を超える部分は20.42%）
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={invoice.taxExclusive}
              disabled={pending}
              onChange={(e) => changeSettings({ withholding: invoice.withholding, taxExclusive: e.target.checked })}
            />
            報酬に消費税（10%）を上乗せする（外すと、報酬は税込とみなします）
          </label>
          <p className="mb-1 mt-3 text-xs text-muted">明細の書き方（画面とPDF）</p>
          <div role="radiogroup" aria-label="明細の書き方" className="flex gap-2">
            {[
              { value: true, label: "勤務先と業務内容" },
              { value: false, label: "業務内容だけ" },
            ].map((o) => {
              const selected = invoice.showWorkplace === o.value;
              return (
                <button
                  key={o.label}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={pending}
                  onClick={() =>
                    startTransition(async () => {
                      await updateContractorShowWorkplaceAction(invoice.id, o.value);
                      router.refresh();
                    })
                  }
                  className={`flex-1 rounded-lg border px-3 py-2 text-sm font-semibold disabled:opacity-60 ${
                    selected ? "border-primary bg-primary text-primary-foreground" : "border-border bg-white text-foreground"
                  }`}
                >
                  {o.label}
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-xs text-muted">
            変えると、確認待ちの請求書の金額も計算し直し、次からの請求書にも使います。「その他の項目」（交通費など）は実費の精算として、消費税・源泉徴収をかけずに計算しています。どの報酬が源泉徴収の対象になるかは、税理士などに確認してください。
          </p>
        </section>
      )}

      {message ? (
        <p className={`rounded-lg px-3 py-2 text-sm ${message.ok ? "bg-emerald-50 text-emerald-900" : "bg-red-50 text-red-800"}`}>{message.text}</p>
      ) : null}

      {reviewable || deletable ? (
        <div className="grid grid-cols-2 gap-2">
          {deletable ? (
            <button
              type="button"
              disabled={pending}
              onClick={() => setConfirmDelete(true)}
              className="rounded-lg border border-red-700 px-4 py-2 text-sm font-semibold text-red-700 disabled:opacity-60"
            >
              削除する
            </button>
          ) : null}
          {reviewable ? (
            <button
              type="button"
              disabled={pending}
              onClick={approve}
              className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
            >
              承認する
            </button>
          ) : null}
        </div>
      ) : null}
      {confirmDelete ? (
        <ConfirmDialog message={DELETE_MESSAGE} confirmLabel="削除する" pending={pending} onConfirm={remove} onCancel={() => setConfirmDelete(false)} />
      ) : null}

      {invoice.status === "APPROVED" ? (
        <button
          type="button"
          disabled={pending}
          onClick={unapprove}
          className="self-start rounded-lg border border-primary bg-white px-4 py-2 text-sm font-semibold text-primary hover:bg-primary/10 disabled:opacity-60"
        >
          承認を取り消す
        </button>
      ) : null}

      <PdfLink href={`/api/staff-invoices/${invoice.id}/pdf`} className="text-sm font-semibold text-primary underline">
        請求書のPDFを見る
      </PdfLink>
    </div>
  );
}
