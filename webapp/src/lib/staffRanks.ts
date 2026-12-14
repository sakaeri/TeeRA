// TeeRAメンバーのランク（ブロンズ/シルバー/ゴールド）。
// 自分で出して承認された業務報告の累計件数だけで決まり、1件あたりのポイントもランクで変わる。
// start はそのランクが始まる件数（それより前の件数）、threshold はそのランクの終わり（=次のランクの start）。
// 例：ブロンズ 1〜300件目、シルバー 301〜750件目、ゴールド 751件目〜
export const STAFF_RANKS = [
  { name: "ブロンズ", rate: 1, start: 0, threshold: 300 },
  { name: "シルバー", rate: 2, start: 300, threshold: 750 },
  { name: "ゴールド", rate: 3, start: 750, threshold: null },
] as const satisfies readonly { name: string; rate: number; start: number; threshold: number | null }[];

// 承認済みの件数（approvedCount件）を終えた時点のランク
export function staffRankIndexForCount(approvedCount: number) {
  let index = 0;
  STAFF_RANKS.forEach((rank, i) => {
    if (approvedCount >= rank.start) index = i;
  });
  return index;
}

// 累計で cumulativeIndex 件目（1始まり）の報告に付くポイント
export function pointsForApprovedReport(cumulativeIndex: number) {
  return STAFF_RANKS[staffRankIndexForCount(cumulativeIndex - 1)].rate;
}
