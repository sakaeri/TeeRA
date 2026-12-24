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

const FEATURES: { title: string; body: string; image: string; width: number; height: number; alt: string }[] = [
  {
    title: "誰が、どの現場に入るか",
    body: "カレンダーでシフトを組むと、スタッフのスマホに届きます。取引先・チーム・スタッフごとに絞り込めて、人が足りない日には募集も出せます。",
    image: "/lp/calendar.png",
    width: 1024,
    height: 776,
    alt: "スタッフの名前が日ごとに並んだシフトカレンダーの画面",
  },
  {
    title: "働いた時間は、スタッフがスマホで報告",
    body: "出勤・退勤・休憩と業務内容を、その日のうちにスマホから提出。届いた報告を確かめて承認するだけなので、月末に集計し直す必要がありません。",
    image: "/lp/timecard.png",
    width: 672,
    height: 596,
    alt: "出退勤の時刻と業務内容を入力する業務報告の画面",
  },
  {
    title: "給料明細は、承認した勤務から",
    body: "契約の時給や業務ごとの単価で計算します。業務委託のスタッフには支払明細を作れます。控除や備考は翌月に引き継がれ、明細はPDFで発行できます。",
    image: "/lp/payroll.png",
    width: 896,
    height: 1079,
    alt: "勤務内訳と控除から差引支給額を計算する給料明細の画面",
  },
  {
    title: "請求書も、同じ勤務から",
    body: "取引先ごとの単価と締め日で明細ができます。消費税の区分、インボイスの登録番号、実績表、キャンセル料にも対応しています。",
    image: "/lp/invoice.png",
    width: 896,
    height: 897,
    alt: "取引先ごとの明細と消費税区分が入った請求書の画面",
  },
];

const PAID_TIERS: { tier: PaidPlanTier; fit: string }[] = [
  { tier: "STANDARD", fit: "過去の記録をずっと残して見たい会社" },
  { tier: "BUSINESS", fit: "明細と請求書を合わせて月100枚くらいまで" },
  { tier: "PRO", fit: "明細と請求書を合わせて月500枚くらいまで" },
  { tier: "ENTERPRISE", fit: "枚数を気にせず発行したい会社" },
];

const STEPS = [
  { title: "アカウントと事業所を登録", body: "メールアドレスと事業所名で始められます。カードの登録はいりません。" },
  { title: "スタッフと取引先を追加", body: "スタッフには招待URLを送るだけ。取引先は名前だけでも登録できます。" },
  { title: "シフトを1件作ってみる", body: "カレンダーで日付を選び、勤務先と時間を入れれば、その日から使えます。" },
];

const FAQ = [
  {
    q: "取引先がTeeRAを使っていなくても大丈夫ですか？",
    a: "使えます。取引先を「仮」で登録すれば、業務報告の承認から請求書まで自社だけで進められます。取引先もTeeRAを使う場合は、シフトを共有して、取引先に業務報告を承認してもらえます。",
  },
  {
    q: "スタッフはアプリのインストールが必要ですか？",
    a: "いりません。招待URLをスマホのブラウザで開いて登録します。ホーム画面に追加すれば、アプリのように開けます。",
  },
  {
    q: "所得税や社会保険料も自動で計算されますか？",
    a: "所得税・社会保険料などの控除は、金額を入力する方式です。一度入れた控除は翌月に引き継がれます。",
  },
  {
    q: "発行した明細や請求書を間違えたら、また料金がかかりますか？",
    a: "同じ対象月のものを直して発行し直す場合、追加の料金はかかりません。",
  },
  {
    q: "有料プランはいつでもやめられますか？",
    a: "いつでも解約できます。解約しても、次の更新日の前日まではそのまま使えます（日割りの返金はありません）。",
  },
];

