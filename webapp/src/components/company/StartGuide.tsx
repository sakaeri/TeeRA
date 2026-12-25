import Link from "next/link";

// 登録したばかりの会社のホームに出す、最初の3ステップ（スタッフ→シフト→業務報告の承認）。
// 今やるところだけをボタンにする
export function StartGuide({ hasStaff, hasShift }: { hasStaff: boolean; hasShift: boolean }) {
  const steps = [
    { label: "スタッフを追加", href: "/company/roster", done: hasStaff },
    { label: "シフトを作成", href: "/company/calendar?create=shift", done: hasShift },
    { label: "業務報告を承認", href: "/company/settings?tab=workreports", done: false },
  ];
  const current = steps.findIndex((s) => !s.done);
  return (
    <section className="mb-6 rounded-2xl border border-primary/30 bg-white p-4" data-testid="start-guide">
      <h2 className="mb-3 text-sm font-bold text-primary">はじめの3ステップ</h2>
      <ol className="grid grid-cols-3 gap-2 text-center text-xs font-semibold">
        {steps.map((s, i) => {
          const body = (
            <>
              <span className="block text-base">{s.done ? "✓" : i + 1}</span>
              {s.label}
            </>
          );
          return (
            <li key={s.label}>
              {i === current ? (
                <Link href={s.href} className="block rounded-xl bg-primary px-1 py-2.5 text-primary-foreground">
                  {body}
                </Link>
              ) : (
                <div className={`rounded-xl bg-background px-1 py-2.5 ${s.done ? "text-emerald-700" : "text-muted"}`}>{body}</div>
              )}
            </li>
          );
        })}
      </ol>
      {current === 2 ? <p className="mt-2 text-xs text-muted">勤務が終わってスタッフが報告すると、ここから承認できます。</p> : null}
    </section>
  );
}
