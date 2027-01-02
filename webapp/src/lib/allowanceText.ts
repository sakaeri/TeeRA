// 付いている手当を1行にする：「帯同手当 1,000円・従業員食堂 −300円」（給料から引くものは − を付ける）
export function allowanceText(allowances: { name: string; amount: number; isDeduction?: boolean }[]) {
  return allowances.map((a) => `${a.name} ${a.isDeduction ? "−" : ""}${a.amount.toLocaleString()}円`).join("・");
}
