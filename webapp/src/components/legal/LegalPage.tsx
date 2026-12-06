import Link from "next/link";
import { LEGAL_VERSION_LABEL } from "@/lib/legal";

export type LegalSection = { title: string; body: React.ReactNode };

// 利用規約・プライバシーポリシー・特定商取引法に基づく表記の共通の見た目
export function LegalPage({ title, intro, sections, showUpdated = true }: { title: string; intro?: string; sections: LegalSection[]; showUpdated?: boolean }) {
  return (
    <main className="mx-auto w-full max-w-3xl px-4 pb-16 pt-[calc(1.5rem+env(safe-area-inset-top))] sm:px-8 sm:pt-10">
      <Link href="/" className="mb-6 inline-block font-serif-jp text-xl font-bold text-primary">
        TeeRA
      </Link>
      <h1 className="font-serif-jp text-2xl font-bold text-primary">{title}</h1>
      {showUpdated ? <p className="mt-1 text-xs text-muted">最終更新日：{LEGAL_VERSION_LABEL}</p> : null}
      {intro ? <p className="mt-6 text-sm leading-relaxed">{intro}</p> : null}
      <div className="mt-6 flex flex-col gap-6">
        {sections.map((s) => (
          <section key={s.title}>
            <h2 className="mb-2 text-base font-bold text-primary">{s.title}</h2>
            <div className="flex flex-col gap-2 text-sm leading-relaxed">{s.body}</div>
          </section>
        ))}
      </div>
      <LegalLinks className="mt-12 border-t border-border pt-6" />
    </main>
  );
}

// 3つのページへのリンク（LP・アカウント設定・各ページの下に置く）
export function LegalLinks({ className = "" }: { className?: string }) {
  return (
    <nav aria-label="規約とポリシー" className={`flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs ${className}`}>
      <Link href="/terms" className="hover:underline">
        利用規約
      </Link>
      <Link href="/privacy" className="hover:underline">
        プライバシーポリシー
      </Link>
      <Link href="/tokushoho" className="hover:underline">
        特定商取引法に基づく表記
      </Link>
    </nav>
  );
}

export function Ol({ items }: { items: React.ReactNode[] }) {
  return (
    <ol className="list-decimal space-y-1 pl-5">
      {items.map((it, i) => (
        <li key={i}>{it}</li>
      ))}
    </ol>
  );
}
