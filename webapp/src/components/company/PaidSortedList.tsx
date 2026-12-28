"use client";

import { useState, type ReactNode } from "react";

// 発行履歴の並び：rank の小さい順（急ぐもの → 残り → 済み）。同じ中は元の順。
// 並べるのは画面を開いた時だけ。ボタンを押した時に行が動くと、続けて押す時に隣の人を押し間違えるため
export function PaidSortedList({ rows }: { rows: { id: string; rank: number; node: ReactNode }[] }) {
  const [order] = useState(() => new Map([...rows].sort((a, b) => a.rank - b.rank).map((r, i) => [r.id, i])));
  const position = (id: string) => order.get(id) ?? order.size;
  return <ul className="flex flex-col gap-1">{[...rows].sort((a, b) => position(a.id) - position(b.id)).map((r) => r.node)}</ul>;
}
