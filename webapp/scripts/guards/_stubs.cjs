// 確認用のプログラムから、画面の裏の処理（Server Action）とページをそのまま呼べるようにする。
// ログインしている人は globalThis.__viewer で決める。Next.jsの中でしか動かないものだけ置き換える
// 「今日」を決まった日にする（いつ動かしても同じ結果になるように）。時間はそこから普通に進む
const RealDate = Date;
const offset = new RealDate(`${process.env.GUARD_TODAY || "2026-12-18"}T03:00:00.000Z`).getTime() - RealDate.now();
globalThis.Date = new Proxy(RealDate, {
  construct: (T, args) => (args.length ? new T(...args) : new T(T.now() + offset)),
  get: (T, key) => (key === "now" ? () => T.now() + offset : Reflect.get(T, key)),
});

// eslint-disable-next-line @typescript-eslint/no-require-imports
const Module = require("module");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const React = require("react");

class Redirect extends Error {
  constructor(to) {
    super(`REDIRECT ${to}`);
    this.digest = "NEXT_REDIRECT";
  }
}
const redirect = (to) => {
  throw new Redirect(to);
};
const viewer = () => globalThis.__viewer ?? null;
const noop = () => {};
const stubs = {
  "server-only": {},
  "next/cache": { revalidatePath: noop, revalidateTag: noop, unstable_cache: (fn) => fn, unstable_noStore: noop },
  "next/navigation": { redirect, permanentRedirect: redirect, notFound: () => redirect("/404"), useRouter: noop, usePathname: noop, useSearchParams: noop },
  "next/headers": {
    cookies: async () => ({
      get: (name) => (name === "active_company_id" && viewer()?.companyId ? { value: viewer().companyId } : undefined),
      set: noop,
      delete: noop,
    }),
    headers: async () => new Headers({ "user-agent": "guard" }),
  },
  "next/server": { after: (fn) => (typeof fn === "function" ? fn() : fn), NextResponse: Response },
  "@/auth": { auth: async () => (viewer() ? { user: { id: viewer().userId } } : null), signIn: noop, signOut: noop, handlers: {} },
  "next/link": { __esModule: true, default: "a" },
  "next/image": { __esModule: true, default: "img" },
  "next/dynamic": { __esModule: true, default: () => "div" },
};
const load = Module._load;
Module._load = function (request, ...rest) {
  if (Object.hasOwn(stubs, request)) return stubs[request];
  if (/[\\/]auth$/.test(request) && /src[\\/]auth$/.test(request)) return stubs["@/auth"];
  return load.call(this, request, ...rest);
};
Module._extensions[".css"] = noop;
// リクエストごとの使い回し（cache）は、確認では毎回読み直す
React.cache = (fn) => fn;
// 送信のログ（メールの本文など）は出さない
if (!process.env.GUARD_VERBOSE) {
  const quiet = (fn) => (...a) => (String(a[0]).startsWith("[") || String(a[0]).trim().startsWith("<") ? undefined : fn(...a));
  console.log = quiet(console.log.bind(console));
  console.error = quiet(console.error.bind(console));
  console.warn = quiet(console.warn.bind(console));
}
