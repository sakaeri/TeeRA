"use client";

import { useState, useSyncExternalStore, useTransition } from "react";
import Link from "next/link";
import { hideStartGuideAction } from "@/app/company/actions";

// 次にやる1つ（どこまで終わったかは src/app/company/page.tsx の getStartGuide で決める）
export type StartGuideStep = {
  number: number;
  label: string;
  href: string;
  // 登録したばかりで、まだ何も入れていない（最初のポップアップを出す）
  fresh?: boolean;
};

const STEP_COUNT = 6;

// ポップアップでは、全体の流れを大きく3つで見せる
const FLOW = [
  { label: "登録する", note: "依頼主・スタッフ・契約書" },
  { label: "シフトを作る", note: "スタッフの画面にもすぐ出ます" },
  { label: "業務報告を承認する", note: "給料も請求書も、自動で計算されます" },
];

const SEEN_EVENT = "teera:welcomeSeen";
// ブラウザに保存できない環境では、開いている間だけ覚えておく
const seenInMemory = new Set<string>();

function subscribe(onChange: () => void) {
  window.addEventListener(SEEN_EVENT, onChange);
  return () => window.removeEventListener(SEEN_EVENT, onChange);
}

// 最初のポップアップを、このブラウザでもう見たか（会社ごと）
function useWelcomeSeen(companyId: string) {
  const key = `teera:welcome:${companyId}`;
  const seen = useSyncExternalStore(
    subscribe,
    () => {
      try {
        return seenInMemory.has(key) || window.localStorage.getItem(key) === "1";
      } catch {
        return seenInMemory.has(key);
      }
    },
    () => true,
  );
  function markSeen() {
    seenInMemory.add(key);
    try {
      window.localStorage.setItem(key, "1");
    } catch {
      // 保存できなくても、開いている間は閉じたまま
    }
    window.dispatchEvent(new Event(SEEN_EVENT));
  }
  return [seen, markSeen] as const;
}

// 登録したばかりの会社のホームに出す、最初にやること（依頼主→スタッフ→契約書→シフト→業務報告の承認→給料明細・請求書）。
// 初めて開いた時はポップアップで全体の流れを見せ、閉じた後は次にやる1つだけを金色の帯で出す。帯は✕で消せる
export function StartGuide({ companyId, step }: { companyId: string; step: StartGuideStep }) {
  const [hidden, setHidden] = useState(false);
  const [, startTransition] = useTransition();
  const [welcomeSeen, markWelcomeSeen] = useWelcomeSeen(companyId);
  if (hidden) return null;
  return (
    <>
      <section className="mb-5 flex items-center rounded-2xl bg-accent pl-4 pr-1 text-primary shadow-md" data-testid="start-guide">
        <Link href={step.href} className="flex min-w-0 flex-1 items-center gap-3 py-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary text-base font-bold text-primary-foreground">
            {step.number}
          </span>
          <span className="min-w-0">
            <span className="block text-xs">次にやること（{step.number}/{STEP_COUNT}）</span>
            <span className="block text-base font-bold">{step.label} ›</span>
          </span>
        </Link>
        <button
          type="button"
          aria-label="この案内を消す"
          onClick={() => {
            setHidden(true);
            startTransition(() => hideStartGuideAction());
          }}
          className="shrink-0 px-3 py-3 text-sm"
        >
          ✕
        </button>
      </section>

      {step.fresh && !welcomeSeen ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-4" onClick={markWelcomeSeen}>
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="welcome-title"
            data-testid="welcome-guide"
            className="max-h-popup w-full max-w-md overflow-y-auto rounded-3xl bg-white shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bg-primary px-6 py-7 text-center text-primary-foreground">
              <h2 id="welcome-title" className="font-serif-jp text-2xl font-bold">
                ようこそ、TeeRAへ
              </h2>
              <p className="mt-2 text-sm">使い方は、この3つだけ</p>
            </div>
            <ol className="flex flex-col gap-4 px-6 py-6">
              {FLOW.map((s, i) => (
                <li key={s.label} className="flex items-center gap-4">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent text-lg font-bold text-primary">
                    {i + 1}
                  </span>
                  <span>
                    <span className="block text-base font-bold text-primary">{s.label}</span>
                    <span className="block text-xs text-foreground/70">{s.note}</span>
                  </span>
                </li>
              ))}
            </ol>
            <div className="flex flex-col gap-1 px-6 pb-5">
              <Link
                href={step.href}
                onClick={markWelcomeSeen}
                className="rounded-xl bg-primary px-4 py-3.5 text-center text-base font-bold text-primary-foreground"
              >
                まず、{step.label}
              </Link>
              <button type="button" onClick={markWelcomeSeen} className="px-4 py-2.5 text-sm text-foreground/70" data-testid="welcome-later">
                あとで
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
