// Teeの残高不足を、エラー画面にせず画面の中で伝えるための共通の戻り値。
// （サーバーアクションで投げたエラーの文言は本番では画面に届かないため、戻り値で渡す）
export type TeeSpendResult = { ok: true } | { ok: false; reason: "insufficient_tee" };

export function isTeeShortage(e: unknown): boolean {
  return e instanceof Error && e.message === "insufficient_tee_balance";
}
