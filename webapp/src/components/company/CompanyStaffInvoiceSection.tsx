"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { requestAllCompanyStaffInvoicesAction } from "@/app/company/payroll/actions";

export type CompanyStaffInvoiceRow = {
  staffUserId: string;
  staffName: string;
  // ISSUED＝この月の請求書はスタッフが発行済み（次の1枚はまだ作っていない）
  status: "DRAFT" | "REQUESTED" | "ISSUED" | null;
  fixRequested: boolean;
};

const CHIP = {
  none: { text: "未作成", className: "bg-gray-100 text-gray-600" },
  draft: { text: "下書き", className: "bg-accent/20 text-accent" },
  fix: { text: "直してほしい", className: "bg-red-100 text-red-800" },
  requested: { text: "スタッフの確認待ち", className: "bg-amber-100 text-amber-800" },
  issued: { text: "発行済み", className: "bg-emerald-100 text-emerald-800" },
};

// 給与/請求の画面の「業務委託の請求書」：業務委託のスタッフごとに、会社が請求書の下書きを作ってスタッフに確認を依頼する。
// スタッフが「この内容で発行する」を押した請求書は「発行履歴」に入る（この欄からは消える）。
export function CompanyStaffInvoiceSection({
  rows,
  targetMonth,
  costNote,
}: {
  rows: CompanyStaffInvoiceRow[];
  targetMonth: string;
  // まとめて依頼する時の説明（1人につき1件分使う など）
  costNote: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [confirmAll, setConfirmAll] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const waiting = rows.filter((r) => r.status === "DRAFT" || r.status === null);

  function requestAll() {
    setConfirmAll(false);
    setMessage(null);
    startTransition(async () => {
      const result = await requestAllCompanyStaffInvoicesAction(targetMonth);
      if (!result.ok) {
        setMessage({ ok: false, text: result.message });
        return;
      }
      const parts = [`${result.requested}人に確認を依頼しました ✓`];
      if (result.skipped > 0) parts.push(`入れる勤務が無い${result.skipped}人は飛ばしました。`);
      if (result.stoppedForTee) parts.push("Teeが足りなくなったので、途中で止めました。チャージしてからもう一度押してください。");
      setMessage({ ok: !result.stoppedForTee, text: parts.join("") });
      router.refresh();
    });
  }

  return (
    <section className="mt-10" data-testid="company-staff-invoices">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 font-serif-jp text-lg font-bold text-primary">
          業務委託の請求書
          <button
            type="button"
            onClick={() => setInfoOpen(true)}
            aria-label="業務委託の請求書の説明"
            className="flex h-5 w-5 items-center justify-center rounded-full border border-primary/40 text-xs font-bold text-primary"
          >
            i
          </button>
        </h2>
        {waiting.length > 0 ? (
          <button
            type="button"
            disabled={pending}
            onClick={() => setConfirmAll(true)}
            className="rounded-lg border border-primary px-3 py-1.5 text-xs font-semibold text-primary hover:bg-primary/5 disabled:opacity-60"
            data-testid="company-invoice-request-all"
          >
            まとめて確認を依頼
          </button>
        ) : null}
      </div>
      {message ? (
        <p className={`mb-2 rounded-xl px-4 py-2 text-sm ${message.ok ? "bg-emerald-50 text-emerald-900" : "bg-amber-50 text-amber-900"}`}>{message.text}</p>
      ) : null}
      {rows.length === 0 ? (
        <p className="text-sm text-muted">この月に作る請求書はありません。</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {rows.map((r) => {
            const chip = r.status === "REQUESTED" ? CHIP.requested : r.fixRequested ? CHIP.fix : r.status === "DRAFT" ? CHIP.draft : r.status === "ISSUED" ? CHIP.issued : CHIP.none;
            return (
              <li key={r.staffUserId}>
                <Link
                  href={`/company/payroll?month=${targetMonth}&contractorInvoice=${r.staffUserId}`}
                  className="flex items-center gap-2 rounded-lg border border-border bg-white/60 px-4 py-2.5 text-sm hover:bg-background"
                  data-testid="company-invoice-row"
                >
                  <span className="min-w-0 flex-1 truncate font-medium">{r.staffName}</span>
                  <span className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] ${chip.className}`}>{chip.text}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {confirmAll ? (
        <ConfirmDialog
          message={`確認を依頼していない${waiting.length}人に、まとめて確認を依頼しますか？下書きはその中身のまま、まだ作っていない人は自動で入る中身で依頼します（入れる勤務が無い人は飛ばします）。${costNote}`}
          confirmLabel="まとめて依頼する"
          pending={pending}
          onConfirm={requestAll}
          onCancel={() => setConfirmAll(false)}
        />
      ) : null}
      {infoOpen ? (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/30 p-4" onClick={() => setInfoOpen(false)}>
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-lg" onClick={(e) => e.stopPropagation()} data-testid="company-staff-invoices-info">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="font-serif-jp text-lg font-bold text-primary">業務委託の請求書</h3>
              <button type="button" onClick={() => setInfoOpen(false)} className="text-muted" aria-label="閉じる">
                ✕
              </button>
            </div>
            <div className="flex flex-col gap-2 text-sm">
              <p>業務委託のスタッフの請求書は、会社が下書きを作ってスタッフに確認を依頼します。</p>
              <p>承認済みの勤務・手当・キャンセル補償が自動で入ります。交通費などは「その他の項目」で足せます。</p>
              <p>スタッフが内容を確かめて「この内容で発行する」を押すと請求書になり、「発行履歴」に入ります。違うところがあれば、スタッフから「直してほしい」と返ってきます。</p>
              <p className="text-xs text-muted">確認を依頼する時に、1人につき1件分（プランの無料枠か1Tee）を使います。同じ月に2枚目を出す時や、支払明細を発行済みの人は無料です。</p>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
