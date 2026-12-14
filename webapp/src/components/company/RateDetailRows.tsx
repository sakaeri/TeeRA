// 単価のカードの下に、丸め・残業・キャンセルなどを1項目1行で出す（左に小さく項目名、右に中身）。
// 長い中身は右側の中だけで折り返す
export function RateDetailRows({ rows }: { rows: { label: string; value: string; testId?: string }[] }) {
  if (rows.length === 0) return null;
  return (
    <dl className="mt-1.5 flex flex-col gap-0.5 text-xs">
      {rows.map((r) => (
        <div key={r.label} className="flex gap-2" data-testid={r.testId}>
          <dt className="w-[4.5rem] shrink-0 text-muted">{r.label}</dt>
          <dd className="min-w-0 break-words text-foreground">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

// 「変更」の画面の中の1つの項目（見出し＋入力）
export function RateSettingSection({ title, children, testId }: { title: string; children: React.ReactNode; testId?: string }) {
  return (
    <section className="border-t border-border/70 pt-3" data-testid={testId}>
      <h5 className="mb-2 text-xs font-semibold text-foreground">{title}</h5>
      {children}
    </section>
  );
}
