"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { loadStripe } from "@stripe/stripe-js";
import { EmbeddedCheckoutProvider, EmbeddedCheckout } from "@stripe/react-stripe-js";
import { createCheckoutSessionAction } from "@/app/company/wallet/actions";
import { createSubscriptionCheckoutSessionAction, setPlanCancellationAction } from "@/app/company/settings/subscriptionActions";

// checkout.stripe.comへ遷移させず、ページ内にStripeのカード入力フォームを
// 埋め込むための読み込み（1回だけ行えばよいのでモジュールスコープに置く）。
// 公開可能キーは秘密鍵と違いクライアントに出ても問題ない種類のもの。
const stripePromise = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
  ? loadStripe(process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY)
  : null;

type LedgerEntry = { id: string; label: string; amount: number | null; balanceAfter: number | null; createdAt: string };
type PlanTier = "FREE" | "STANDARD" | "BUSINESS" | "PRO" | "ENTERPRISE";

const PLAN_LABEL: Record<PlanTier, string> = {
  FREE: "無料",
  STANDARD: "スタンダード",
  BUSINESS: "ビジネス",
  PRO: "プロ",
  ENTERPRISE: "エンタープライズ",
};

// プランの内容は「閲覧」と「PDF発行」の2行に分けて表示する（スマホでも読みやすく）
const PLAN_INFO: Record<PlanTier, { yen: number; quota: number; detail: [string, string] }> = {
  FREE: { yen: 0, quota: 0, detail: ["閲覧：直近3ヶ月まで", "PDF発行：1件 1 Tee"] },
  STANDARD: { yen: 3980, quota: 30, detail: ["閲覧：無制限", "PDF発行：月30件まで無料"] },
  BUSINESS: { yen: 7980, quota: 100, detail: ["閲覧：無制限", "PDF発行：月100件まで無料"] },
  PRO: { yen: 19800, quota: 500, detail: ["閲覧：無制限", "PDF発行：月500件まで無料"] },
  ENTERPRISE: { yen: 39800, quota: 0, detail: ["閲覧：無制限", "PDF発行：無制限"] },
};

