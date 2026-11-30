"use client";

import { useEffect, useState, useTransition } from "react";
import { PdfLink } from "@/components/PdfLink";
import { formatQuantity } from "@/lib/quantityUnit";
import { getInvoicePreviewAction, setInvoiceLineOrderAction } from "@/app/company/invoices/actions";

type Preview = Awaited<ReturnType<typeof getInvoicePreviewAction>>;

// 「2026-10」→「2026年10月」（件名用。PDFと同じ）
function periodLabelJa(label: string) {
  const m = /^(\d{4})-(\d{2})$/.exec(label);
  return m ? `${m[1]}年${Number(m[2])}月` : label;
}

// 請求書の見本を、PDFと同じ見た目で画面に出す。下書きの間は明細の行を▲▼で並べ替えられ、押すたびに保存する
export function InvoicePreviewModal({ invoiceId, onClose }: { invoiceId: string; onClose: () => void }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [rows, setRows] = useState<Preview["rows"]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();

  useEffect(() => {
    let cancelled = false;
    getInvoicePreviewAction(invoiceId)
      .then((p) => {
        if (cancelled) return;
        setPreview(p);
        setRows(p.rows);
      })
      .catch(() => !cancelled && setError("見本を読み込めませんでした"));
    return () => {
      cancelled = true;
    };
  }, [invoiceId]);

  function move(index: number, delta: number) {
    const to = index + delta;
    if (to < 0 || to >= rows.length) return;
    const next = [...rows];
    [next[index], next[to]] = [next[to], next[index]];
    setRows(next);
    startSaving(async () => {
      try {
        await setInvoiceLineOrderAction(invoiceId, next.map((r) => r.orderKey));
      } catch {
        setError("順番を保存できませんでした。閉じて開き直してください");
      }
    });
  }

  const editable = preview?.editable ?? false;
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-black/40 p-2 sm:p-6" onClick={onClose}>
      <div role="dialog" aria-label="請求書の見本" className="w-full max-w-3xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-2 flex items-center justify-between rounded-xl bg-white px-4 py-2 text-sm shadow">
          <span className="text-muted">
            {editable ? "▲▼で明細の順番を変えられます（自動で保存・翌月にも引き継ぎ）" : "請求書の見本"}
            {saving ? <span className="ml-2 text-xs">保存中…</span> : null}
          </span>
          <button type="button" onClick={onClose} aria-label="閉じる" className="text-muted hover:text-primary">
            ✕
          </button>
        </div>
        {error ? (
          <p className="rounded-xl bg-white py-10 text-center text-sm text-red-600">{error}</p>
        ) : !preview ? (
          <p className="rounded-xl bg-white py-10 text-center text-sm text-muted">読み込み中…</p>
        ) : (
          <div className="relative overflow-hidden bg-white px-5 py-8 text-[13px] text-black shadow-lg sm:px-10" data-testid="invoice-preview">
            <div aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <span className="-rotate-12 text-6xl font-bold text-black/5">ーTeeRA見本ー</span>
            </div>
            <h2 className="mb-6 text-center text-2xl font-bold tracking-[0.3em]">請求書</h2>
            <div className="mb-4 flex flex-col gap-4 sm:flex-row sm:justify-between">
              <div>
                <p className="border-b border-black pb-1 text-lg font-bold">{preview.clientName} 御中</p>
                <p className="mt-2">件名：{periodLabelJa(preview.periodLabel)}分 ご請求</p>
                {preview.periodRangeLabel ? <p>対象期間：{preview.periodRangeLabel}</p> : null}
              </div>
              <div className="relative text-right text-xs leading-5">
                {preview.sealImageDataUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element -- data URLの電子印
                  <img src={preview.sealImageDataUrl} alt="" className="absolute -top-2 right-0 h-16 w-16" style={{ opacity: (preview.sealOpacity ?? 45) / 100 }} />
                ) : null}
                <p className="relative text-sm font-bold">{preview.issuingCompanyName}</p>
                {preview.issuingCompanyAddress ? <p className="relative">{preview.issuingCompanyAddress}</p> : null}
                {preview.issuingCompanyPhoneNumber ? <p className="relative">TEL: {preview.issuingCompanyPhoneNumber}</p> : null}
                <p className="relative">{preview.registered ? `登録番号: ${preview.invoiceRegistrationNumber}` : "登録なし（適格請求書発行事業者登録なし）"}</p>
              </div>
            </div>
            <div className="mb-3 text-xs">
              <p>発行日: {preview.issuedAt}</p>
              <p>支払期限: {preview.dueDate ?? "—"}</p>
            </div>
            <div className="mb-5 flex items-center justify-between border-2 border-black px-4 py-2">
              <span className="font-bold">ご請求金額（税込）</span>
              <span className="text-xl font-bold">{preview.total.toLocaleString()}円</span>
            </div>

            <table className="mb-4 w-full border-collapse text-xs">
              <thead>
                <tr className="bg-gray-100">
                  {editable ? <th className="w-14 border border-gray-300 px-1 py-1">順番</th> : null}
                  <th className="border border-gray-300 px-2 py-1 text-left">内容</th>
                  <th className="border border-gray-300 px-2 py-1 text-right">数量</th>
                  <th className="border border-gray-300 px-2 py-1 text-right">単価</th>
                  <th className="border border-gray-300 px-2 py-1 text-right">税率</th>
                  <th className="border border-gray-300 px-2 py-1 text-right">金額</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((l, i) => (
                  <tr key={l.orderKey} data-testid="invoice-preview-row">
                    {editable ? (
                      <td className="border border-gray-300 px-1 py-0.5 text-center whitespace-nowrap">
                        <button
                          type="button"
                          aria-label="上へ"
                          disabled={i === 0}
                          onClick={() => move(i, -1)}
                          className="rounded px-1.5 py-0.5 text-primary hover:bg-primary/10 disabled:opacity-20"
                        >
                          ▲
                        </button>
                        <button
                          type="button"
                          aria-label="下へ"
                          disabled={i === rows.length - 1}
                          onClick={() => move(i, 1)}
                          className="rounded px-1.5 py-0.5 text-primary hover:bg-primary/10 disabled:opacity-20"
                        >
                          ▼
                        </button>
                      </td>
                    ) : null}
                    <td className="border border-gray-300 px-2 py-1" data-testid="invoice-preview-description">
                      {l.staffName ? `${l.staffName} / ` : ""}
                      {l.description}
                    </td>
                    <td className="border border-gray-300 px-2 py-1 text-right">{formatQuantity(l.hours, null)}</td>
                    <td className="border border-gray-300 px-2 py-1 text-right">{l.rate.toLocaleString()}円</td>
                    <td className="border border-gray-300 px-2 py-1 text-right">{l.taxRatePercent === 0 ? "なし" : `${l.taxRatePercent}%`}</td>
                    <td className="border border-gray-300 px-2 py-1 text-right">{l.amount.toLocaleString()}円</td>
                  </tr>
                ))}
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={editable ? 6 : 5} className="border border-gray-300 px-2 py-4 text-center text-gray-500">
                      明細はまだありません
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>

            <div className="mb-5 ml-auto w-full max-w-xs text-xs">
              {preview.brackets.map((b) => (
                <div key={b.rate} className="flex justify-between border-b border-gray-200 py-1">
                  <span>
                    {b.rate === 0 ? "対象外" : `${b.rate}%対象`} 小計 {b.subtotal.toLocaleString()}円
                  </span>
                  <span>消費税 {b.tax.toLocaleString()}円</span>
                </div>
              ))}
              <div className="flex justify-between border-b border-gray-200 py-1">
                <span>小計</span>
                <span>{preview.subtotalAll.toLocaleString()}円</span>
              </div>
              <div className="flex justify-between border-b border-gray-200 py-1">
                <span>消費税合計</span>
                <span>{preview.taxAll.toLocaleString()}円</span>
              </div>
              <div className="flex justify-between py-1 text-sm font-bold">
                <span>合計金額</span>
                <span>{preview.total.toLocaleString()}円</span>
              </div>
            </div>

            {preview.bankName || preview.accountNumber || preview.accountHolderName ? (
              <div className="mb-4 text-xs">
                <p className="bg-gray-100 px-2 py-1 font-bold">お振込先</p>
                {preview.bankName || preview.branchName ? (
                  <p className="border-b border-gray-200 px-2 py-1">金融機関・支店名：{[preview.bankName, preview.branchName].filter(Boolean).join(" ")}</p>
                ) : null}
                {preview.accountNumber ? (
                  <p className="border-b border-gray-200 px-2 py-1">口座番号：{[preview.accountType, preview.accountNumber].filter(Boolean).join(" ")}</p>
                ) : null}
                {preview.accountHolderName ? <p className="border-b border-gray-200 px-2 py-1">口座名義：{preview.accountHolderName}</p> : null}
              </div>
            ) : null}
            {preview.note ? (
              <div className="text-xs">
                <p className="bg-gray-100 px-2 py-1 font-bold">備考</p>
                <p className="px-2 py-1 whitespace-pre-wrap">{preview.note}</p>
              </div>
            ) : null}
          </div>
        )}
        <div className="mt-2 rounded-xl bg-white px-4 py-3 text-center shadow">
          <PdfLink sample href={`/api/invoices/${invoiceId}/pdf`} className="text-sm font-semibold text-primary underline">
            PDFで見る（印刷用）
          </PdfLink>
        </div>
      </div>
    </div>
  );
}
