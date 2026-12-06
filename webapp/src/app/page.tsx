import Link from "next/link";
import { LegalLinks } from "@/components/legal/LegalPage";
import { auth } from "@/auth";
import { redirect } from "next/navigation";
import { LandingNav } from "@/components/LandingNav";

// このページは唯一「未ログインの訪問者に実コンテンツを返す」公開ページ
// のため、Next.jsのビルド時プリレンダー判定に賭けず明示的に動的指定する
// （他の画面はログイン必須でauth()のredirectにしかならずこの問題が
// 表面化しなかった）。
export const dynamic = "force-dynamic";

export default async function LandingPage() {
  const session = await auth();
  if (session?.user?.id) {
    redirect("/home");
  }

  return (
    <main className="flex flex-1 flex-col bg-primary text-primary-foreground">
      <header className="mx-auto flex w-full max-w-5xl items-center justify-between px-6 py-6">
        <div className="flex items-center gap-2 font-serif-jp text-xl font-bold text-primary-foreground">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-64.png" alt="" width={32} height={32} className="h-8 w-8 rounded-lg" />
          TeeRA
        </div>
        <Link href="/login" className="text-sm font-semibold text-accent hover:underline">
          ログイン
        </Link>
      </header>

      {/* Hero */}
      <section className="mx-auto flex w-full max-w-3xl flex-col items-center gap-6 px-6 py-16 text-center sm:py-20">
        <h1 className="font-serif-jp text-3xl font-bold leading-snug text-primary-foreground sm:text-4xl">
          シフト管理から給与計算まで、
          <br />
          ひとつのアプリで。
        </h1>
        <p className="max-w-xl text-sm leading-relaxed text-primary-foreground/75 sm:text-base">
          シフト作成、タイムカード、業務報告、給与計算、請求書発行までをひとつにまとめた、
          企業とスタッフのためのシフト管理プラットフォームです。基本機能は無料でご利用いただけます。
        </p>
        <Link
          href="/register"
          className="rounded-lg bg-accent px-8 py-3 text-base font-semibold text-primary shadow-md"
        >
          無料で始める
        </Link>
        <div className="mt-4 w-full max-w-3xl overflow-hidden rounded-2xl bg-white shadow-xl">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/lp/calendar.png" alt="シフトカレンダーの画面" className="w-full" />
        </div>
      </section>

      <LandingNav />

      {/* Footer CTA */}
      <section className="mx-auto w-full max-w-3xl px-6 pb-16">
        <div className="rounded-3xl border border-accent/30 bg-accent/10 px-6 py-10 text-center sm:py-12">
          <h2 className="mb-4 font-serif-jp text-xl font-bold text-primary-foreground sm:text-2xl">
            まずは無料で、始めてみませんか？
          </h2>
          <Link
            href="/register"
            className="inline-block rounded-lg bg-accent px-8 py-3 text-base font-semibold text-primary shadow-md"
          >
            無料で始める
          </Link>
        </div>
      </section>

      <footer className="px-6 py-8 text-center text-xs text-primary-foreground/60">
        <div className="mb-2 font-serif-jp text-base font-bold text-primary-foreground">TeeRA</div>
        <Link href="/login" className="hover:underline">
          ログイン
        </Link>
        <LegalLinks className="mt-3" />
      </footer>
    </main>
  );
}