function PlanDetail({ tier, className }: { tier: PlanTier; className: string }) {
  return (
    <ul className={className}>
      {PLAN_INFO[tier].detail.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

export function WalletView({
  teeBalance,
  yenPerUnit,
  stripeConfigured,
  planTier,
  planCancel = null,
  canManagePlan = false,
  ledgerEntries,
}: {
  teeBalance: number;
  yenPerUnit: number;
  stripeConfigured: boolean;
  planTier: PlanTier;
  // 今の有料プランの契約（無料プランに戻す予約をしているか・今の期間の終わり）
  planCancel?: { cancelAtPeriodEnd: boolean; currentPeriodEnd: string | null } | null;
  canManagePlan?: boolean;
  ledgerEntries: LedgerEntry[];
}) {
  const router = useRouter();
  const [modal, setModal] = useState<"charge" | "plan" | null>(null);
  const [usageOpen, setUsageOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [teeAmount, setTeeAmount] = useState(100);
  const [pending, startTransition] = useTransition();
  const [chargeClientSecret, setChargeClientSecret] = useState<string | null>(null);
  const [chargeError, setChargeError] = useState<string | null>(null);
  const [planClientSecret, setPlanClientSecret] = useState<string | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [confirmFree, setConfirmFree] = useState(false);
  const periodEndLabel = planCancel?.currentPeriodEnd
    ? new Date(planCancel.currentPeriodEnd).toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo", month: "long", day: "numeric" })
    : null;

  function setCancellation(cancel: boolean) {
    setPlanError(null);
    startTransition(async () => {
      const result = await setPlanCancellationAction(cancel);
      if (!result.ok) {
        setPlanError(result.message);
        return;
      }
      setConfirmFree(false);
      closeModal();
      router.refresh();
    });
  }

  function closeModal() {
    setModal(null);
    setChargeClientSecret(null);
    setChargeError(null);
    setPlanClientSecret(null);
    setPlanError(null);
    setConfirmFree(false);
  }

  // Webhook経由でTee付与・プラン切替が反映されるまで若干のタイムラグが
  // あるため、完了直後と少し待った後の2回refreshして取りこぼしを減らす。
  function handleCheckoutComplete() {
    closeModal();
    router.refresh();
    setTimeout(() => router.refresh(), 2000);
  }

  return (
    <div className="flex flex-col gap-6">
      <section className="relative overflow-hidden rounded-3xl bg-primary text-primary-foreground shadow-lg">
        <div className="pointer-events-none absolute -right-10 -top-10 h-40 w-40 rounded-full bg-accent/20" />
        <div className="pointer-events-none absolute -bottom-16 -left-16 h-48 w-48 rounded-full bg-white/5" />

        <div className="relative px-8 pb-7 pt-8 text-center">
          <div className="mx-auto mb-3 flex h-16 w-16 items-center justify-center rounded-full bg-accent font-serif-jp text-2xl font-bold text-primary shadow-md ring-4 ring-white/10">
            T
          </div>
          <p className="text-xs uppercase tracking-widest text-primary-foreground/60">現在の残高</p>
          <p className="mt-1 font-serif-jp text-5xl font-bold">
            {teeBalance.toLocaleString()}
            <span className="ml-2 text-xl font-normal text-primary-foreground/70">Tee</span>
          </p>
          <button
            type="button"
            onClick={() => setModal("charge")}
            className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-white/35 bg-white/10 px-5 py-2 text-sm font-semibold"
          >
            <svg viewBox="0 0 20 20" fill="none" className="h-3.5 w-3.5">
              <path d="M10 4v12M4 10h12" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
            チャージする
          </button>
        </div>

        <div className="relative mx-8 border-t border-white/15" />

        <div className="relative flex items-center justify-between gap-4 px-8 pb-7 pt-5 text-left">
          <div>
            <p className="text-[10px] uppercase tracking-widest text-primary-foreground/55">現在のプラン</p>
            <p className="mt-0.5 font-serif-jp text-base font-bold">{PLAN_LABEL[planTier]}プラン</p>
            <PlanDetail tier={planTier} className="mt-1 space-y-0.5 text-xs text-primary-foreground/70" />
            {planCancel?.cancelAtPeriodEnd ? (
              <p className="mt-1.5 text-xs text-accent" data-testid="plan-cancel-scheduled">
                {periodEndLabel ? `${periodEndLabel}に` : "今の期間の終わりに"}無料プランに戻ります。
                {canManagePlan ? (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => setCancellation(false)}
                    className="ml-1 underline disabled:opacity-60"
                  >
                    取り消す
                  </button>
                ) : null}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={() => setModal("plan")}
            className="shrink-0 rounded-lg border border-white/35 px-4 py-2 text-xs font-semibold whitespace-nowrap"
          >
            プランを選ぶ
          </button>
        </div>
      </section>

      <section className="overflow-hidden rounded-2xl border border-border bg-white/60">
        <button
          type="button"
          onClick={() => setUsageOpen((v) => !v)}
          className="flex w-full items-center justify-between px-5 py-4 text-left"
        >
          <span className="font-serif-jp text-sm font-bold text-primary">Teeの使いみち</span>
          <svg
            viewBox="0 0 20 20"
            fill="none"
            className={`h-4 w-4 text-muted transition-transform ${usageOpen ? "rotate-180" : ""}`}
          >
            <path d="M5 7.5l5 5 5-5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        {usageOpen ? (
          <div className="border-t border-border">
            <UsageRow
              label="給与明細の発行"
              detail="1件 1 Tee"
              icon={
                <>
                  <path d="M5 3h7l3 3v11a1 1 0 01-1 1H5a1 1 0 01-1-1V4a1 1 0 011-1z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
                  <path d="M7 9h6M7 12h6M7 15h3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                </>
              }
            />
            <UsageRow
              label="請求書の発行"
              detail="1件 1 Tee"
              icon={
                <>
                  <path d="M5 2.5h10v15l-2-1.3-1.5 1.3-1.5-1.3-1.5 1.3L7 16.2l-2 1.3v-15z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
                  <path d="M7.5 6.5h5M7.5 9.5h5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                </>
              }
            />
            <UsageRow
              last
              label="チームを増やす"
              note="最初の1チームは無料"
              detail="1チーム 10 Tee"
              icon={
                <>
                  <path d="M7 9a2.5 2.5 0 100-5 2.5 2.5 0 000 5z" stroke="currentColor" strokeWidth="1.4" />
                  <path d="M13 9a2.5 2.5 0 100-5 2.5 2.5 0 000 5z" stroke="currentColor" strokeWidth="1.4" />
                  <path d="M2.5 16c.5-3 2.5-4.5 4.5-4.5S11 13 11.5 16" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                  <path d="M8.5 16c.5-3 2.5-4.5 4.5-4.5s4 1.5 4.5 4.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                </>
              }
            />
          </div>
        ) : null}

        <button
          type="button"
          onClick={() => setHistoryOpen((v) => !v)}
          className="flex w-full items-center justify-between border-t border-border px-5 py-4 text-left"
        >
          <span className="font-serif-jp text-sm font-bold text-primary">購入履歴・利用履歴</span>
          <svg
            viewBox="0 0 20 20"
            fill="none"
            className={`h-4 w-4 text-muted transition-transform ${historyOpen ? "rotate-180" : ""}`}
          >
            <path d="M5 7.5l5 5 5-5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        {historyOpen ? (
          <div className="border-t border-border px-5 pb-4 pt-1 overflow-x-auto">
            <table className="w-full min-w-max text-sm">
              <thead>
                <tr className="border-b border-border text-left text-muted">
                  <th className="py-1 font-normal">日付</th>
                  <th className="py-1 font-normal">内容</th>
                  <th className="py-1 font-normal">増減</th>
                  <th className="py-1 font-normal">残高</th>
                </tr>
              </thead>
              <tbody>
                {ledgerEntries.map((e) => (
                  <tr key={e.id} className="border-b border-border/60">
                    <td className="py-1">{new Date(e.createdAt).toLocaleDateString("ja-JP")}</td>
                    <td className="py-1">{e.label}</td>
                    {e.amount === null ? (
                      <>
                        <td className="py-1 text-muted">—</td>
                        <td className="py-1 text-muted">—</td>
                      </>
                    ) : (
                      <>
                        <td className={`py-1 ${e.amount >= 0 ? "text-primary" : "text-red-600"}`}>
                          {e.amount >= 0 ? "+" : ""}
                          {e.amount.toLocaleString()}
                        </td>
                        <td className="py-1">{e.balanceAfter?.toLocaleString()}</td>
                      </>
                    )}
                  </tr>
                ))}
                {ledgerEntries.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-4 text-center text-muted">
                      履歴はありません。
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>

      {modal === "charge" ? (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/30 p-4" onClick={closeModal}>
          <div
            className="max-h-popup w-full max-w-md overflow-y-auto rounded-2xl bg-white p-6 shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between">
              <h3 className="font-serif-jp text-lg font-bold text-primary">チャージするTee数</h3>
              <button type="button" onClick={closeModal} className="text-muted">
                ✕
              </button>
            </div>

            {chargeClientSecret ? (
              <>
                <button
                  type="button"
                  onClick={() => setChargeClientSecret(null)}
                  className="mb-2 text-xs text-muted hover:text-primary"
                >
                  ← 金額を選び直す
                </button>
                {stripePromise ? (
                  <EmbeddedCheckoutProvider
                    stripe={stripePromise}
                    options={{ clientSecret: chargeClientSecret, onComplete: handleCheckoutComplete }}
                  >
                    <EmbeddedCheckout />
                  </EmbeddedCheckoutProvider>
                ) : (
                  <p className="text-xs text-red-600">
                    決済フォームの読み込みに失敗しました（公開可能キーが未設定です）。
                  </p>
                )}
              </>
            ) : (
              <>
                <div className="flex items-center gap-3">
                  <input
                    type="number"
                    min={1}
                    value={teeAmount}
                    onChange={(e) => setTeeAmount(Number(e.target.value))}
                    className="w-32 rounded-lg border border-border px-3 py-2 text-sm"
                  />
                  <span className="text-sm text-muted">× {yenPerUnit}円</span>
                </div>
                <p className="mt-1 text-sm text-muted">{teeAmount * yenPerUnit}円</p>

                <button
                  type="button"
                  disabled={pending || !stripeConfigured || teeAmount < 1}
                  onClick={() =>
                    startTransition(async () => {
                      setChargeError(null);
                      const result = await createCheckoutSessionAction(teeAmount);
                      if (result.error || !result.clientSecret) {
                        setChargeError(result.error ?? "決済の準備に失敗しました。");
                        return;
                      }
                      setChargeClientSecret(result.clientSecret);
                    })
                  }
                  className="mt-5 w-full rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
                >
                  クレジットカードで購入（即時反映）
                </button>
                {chargeError ? <p className="mt-2 text-xs text-red-600">{chargeError}</p> : null}
                {!stripeConfigured ? (
                  <p className="mt-2 text-xs text-red-600">Stripeが未設定のため、クレジットカード決済は利用できません。</p>
                ) : null}
              </>
            )}
          </div>
        </div>
      ) : null}

      {modal === "plan" ? (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/30 p-4" onClick={closeModal}>
          <div
            className="max-h-popup w-full max-w-md overflow-y-auto rounded-2xl bg-white p-6 shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between">
              <h3 className="font-serif-jp text-lg font-bold text-primary">プランを選ぶ</h3>
              <button type="button" onClick={closeModal} className="text-muted">
                ✕
              </button>
            </div>

            {planClientSecret ? (
              <>
                <button
                  type="button"
                  onClick={() => setPlanClientSecret(null)}
                  className="mb-2 text-xs text-muted hover:text-primary"
                >
                  ← プランを選び直す
                </button>
                {stripePromise ? (
                  <EmbeddedCheckoutProvider
                    stripe={stripePromise}
                    options={{ clientSecret: planClientSecret, onComplete: handleCheckoutComplete }}
                  >
                    <EmbeddedCheckout />
                  </EmbeddedCheckoutProvider>
                ) : (
                  <p className="text-xs text-red-600">
                    決済フォームの読み込みに失敗しました（公開可能キーが未設定です）。
                  </p>
                )}
              </>
            ) : (
              <>
                <div className="flex flex-col gap-2.5">
                  {(["FREE", "STANDARD", "BUSINESS", "PRO", "ENTERPRISE"] as const).map((tier) => {
                    const isCurrent = tier === planTier;
                    return (
                      <div
                        key={tier}
                        className={`flex items-center justify-between gap-3 rounded-xl border p-4 ${
                          isCurrent ? "border-accent/70 bg-accent/10" : "border-border"
                        }`}
                      >
                        <div>
                          <p className="text-sm font-semibold text-foreground">{PLAN_LABEL[tier]}プラン</p>
                          <p className="mt-0.5 text-xs text-muted">
                            {tier === "FREE" ? "¥0 / 月" : `¥${PLAN_INFO[tier].yen.toLocaleString()} / 月`}
                          </p>
                          <PlanDetail tier={tier} className="mt-1 space-y-0.5 text-xs text-muted" />
                        </div>
                        {isCurrent ? (
                          <span className="shrink-0 rounded-full bg-accent/20 px-3 py-1 text-xs font-semibold text-accent">
                            現在のプラン
                          </span>
                        ) : tier === "FREE" ? (
                          // 有料プランから無料プランに戻すのも、ほかのプランと同じく自由に選べる
                          planCancel && canManagePlan ? (
                            planCancel.cancelAtPeriodEnd ? (
                              <span className="shrink-0 rounded-full bg-background px-3 py-1 text-xs text-muted">
                                {periodEndLabel ?? "期間の終わり"}から
                              </span>
                            ) : (
                              <button
                                type="button"
                                disabled={pending}
                                onClick={() => setConfirmFree(true)}
                                className="shrink-0 rounded-lg border border-primary px-3 py-2 text-xs font-semibold text-primary disabled:opacity-60 whitespace-nowrap"
                              >
                                このプランにする
                              </button>
                            )
                          ) : null
                        ) : (
                          <button
                            type="button"
                            disabled={pending || !stripeConfigured}
                            onClick={() =>
                              startTransition(async () => {
                                setPlanError(null);
                                const result = await createSubscriptionCheckoutSessionAction(tier);
                                if (result.error || !result.clientSecret) {
                                  setPlanError(result.error ?? "決済の準備に失敗しました。");
                                  return;
                                }
                                setPlanClientSecret(result.clientSecret);
                              })
                            }
                            className="shrink-0 rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground disabled:opacity-60 whitespace-nowrap"
                          >
                            このプランにする
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
                {confirmFree ? (
                  <div className="mt-4 rounded-xl border border-border bg-background p-4 text-sm" data-testid="plan-free-confirm">
                    <p className="font-semibold text-primary">無料プランに戻します</p>
                    <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-muted">
                      <li>
                        {periodEndLabel ? `${periodEndLabel}まで` : "今の期間の終わりまで"}は、今の{PLAN_LABEL[planTier]}プランのまま使えます。その後、無料プランになります（日割りの返金はありません）。
                      </li>
                      <li>無料プランでは、過去のデータは直近3か月分だけ見られます。PDFの無料発行枠もなくなります（1件1Tee）。</li>
                      <li>データは消えません。もう一度有料プランにすると、また全部見られます。</li>
                      <li>期間の終わりまでなら、取り消せます。</li>
                    </ul>
                    <div className="mt-3 grid grid-cols-2 gap-2">
                      <button type="button" onClick={() => setConfirmFree(false)} className="rounded-lg border border-border px-3 py-2 text-xs">
                        やめる
                      </button>
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => setCancellation(true)}
                        className="rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground disabled:opacity-60"
                      >
                        無料プランに戻す
                      </button>
                    </div>
                  </div>
                ) : null}
                {planError ? <p className="mt-3 text-xs text-red-600">{planError}</p> : null}
                {!stripeConfigured ? (
                  <p className="mt-3 text-xs text-red-600">Stripeが未設定のため、プランのアップグレードは利用できません。</p>
                ) : null}
              </>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function UsageRow({
  label,
  note,
  detail,
  icon,
  last,
}: {
  label: string;
  note?: string;
  detail: React.ReactNode;
  icon: React.ReactNode;
  last?: boolean;
}) {
  return (
    <div className={`flex items-center gap-3 px-5 py-3.5 ${last ? "" : "border-b border-dashed border-border"}`}>
      <span className="flex h-7 w-7 shrink-0 items-center justify-center text-muted">
        <svg viewBox="0 0 20 20" fill="none" className="h-4.5 w-4.5">
          {icon}
        </svg>
      </span>
      <span className="min-w-0">
        <span className="block text-sm text-foreground">{label}</span>
        {note ? <span className="mt-0.5 block text-[11px] text-muted">{note}</span> : null}
      </span>
      <span className="ml-auto shrink-0 whitespace-nowrap text-right text-xs text-muted">{detail}</span>
    </div>
  );
}
