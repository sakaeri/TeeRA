"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { hideStartGuideAction } from "@/app/company/actions";

// 登録したばかりの会社のホームに出す、最初にやること（スタッフ→シフト→業務報告の承認）。
// 次にやる1つだけを細い1行で出し、✕で消せる
export function StartGuide({ hasStaff, hasShift }: { hasStaff: boolean; hasShift: boolean }) {
  const [hidden, setHidden] = useState(false);
  const [, startTransition] = useTransition();
  const steps = [
    { label: "スタッフを追加する", href: "/company/roster" },
    { label: "シフトを作成する", href: "/company/calendar?create=shift" },
    { label: "業務報告を承認する", href: "/company/settings?tab=workreports" },
  ];
  const current = !hasStaff ? 0 : !hasShift ? 1 : 2;
  if (hidden) return null;
  return (
    <section className="mb-4 flex items-center rounded-full border border-border bg-white pl-4 pr-1" data-testid="start-guide">
      <Link href={steps[current].href} className="flex min-w-0 flex-1 items-center gap-3 py-2.5 text-sm">
        <span className="flex shrink-0 gap-1" role="img" aria-label={`3つのうち${current + 1}つ目`}>
          {steps.map((s, i) => (
            <span key={s.label} className={`h-1.5 rounded-full ${i === current ? "w-4 bg-primary" : i < current ? "w-1.5 bg-primary" : "w-1.5 bg-border"}`} />
          ))}
        </span>
        <span className="truncate font-semibold text-primary">{steps[current].label}</span>
        <span className="text-primary" aria-hidden>
          ›
        </span>
      </Link>
      <button
        type="button"
        aria-label="この案内を消す"
        onClick={() => {
          setHidden(true);
          startTransition(() => hideStartGuideAction());
        }}
        className="shrink-0 px-3 py-2.5 text-sm text-muted hover:text-primary"
      >
        ✕
      </button>
    </section>
  );
}
