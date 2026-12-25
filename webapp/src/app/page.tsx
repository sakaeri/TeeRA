import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { LegalLinks } from "@/components/legal/LegalPage";
import { PLAN_LABEL, PLAN_PDF_QUOTA, PLAN_YEN, type PaidPlanTier } from "@/lib/domain/plans";
import { teeYenPerUnit } from "@/lib/stripe";

// このページは唯一「未ログインの訪問者に実コンテンツを返す」公開ページ
// のため、Next.jsのビルド時プリレンダー判定に賭けず明示的に動的指定する
// （他の画面はログイン必須でauth()のredirectにしかならずこの問題が
// 表面化しなかった）。
export const dynamic = "force-dynamic";

const TITLE = "派遣・業務委託のシフト管理から給料明細・請求書まで | TeeRA";
const DESCRIPTION =
  "スタッフを取引先の現場に送る会社のためのシフト管理アプリ。業務報告を承認すると、給料明細と取引先への請求書の両方に反映されます。シフト管理・タイムカードは無料で使えます。";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/" },
  openGraph: { title: TITLE, description: DESCRIPTION, url: "/", siteName: "TeeRA", locale: "ja_JP", type: "website", images: ["/lp/calendar.png"] },
};

const yen = (n: number) => `${n.toLocaleString("ja-JP")}円`;

const FEATURES: { title: string; short: string; body: string; image: string; width: number; height: number; alt: string }[] = [
  {
    title: "シフト",
    short: "誰がどの現場か、カレンダーでひと目",
    body: "カレンダーでシフトを組むと、スタッフのスマホに届きます。取引先・チーム・スタッフごとに絞り込めて、人が足りない日には募集も出せます。",
    image: "/lp/calendar.png",
    width: 1024,
    height: 776,
    alt: "スタッフの名前が日ごとに並んだシフトカレンダーの画面",
  },
  {
    title: "勤務の報告",
    short: "スタッフがスマホで提出、会社は承認するだけ",
    body: "出勤・退勤・休憩と業務内容を、その日のうちにスマホから提出。届いた報告を確かめて承認するだけなので、月末に集計し直す必要がありません。",
    image: "/lp/timecard.png",
    width: 672,
    height: 596,
    alt: "出退勤の時刻と業務内容を入力する業務報告の画面",
  },
  {
    title: "給料明細",
    short: "承認した勤務から自動で計算",
    body: "契約の時給や業務ごとの単価で計算します。業務委託のスタッフには支払明細を作れます。控除や備考は翌月に引き継がれ、明細はPDFで発行できます。",
    image: "/lp/payroll.png",
    width: 896,
    height: 1079,
    alt: "勤務内訳と控除から差引支給額を計算する給料明細の画面",
  },
  {
    title: "請求書",
    short: "取引先ごとの単価と締め日で自動で作成",
    body: "取引先ごとの単価と締め日で明細ができます。消費税の区分、インボイスの登録番号、実績表、キャンセル料にも対応しています。",
    image: "/lp/invoice.png",
    width: 896,
    height: 897,
    alt: "取引先ごとの明細と消費税区分が入った請求書の画面",
  },
];

const PAID_TIERS: PaidPlanTier[] = ["STANDARD", "BUSINESS", "PRO", "ENTERPRISE"];

const FAQ = [
  {
    q: "取引先が使っていなくても大丈夫？",
    a: "使えます。取引先を「仮」で登録すれば、業務報告の承認から請求書まで自社だけで進められます。取引先もTeeRAを使う場合は、シフトを共有して、取引先に業務報告を承認してもらえます。",
  },
  {
    q: "スタッフはインストールが必要？",
    a: "いりません。招待URLをスマホのブラウザで開いて登録します。ホーム画面に追加すれば、アプリのように開けます。",
  },
  {
    q: "所得税や社会保険料も自動計算？",
    a: "所得税・社会保険料などの控除は、金額を入力する方式です。一度入れた控除は翌月に引き継がれます。",
  },
  {
    q: "直して発行し直すと、また料金がかかる？",
    a: "同じ対象月のものを直して発行し直す場合、追加の料金はかかりません。",
  },
  {
    q: "有料プランはいつでもやめられる？",
    a: "いつでも解約できます。解約しても、次の更新日の前日まではそのまま使えます（日割りの返金はありません）。",
  },
];

function StartLink({ children, note }: { children: ReactNode; note?: string }) {
  return (
    <>
      <Link href="/register?as=company" className="inline-block rounded-lg bg-accent px-8 py-3.5 text-base font-bold text-primary">
        {children}
      </Link>
      {note ? <p className="mt-3 text-balance text-sm text-primary-foreground/80">{note}</p> : null}
      {/* スタッフがここから会社として登録しないように、別の行き先を並べておく */}
      <p className="mt-4 text-sm text-primary-foreground/85">
        スタッフの方は、申し込みはいりません。
        <Link href="/register" className="inline-block underline">
          招待URLからの登録のしかた
        </Link>
      </p>
    </>
  );
}

