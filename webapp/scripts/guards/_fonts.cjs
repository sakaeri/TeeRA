// calc.sh がアプリに --require で読ませる。
// 日付を戻しているため、配信元の証明書が「まだ始まっていない」と見なされてフォントを取れないことがある。
// calc.sh が本当の日付で先に取っておいたもの（GUARD_FONTS）を返す。
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("node:fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("node:path");

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = String(input?.url ?? input);
  const file = url.startsWith("https://fonts.gstatic.com/") && path.join(process.env.GUARD_FONTS, path.basename(url));
  return file && fs.existsSync(file) ? new Response(fs.readFileSync(file)) : realFetch(input, init);
};

// 開発用のサーバーは、5秒使われない接続を閉じる。ちょうど閉じる時にテストがその接続を使い回すと
// 「ECONNRESET」で落ちるので、テストの間（長くて4分）は閉じないようにする。
// eslint-disable-next-line @typescript-eslint/no-require-imports
const http = require("node:http");
const createServer = http.createServer;
http.createServer = (...args) => {
  const server = createServer(...args);
  server.keepAliveTimeout = 300_000;
  return server;
};
