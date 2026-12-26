// ログインの後に戻る先。URLやメールの申し込みに付いて届く値なので、このサイトの中の画面だけを通す
// （外のサイトを入れて、本物のメールから偽サイトへ移らせることができないように）。
const BASE = "https://teera.invalid";

export function safeRedirectPath(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.startsWith("/") || value.length > 2000) return undefined;
  try {
    const url = new URL(value, BASE);
    if (url.origin !== BASE) return undefined;
    const path = `${url.pathname}${url.search}${url.hash}`;
    // 「/..//example.com」のように、整えた後で外のサイトになるものも断る
    return path.startsWith("//") ? undefined : path;
  } catch {
    return undefined;
  }
}
