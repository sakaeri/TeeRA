import { execSync } from "node:child_process";
import { createServer } from "node:http";

// どこにも使われていないファイルの片付け（1日1回）。保管庫（Vercel Blob）の代わりをこのテストの中で動かすので、
// 開発サーバーは次の環境変数を付けて起動しておく：
//   VERCEL_BLOB_API_URL=http://localhost:4010 BLOB_READ_WRITE_TOKEN=vercel_blob_rw_teststore_x

function log(label, ok) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}`);
  if (!ok) process.exitCode = 1;
}
const psql = (sql) =>
  execSync(`PGPASSWORD=postgres psql -h localhost -U postgres -d teera -t -A -c "${sql.replace(/"/g, '\\"')}"`)
    .toString()
    .split("\n")
    .filter((line) => !/^(INSERT|UPDATE|DELETE)\s/.test(line))
    .join("\n")
    .trim();

const s = Date.now();
const DAY = 86400000;
const blobs = new Map(); // pathname → uploadedAt
const urlOf = (pathname) => `http://localhost:4010/${pathname}`;
const store = createServer((req, res) => {
  res.setHeader("content-type", "application/json");
  if (req.method === "GET") {
    const list = [...blobs].map(([pathname, uploadedAt]) => ({ url: urlOf(pathname), downloadUrl: urlOf(pathname), pathname, size: 1, uploadedAt, etag: "x" }));
    return res.end(JSON.stringify({ blobs: list, hasMore: false }));
  }
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (!req.url.includes("delete")) res.statusCode = 500;
    else for (const url of JSON.parse(body).urls) blobs.delete(url.slice(urlOf("").length));
    res.end("null");
  });
});
await new Promise((r) => store.listen(4010, r));

const MIGRATION = "20261007020000_add_id_document_upload_history";
const finishedAt = psql(`select finished_at from "_prisma_migrations" where migration_name='${MIGRATION}';`);
const companyId = `orphan-${s}`;
const run = async (job) => {
  const res = await fetch(`http://localhost:3000/api/cron/notifications?job=${job}`, {
    headers: { authorization: `Bearer ${process.env.CRON_SECRET ?? "local-dev-cron-secret-not-for-production"}` },
  });
  return res.json();
};

try {
  // 身分証の履歴は30日前から残している、ということにする
  psql(`update "_prisma_migrations" set finished_at = now() - interval '30 days' where migration_name='${MIGRATION}';`);
  psql(`insert into "Company" (id, name, "updatedAt") values ('${companyId}', '片付け確認会社${s}', now());`);
  psql(`insert into "User" (id, email, name, "updatedAt") values ('u-${s}', 'orphan-${s}@example.com', '片付確認', now());`);
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role) values ('m-${s}', 'u-${s}', '${companyId}', 'STAFF');`);

  const add = (name, days) => blobs.set(name, new Date(Date.now() - days * DAY).toISOString());
  const paths = {
    beforeHistory: `${companyId}/before-history.jpg`, // 前の身分証かもしれない
    oldPromo: `${companyId}/replaced-promo.jpg`,
    usedPromo: `${companyId}/used-promo.jpg`,
    recent: `${companyId}/recent.jpg`,
    unknown: `no-such-company/x.jpg`,
    unsaved: `private/${companyId}/unsaved.bin`,
    currentId: `private/${companyId}/current-id.bin`,
    previousId: `private/${companyId}/previous-id.bin`,
    markless: `private/${companyId}/markless.bin`,
    note: `note-attachments/unregistered-${s}.bin`,
  };
  for (const [key, path] of Object.entries(paths)) add(path, key === "beforeHistory" ? 60 : key === "recent" ? 3 : 20);
  psql(`insert into "PromoItem" (id, "companyId", name, "pointsCost", stock, "imageUrl") values ('p-${s}', '${companyId}', 'マグ', 1, 1, '${urlOf(paths.usedPromo)}');`);
  const file = (key, attached) =>
    psql(`insert into "PrivateFile" (id, "companyId", "uploadedByUserId", "attachedAt", "blobUrl", "encryptionKey", "contentType", "createdAt") values ('${key}${s}', '${companyId}', 'u-${s}', ${attached ? "now()" : "null"}, '${urlOf(paths[key])}', 'k', 'image/png', now() - interval '20 days');`);
  file("unsaved", false);
  file("currentId", true);
  file("previousId", true);
  file("markless", false);
  psql(`update "CompanyMembership" set "idDocumentFrontUrl"='/api/files/currentId${s}.png', "idDocumentBackUrl"='/api/files/markless${s}.png' where id='m-${s}';`);
  psql(`insert into "IdDocumentUploadHistory" (id, "membershipId", side, url) values ('h-${s}', 'm-${s}', 'front', '/api/files/previousId${s}.png');`);

  const counted = await run("count-orphan-files");
  log("数えるだけの時は、何も消さない", blobs.size === 10 && counted.deleted === 0 && counted.orphanImages === 1 && counted.beforeIdHistory === 1);

  await run("shift-request-digest");
  const has = (key) => blobs.has(paths[key]);
  log("差し替えた前の販促品の画像は消える", !has("oldPromo"));
  log("選んだだけで保存しなかったファイルは、記録ごと消える", !has("unsaved") && psql(`select count(*) from "PrivateFile" where id='unsaved${s}';`) === "0");
  log("登録されなかったメモの添付は消える", !has("note"));
  log("今の身分証は残る", has("currentId"));
  log("差し替えた前の身分証（履歴にあるもの）も残る", has("previousId"));
  log("保存した印が無くても、使われているものは残る", has("markless"));
  log("履歴を残す前の画像は、前の身分証かもしれないので残る", has("beforeHistory"));
  log("使っている販促品の画像は残る", has("usedPromo"));
  log("7日以内のものは残る", has("recent"));
  log("どの会社のものか分からないものは残る", has("unknown"));
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  psql(`update "_prisma_migrations" set finished_at = '${finishedAt}' where migration_name='${MIGRATION}';`);
  psql(`delete from "Company" where id='${companyId}';`);
  store.close();
}
console.log(process.exitCode ? "ORPHAN FILES SMOKE TEST FAILED" : "ORPHAN FILES SMOKE TEST PASSED");
process.exit();