// 1回の勤務が、給料明細と請求書の両方になる様子（金額は例）
function OneShiftFigure() {
  return (
    <figure className="w-full rounded-2xl bg-background p-5 text-foreground sm:p-6">
      <figcaption className="mb-3 text-xs text-foreground/70">1回の勤務の例</figcaption>
      <div className="rounded-xl border border-border bg-white p-4">
        <div className="flex items-start justify-between gap-3">
          <p className="font-bold">田中さん・清掃業務</p>
          <span className="shrink-0 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-emerald-900">承認済み</span>
        </div>
        <p className="mt-1 text-sm text-foreground/75">10月13日 9:00〜18:00（休憩60分）</p>
      </div>
      <div aria-hidden className="grid grid-cols-2 gap-3">
        <span className="mx-auto h-6 w-px bg-accent" />
        <span className="mx-auto h-6 w-px bg-accent" />
      </div>
      <div className="grid grid-cols-2 gap-3">
        {[
          { to: "スタッフへ", doc: "給料明細", calc: "8時間 × 1,300円", total: "10,400円" },
          { to: "取引先へ", doc: "請求書", calc: "8時間 × 1,800円", total: "14,400円" },
        ].map((d) => (
          <div key={d.doc} className="rounded-xl border border-border bg-white p-3 sm:p-4">
            <p className="text-xs text-foreground/70">{d.to}</p>
            <p className="font-serif-jp text-lg font-bold text-primary">{d.doc}</p>
            <p className="mt-2 whitespace-nowrap text-xs tabular-nums text-foreground/75">{d.calc}</p>
            <p className="text-lg font-bold tabular-nums sm:text-xl">{d.total}</p>
          </div>
        ))}
      </div>
      <p className="mt-3 text-xs text-foreground/70">控除・消費税を計算する前の金額です。</p>
    </figure>
  );
}

// 要約だけを見せて、気になる人だけタップで開く（閉じていても文章はページに入っているので検索にも伝わる）
function Fold({ summary, children }: { summary: ReactNode; children: ReactNode }) {
  return (
    <details className="group">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-4 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1">{summary}</span>
        <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="h-5 w-5 shrink-0 text-foreground/60 transition-transform group-open:rotate-180">
          <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </summary>
      <div className="pb-6">{children}</div>
    </details>
  );
}

function H2({ children }: { children: ReactNode }) {
  return <h2 className="text-balance font-serif-jp text-2xl font-bold leading-snug text-primary sm:text-3xl">{children}</h2>;
}

