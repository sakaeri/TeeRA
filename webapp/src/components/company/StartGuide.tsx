"use client";

import { useState, useSyncExternalStore, useTransition } from "react";
import Link from "next/link";
import { hideStartGuideAction } from "@/app/company/actions";

const STEPS = [
  { label: "スタッフを追加する", note: "招待URLを送るだけ", href: "/company/roster" },
  { label: "シフトを作成する", note: "カレンダーから作れます", href: "/company/calendar?create=shift" },
  { label: "業務報告を承認する", note: "スタッフの報告を確認します", href: "/company/settings?tab=workreports" },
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

// 登録したばかりの会社のホームに出す、最初にやること（スタッフ→シフト→業務報告の承認）。
// 初めて開いた時はポップアップで3つとも見せ、閉じた後は次にやる1つだけを金色の帯で出す。帯は✕で消せる
export function StartGuide({ companyId, hasStaff, hasShift }: { companyId: string; hasStaff: boolean; hasShift: boolean }) {
  const [hidden, setHidden] = useState(false);
  const [, startTransition] = useTransition();
  const [welcomeSeen, markWelcomeSeen] = useWelcomeSeen(companyId);
  const current = !hasStaff ? 0 : !hasShift ? 1 : 2;
  if (hidden) return null;
  return (
    <>
      <section className="mb-5 flex items-center rounded-2xl bg-accent pl-4 pr-1 text-primary shadow-md" data-testid="start-guide">
        <Link href={STEPS[current].href} className="flex min-w-0 flex-1 items-center gap-3 py-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary text-base font-bold text-primary-foreground">
            {current + 1}
          </span>
          <span className="min-w-0">
            <span className="block text-xs">次にやること（{current + 1}/3）</span>
            <span className="block text-base font-bold">{STEPS[current].label} ›</span>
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

      {current === 0 && !hasShift && !welcomeSeen ? (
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
              <p className="mt-2 text-sm">まずは、この3つから始めましょう</p>
            </div>
            <ol className="flex flex-col gap-4 px-6 py-6">
              {STEPS.map((s, i) => (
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
                href={STEPS[0].href}
                onClick={markWelcomeSeen}
                className="rounded-xl bg-primary px-4 py-3.5 text-center text-base font-bold text-primary-foreground"
              >
                スタッフを追加する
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
