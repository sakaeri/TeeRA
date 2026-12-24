"use client";

import { Analytics, type BeforeSendEvent } from "@vercel/analytics/next";

// アクセス解析（Vercel Web Analytics。Cookieは使わない）。
// 数えるのは「トップページ → 登録画面 → 事業所の登録画面」と規約のページだけ。
// ログイン後の画面や、URLに使い捨てのトークンが入る画面（/invite/・/reset-password/ など）は送らない。
const TRACKED_PATHS = new Set(["/", "/register", "/register/company", "/terms", "/privacy", "/tokushoho"]);

function onlyPublicPages(event: BeforeSendEvent) {
  const url = new URL(event.url);
  if (!TRACKED_PATHS.has(url.pathname)) return null;
  // 招待トークンなどを送らないよう、広告・紹介元の印（utm_）以外のパラメータは落とす
  for (const key of [...url.searchParams.keys()]) {
    if (!key.startsWith("utm_")) url.searchParams.delete(key);
  }
  url.hash = "";
  return { ...event, url: url.toString() };
}

export function SiteAnalytics() {
  return <Analytics beforeSend={onlyPublicPages} />;
}