function StartLink({ children }: { children: ReactNode }) {
  return (
    <Link href="/register" className="inline-block rounded-lg bg-accent px-8 py-3.5 text-base font-bold text-primary">
      {children}
    </Link>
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
              TeeRAは、取引先の現場にスタッフを送る会社のためのシフト管理アプリです。スタッフの業務報告を承認すると、その勤務が給料明細と取引先への請求書の両方に入ります。
            </p>
            <div className="mt-8">
              <StartLink>無料で始める</StartLink>
              <p className="mt-3 text-balance text-sm text-primary-foreground/80">シフト管理・タイムカードは無料。カード登録もいりません。</p>
            </div>
          </div>
          <OneShiftFigure />
        </section>
      </div>

      <section id="features" className="mx-auto w-full max-w-5xl scroll-mt-4 px-5 py-14 sm:px-8 sm:py-20">
        <H2>
          <span className="inline-block">同じ数字を、</span>
          <span className="inline-block">何度も打ち直さない</span>
        </H2>
        <p className="mt-4 max-w-2xl leading-relaxed text-foreground/80">
          シフト表、出勤簿、給料計算、請求書。別々のExcelに写していた時間を、ひとつの流れにまとめます。
        </p>
        <div className="mt-10 flex flex-col gap-12 sm:gap-16">
          {FEATURES.map((f) => (
            <div key={f.image} className="grid items-center gap-5 md:grid-cols-[1fr_1.25fr] md:gap-10">
              <div>
                <h3 className="text-balance font-serif-jp text-xl font-bold text-primary">{f.title}</h3>
                <p className="mt-3 leading-relaxed text-foreground/80">{f.body}</p>
              </div>
              <div className="max-h-[26rem] overflow-hidden rounded-xl border border-border">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={f.image} alt={f.alt} width={f.width} height={f.height} loading="lazy" className="h-auto w-full" />
              </div>
            </div>
          ))}
        </div>
        <p className="mt-12 rounded-xl border border-border bg-white p-5 text-sm leading-relaxed text-foreground/80">
          <span className="font-bold text-primary">ほかにも：</span>
          契約書の発行と電子での同意、有給休暇の管理、取引先ごとのキャンセル規定、スタッフへのお知らせ、業務報告でたまるポイントと販促品の交換。
        </p>
      </section>

      <section id="pricing" className="scroll-mt-4 border-y border-border bg-white">
        <div className="mx-auto w-full max-w-5xl px-5 py-14 sm:px-8 sm:py-20">
          <H2>料金</H2>
          <p className="mt-4 max-w-2xl leading-relaxed text-foreground/80">
            スタッフの人数では料金は変わりません。変わるのは、PDFで発行する枚数と、見られる記録の期間です。
          </p>

          <div className="mt-8 rounded-2xl border-2 border-primary p-5 sm:p-7">
            <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
              <h3 className="font-serif-jp text-xl font-bold text-primary">{PLAN_LABEL.FREE}プラン</h3>
              <p className="text-2xl font-bold tabular-nums">
                0円<span className="text-sm font-normal text-foreground/70">／月</span>
              </p>
            </div>
            <ul className="mt-4 grid gap-2 text-sm leading-relaxed text-foreground/85 sm:grid-cols-2">
              <li>シフト管理・タイムカード・業務報告</li>
              <li>給料と請求額の計算</li>
              <li>給料明細・請求書のPDF発行は1枚{perPdf}</li>
              <li>見られる記録は直近3か月分</li>
            </ul>
          </div>

          <h3 className="mt-10 font-serif-jp text-xl font-bold text-primary">有料プラン</h3>
          <p className="mt-2 text-sm leading-relaxed text-foreground/80">
            無料プランの内容に加えて、過去の記録を期間の制限なく見られます。枚数を超えた分は1枚{perPdf}です。
          </p>
          <ul className="mt-4 divide-y divide-border border-y border-border">
            {PAID_TIERS.map(({ tier, fit }) => {
              const quota = PLAN_PDF_QUOTA[tier];
              return (
                <li key={tier} className="grid grid-cols-[1fr_auto] items-baseline gap-x-4 gap-y-1 py-4 sm:grid-cols-[10rem_9rem_1fr_auto]">
                  <span className="font-bold text-primary">{PLAN_LABEL[tier]}</span>
                  <span className="order-3 text-sm sm:order-none">{Number.isFinite(quota) ? `PDF 月${quota}枚まで` : "PDF 無制限"}</span>
                  <span className="order-4 col-span-2 text-sm text-foreground/75 sm:order-none sm:col-span-1">{fit}</span>
                  <span className="text-lg font-bold tabular-nums">
                    {yen(PLAN_YEN[tier])}
                    <span className="text-sm font-normal text-foreground/70">／月</span>
                  </span>
                </li>
              );
            })}
          </ul>
          <p className="mt-3 text-xs leading-relaxed text-foreground/70">
            価格はすべて税込です。チームを2つ以上に分ける場合は、追加のときに別途料金がかかります。
          </p>
        </div>
      </section>

      <section className="mx-auto w-full max-w-5xl px-5 py-14 sm:px-8 sm:py-20">
        <H2>はじめかた</H2>
        <ol className="mt-8 grid gap-6 sm:grid-cols-3 sm:gap-8">
          {STEPS.map((s, i) => (
            <li key={s.title} className="border-t-2 border-accent pt-4">
              <h3 className="font-bold text-primary">
                {i + 1}. {s.title}
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-foreground/80">{s.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="mx-auto w-full max-w-5xl px-5 pb-14 sm:px-8 sm:pb-20">
        <H2>よくある質問</H2>
        <dl className="mt-6 divide-y divide-border border-y border-border">
          {FAQ.map((f) => (
            <div key={f.q} className="grid gap-2 py-5 md:grid-cols-[1fr_1.4fr] md:gap-8">
              <dt className="text-balance font-bold text-primary">{f.q}</dt>
              <dd className="text-sm leading-relaxed text-foreground/85">{f.a}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="bg-primary px-5 py-14 text-center text-primary-foreground sm:py-16">
        <h2 className="text-balance font-serif-jp text-2xl font-bold leading-snug">まずは今月のシフトから</h2>
        <p className="mb-7 mt-3 text-sm text-primary-foreground/85">無料プランのまま、期限なく使えます。</p>
        <StartLink>無料で始める</StartLink>
      </section>

      <footer className="bg-primary px-5 pb-[calc(2rem+env(safe-area-inset-bottom))] text-center text-xs text-primary-foreground/75">
        <LegalLinks className="border-t border-white/15 pt-6" />
      </footer>
    </main>
  );
}
