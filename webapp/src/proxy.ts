import { NextResponse } from "next/server";
import { auth } from "@/auth";

const PUBLIC_ROUTES = ["/", "/login", "/register", "/forgot-password", "/terms", "/privacy", "/tokushoho"];
const PUBLIC_PREFIXES = ["/invite/", "/reset-password/", "/confirm-email-change/", "/email-actions/", "/email-login/", "/magic-link/", "/login/password/", "/cancel-password-reset/"];

export default auth((req) => {
  const { pathname } = req.nextUrl;
  const isPublic =
    PUBLIC_ROUTES.includes(pathname) || PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
  const isAuthed = Boolean(req.auth?.user);

  if (!isAuthed && !isPublic) {
    const loginUrl = new URL("/login", req.nextUrl);
    // 月の指定なども残して、ログインの後に同じ画面へ戻す
    const search = new URLSearchParams(req.nextUrl.search);
    search.delete("_rsc");
    loginUrl.searchParams.set("from", search.size > 0 ? `${pathname}?${search}` : pathname);
    return NextResponse.redirect(loginUrl);
  }

  if (isAuthed && (pathname === "/login" || pathname === "/register")) {
    // ログインしたまま招待・会社の登録用URLを開いた人は、その続きへ
    // （もう会社に入っていれば、会社を作る画面からは /home へ移る）
    const params = pathname === "/register" ? req.nextUrl.searchParams : null;
    const invite = params?.get("invite");
    const code = params?.get("code");
    const next = invite
      ? `/invite/${encodeURIComponent(invite)}`
      : code
        ? `/register/company?code=${encodeURIComponent(code)}`
        : "/home";
    return NextResponse.redirect(new URL(next, req.nextUrl));
  }

  return NextResponse.next();
});

// 公開しているファイル（画像・sw.jsなど）はログインしていなくても取れるようにする。
// sw.jsが転送されるとブラウザが登録を断るため、未ログインのLPで電波が弱いときの
// 表示（public/sw.js）が効かなくなる。
export const config = {
  matcher: [
    "/((?!api|_next/static|_next/image|favicon.ico|icon.png|icon-192.png|apple-icon.png|logo-64.png|sw.js|manifest.webmanifest|robots.txt|sitemap.xml|_vercel/|lp/|howto/|splash/).*)",
  ],
};