export default async function LandingPage() {
  const session = await auth();
  if (session?.user?.id) {
    redirect("/home");
  }

  const perPdf = yen(teeYenPerUnit());

  return (
    <main className="flex flex-1 flex-col">
      <div className="bg-primary text-primary-foreground">
        <header className="mx-auto flex w-full max-w-5xl items-center justify-between gap-4 px-5 pb-4 pt-[calc(1.25rem+env(safe-area-inset-top))] sm:px-8">
          <div className="flex items-center gap-2 font-serif-jp text-xl font-bold">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo-64.png" alt="" width={32} height={32} className="h-8 w-8 rounded-lg" />
            TeeRA
          </div>
          <nav aria-label="ページ内" className="flex items-center gap-5 text-sm font-semibold">
            <a href="#features" className="hidden hover:underline sm:inline">
              できること
            </a>
            <a href="#pricing" className="hover:underline">
              料金
            </a>
            <Link href="/login" className="text-accent hover:underline">
              ログイン
            </Link>
          </nav>
        </header>

        <section className="mx-auto grid w-full max-w-5xl items-center gap-10 px-5 pb-14 pt-8 sm:px-8 sm:pb-20 sm:pt-14 lg:grid-cols-[1.1fr_1fr]">
          <div>
            <p className="mb-4 text-sm font-semibold text-accent">派遣・業務委託でスタッフを送る会社へ</p>
            <h1 className="font-serif-jp text-[1.75rem] font-bold leading-snug sm:text-4xl sm:leading-snug">
              <span className="inline-block">1回の承認で、</span>
              <span className="inline-block">給料明細にも</span>
              <span className="inline-block">請求書にも。</span>
            </h1>
            <p className="mt-5 max-w-xl leading-relaxed text-primary-foreground/85">
              スタッフの勤務を承認すると、給料と取引先への請求の両方に入るシフト管理アプリです。
            </p>
            <div className="mt-8">
              <StartLink note="カード登録なしで使えます。">会社の申し込み（無料）</StartLink>
            </div>
          </div>
          <OneShiftFigure />
        </section>
      </div>

      <section id="features" className="mx-auto w-full max-w-3xl scroll-mt-4 px-5 py-12 sm:px-8 sm:py-16">
        <H2>できること</H2>
        <div className="mt-5 divide-y divide-border border-y border-border">
          {FEATURES.map((f) => (
            <Fold
              key={f.image}
              summary={
                <>
                  <span className="block font-bold text-primary">{f.title}</span>
                  <span className="mt-0.5 block text-sm text-foreground/75">{f.short}</span>
                </>
              }
            >
              <p className="text-sm leading-relaxed text-foreground/85">{f.body}</p>
              <div className="mt-4 overflow-hidden rounded-xl border border-border">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={f.image} alt={f.alt} width={f.width} height={f.height} loading="lazy" className="h-auto w-full" />
              </div>
            </Fold>
          ))}
          <Fold
            summary={
              <>
                <span className="block font-bold text-primary">ほかにも</span>
                <span className="mt-0.5 block text-sm text-foreground/75">契約書、有給休暇、お知らせなど</span>
              </>
            }
          >
            <p className="text-sm leading-relaxed text-foreground/85">
              契約書の発行と電子での同意、有給休暇の管理、取引先ごとのキャンセル規定、スタッフへのお知らせ、業務報告でたまるポイントと販促品の交換ができます。
            </p>
          </Fold>
        </div>
      </section>

      <section id="pricing" className="scroll-mt-4 border-y border-border bg-white">
        <div className="mx-auto w-full max-w-3xl px-5 py-12 sm:px-8 sm:py-16">
          <H2>料金</H2>
          <div className="mt-5 rounded-2xl border-2 border-primary p-5 sm:p-6">
            <div className="flex items-baseline justify-between gap-4">
              <h3 className="font-serif-jp text-xl font-bold text-primary">{PLAN_LABEL.FREE}プラン</h3>
              <p className="text-2xl font-bold tabular-nums">
                0円<span className="text-sm font-normal text-foreground/70">／月</span>
              </p>
            </div>
            <ul className="mt-3 flex flex-col gap-1 text-sm leading-relaxed text-foreground/85">
              <li>明細・請求書のPDFは1枚{perPdf}</li>
              <li>見られる記録は直近3か月分</li>
            </ul>
          </div>
          <div className="mt-3 border-b border-border">
            <Fold
              summary={
                <>
                  <span className="block font-bold text-primary">
                    有料プラン 月{yen(PLAN_YEN.STANDARD)}〜
                  </span>
                  <span className="mt-0.5 block text-sm text-foreground/75">PDFの枚数込み。過去の記録もずっと見られる</span>
                </>
              }
            >
              <ul className="divide-y divide-border">
                {PAID_TIERS.map((tier) => {
                  const quota = PLAN_PDF_QUOTA[tier];
                  return (
                    <li key={tier} className="flex items-baseline justify-between gap-4 py-3">
                      <span>
                        <span className="block font-bold text-primary">{PLAN_LABEL[tier]}</span>
                        <span className="text-sm text-foreground/80">{Number.isFinite(quota) ? `PDF 月${quota}枚まで` : "PDF 無制限"}</span>
                      </span>
                      <span className="shrink-0 text-lg font-bold tabular-nums">
                        {yen(PLAN_YEN[tier])}
                        <span className="text-sm font-normal text-foreground/70">／月</span>
                      </span>
                    </li>
                  );
                })}
              </ul>
              <p className="mt-2 text-xs leading-relaxed text-foreground/70">枚数を超えた分は1枚{perPdf}です。</p>
            </Fold>
          </div>
          <p className="mt-3 text-xs leading-relaxed text-foreground/70">
            税込。スタッフの人数では変わりません。2つ目からのチーム追加は別料金です。
          </p>
        </div>
      </section>

      <section className="mx-auto w-full max-w-3xl px-5 py-12 sm:px-8 sm:py-16">
        <H2>よくある質問</H2>
        <div className="mt-5 divide-y divide-border border-y border-border">
          {FAQ.map((f) => (
            <Fold key={f.q} summary={<span className="block text-balance font-bold text-primary">{f.q}</span>}>
              <p className="text-sm leading-relaxed text-foreground/85">{f.a}</p>
            </Fold>
          ))}
        </div>
      </section>

      <section className="bg-primary px-5 py-14 text-center text-primary-foreground sm:py-16">
        <h2 className="text-balance font-serif-jp text-2xl font-bold leading-snug">まずは今月のシフトから</h2>
        <p className="mb-7 mt-3 text-sm text-primary-foreground/85">無料プランのまま、期限なく使えます。</p>
        <StartLink>会社の申し込み（無料）</StartLink>
      </section>

      <footer className="bg-primary px-5 pb-[calc(2rem+env(safe-area-inset-bottom))] text-center text-xs text-primary-foreground/75">
        <LegalLinks className="border-t border-white/15 pt-6" />
      </footer>
    </main>
  );
}
