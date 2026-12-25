import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { createDecipheriv } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 身分証は暗号化して置かれ、置き場所のURLだけでは読めない。開けるのは本人と、その会社の担当者だけ。
// 保管庫（Vercel Blob）の代わりをこのテストの中で動かすので、開発サーバーは次の環境変数を付けて起動しておく：
//   VERCEL_BLOB_API_URL=http://localhost:4010 BLOB_READ_WRITE_TOKEN=vercel_blob_rw_teststore_x

function log(label, ok) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}`);
  if (!ok) process.exitCode = 1;
}
function psql(sql) {
  return execSync(`PGPASSWORD=postgres psql -h localhost -U postgres -d teera -t -A -c "${sql.replace(/"/g, '\\"')}"`)
    .toString()
    .split("\n")
    .filter((line) => !/^(INSERT|UPDATE|DELETE)\s/.test(line))
    .join("\n")
    .trim();
}

const blobs = new Map();
const store = createServer((req, res) => {
  const url = new URL(req.url, "http://localhost:4010");
  if (req.method === "PUT") {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const pathname = `${url.searchParams.get("pathname") ?? url.pathname.slice(1)}-${blobs.size}`;
      blobs.set(`/${pathname}`, Buffer.concat(chunks));
      const blobUrl = `http://localhost:4010/${pathname}`;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ url: blobUrl, downloadUrl: blobUrl, pathname, contentType: "application/octet-stream", contentDisposition: "inline", etag: "x" }));
    });
    return;
  }
  const body = blobs.get(url.pathname);
  res.statusCode = body ? 200 : 404;
  res.end(body);
}).listen(4010);

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const s = Date.now();
const png = readFileSync(new URL("../public/logo-64.png", import.meta.url));
const newPage = async () => (await browser.newContext()).newPage();

async function registerCompany(page, slug) {
  await page.goto("http://localhost:3000/register");
  await fillPersonName(page, `担当${slug}`);
  await page.fill("#email", `pf-${slug}-${s}@example.com`);
  await page.click("button[type=submit]");
  await page.waitForTimeout(500);
  await page.goto(extractMagicLinkFromLog());
  await page.waitForURL("http://localhost:3000/register/company");
  await page.fill("#name", `会社${slug}${s}`);
  await page.click("button[type=submit]");
  await page.waitForURL("http://localhost:3000/company");
  return psql(`select id from "Company" where name='会社${slug}${s}';`);
}
async function joinAsStaff(page, slug, companyId, adminSlug) {
  psql(`insert into "InviteToken" (id, token, kind, "companyId", "targetRole", "createdByUserId", "expiresAt") select gen_random_uuid()::text, 'pf-${slug}-${s}', 'STAFF', '${companyId}', 'STAFF', u.id, now() + interval '1 day' from "User" u where u.email='pf-${adminSlug}-${s}@example.com';`);
  await page.goto(`http://localhost:3000/register?invite=pf-${slug}-${s}`);
  await fillPersonName(page, `スタッフ${slug}`);
  await page.fill("#email", `pf-${slug}-${s}@example.com`);
  await page.click("button[type=submit]");
  await page.waitForTimeout(500);
  await page.goto(extractMagicLinkFromLog());
  await page.waitForURL(new RegExp("/invite/"));
  await page.click("text=参加する");
  await page.waitForURL("http://localhost:3000/staff");
}

try {
  const [admin, other, subject, colleague] = [await newPage(), await newPage(), await newPage(), await newPage()];
  const companyId = await registerCompany(admin, "a");
  await registerCompany(other, "b");
  await joinAsStaff(subject, "subject", companyId, "a");
  await joinAsStaff(colleague, "colleague", companyId, "a");

  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=スタッフsubject");
  await admin.waitForTimeout(600);
  const panel = admin.locator("div.fixed.inset-0").last();
  await panel.getByRole("button", { name: "契約書管理" }).click();
  await panel.getByRole("button", { name: "アップロード" }).click();
  const modal = admin.locator("div.fixed.inset-0.z-40").last();
  await modal.locator('input[type="file"]').first().setInputFiles({ name: "id.png", mimeType: "image/png", buffer: png });
  await admin.waitForTimeout(2500);

  const url = psql(`select "idDocumentFrontUrl" from "CompanyMembership" m join "User" u on u.id=m."userId" where u.email='pf-subject-${s}@example.com';`);
  log("身分証は、権限を確かめるURLで保存される", /^\/api\/files\/\w+\.png$/.test(url));
  log("画面で今入れた画像が見える", await modal.locator("img").first().evaluate((img) => img.complete && img.naturalWidth > 0));
  const raw = [...blobs.values()];
  log("置き場所にあるのは暗号化されたもので、元の画像は含まれない", raw.length === 1 && !raw[0].includes(png.subarray(0, 8)) && !raw[0].includes(png.subarray(40, 80)));

  const open = async (page) => page.request.get(`http://localhost:3000${url}`, { maxRedirects: 0 });
  const adminRes = await open(admin);
  log("その会社の担当者は、元の画像のまま開ける", adminRes.status() === 200 && (await adminRes.body()).equals(png) && adminRes.headers()["content-type"] === "image/png");
  log("本人も開ける", (await open(subject)).status() === 200);
  log("同じ会社の別のスタッフは開けない", (await open(colleague)).status() === 403);
  log("別の会社の管理者は開けない", (await open(other)).status() === 403);
  const guest = await open(await newPage());
  log("ログインしていないと開けない", guest.status() >= 300 && guest.status() < 400 && guest.headers().location.includes("/login"));

  const post = (page, name, mimeType, extra = {}) =>
    page.request.post("http://localhost:3000/api/upload", { multipart: { file: { name, mimeType, buffer: png }, ...extra } }).then((r) => r.json());
  const html = await post(colleague, "x.html", "text/html");
  const htmlRes = await colleague.request.get(`http://localhost:3000${html.url}`);
  log("画像・PDF以外は、このサイトの中で開かずダウンロードになる", htmlRes.headers()["content-type"] === "application/octet-stream" && htmlRes.headers()["content-disposition"] === "attachment");
  log("保存前のファイルは、管理者でもアップロードした本人でなければ開けない", (await admin.request.get(`http://localhost:3000${html.url}`)).status() === 403);
  const promo = await post(admin, "mug.png", "image/png", { visibility: "public" });
  log("販促品の画像は今まで通り公開のURL", promo.url.startsWith("http://localhost:4010/"));

  // --- 社内メモの添付：ブラウザで暗号化してから保管庫へ送る ---
  let sent = null;
  let registered = null;
  await admin.route("**/api/note-attachments/upload", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        type: "blob.generate-client-token",
        clientToken: `vercel_blob_client_teststore_${Buffer.from(JSON.stringify({ validUntil: Date.now() + 60000 })).toString("base64")}`,
      }),
    }),
  );
  await admin.route(/vercel\.com\/api\/blob/, (route) => {
    sent = route.request().postDataBuffer();
    const pathname = `note-attachments/pf-${s}.bin`;
    const blobUrl = `https://teststore.public.blob.vercel-storage.com/${pathname}`;
    return route.fulfill({
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify({ url: blobUrl, downloadUrl: blobUrl, pathname, contentType: "application/octet-stream", contentDisposition: "inline", etag: "x" }),
    });
  });
  admin.on("request", (r) => {
    if (r.url().endsWith("/api/note-attachments/register")) registered = r.postDataJSON();
  });
  await admin.goto("http://localhost:3000/company/roster");
  await admin.locator("tbody tr", { hasText: "スタッフsubject" }).click();
  const notePanel = admin.locator("div.fixed.inset-0.z-30").first();
  await notePanel.getByRole("button", { name: "社内メモ" }).click();
  await notePanel.getByRole("button", { name: "＋メモ作成" }).click();
  const form = admin.locator("div.fixed.inset-0.z-40").last();
  await form.locator('input[type="file"]').setInputFiles({ name: "memo.png", mimeType: "image/png", buffer: png });
  await form.getByText("memo.png").waitFor({ timeout: 10000 });
  log("メモの添付も、元の画像のままでは送られない", Boolean(sent) && sent.length === png.length + 28 && !sent.includes(png.subarray(0, 8)));
  await form.getByRole("button", { name: "作成", exact: true }).click();
  await admin.waitForTimeout(1200);
  const [attachmentId, attachmentUrl] = psql(
    `select a.id, a.url from "NoteAttachment" a join "StaffNote" n on n.id=a."staffNoteId" join "CompanyMembership" m on m.id=n."membershipId" where m."companyId"='${companyId}';`,
  ).split("|");
  log("メモには、保管庫のURLではなく権限を確かめるURLが入る", /^\/api\/files\/\w+\.png$/.test(attachmentUrl ?? ""));
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(registered.key, "base64"), sent.subarray(0, 12));
  decipher.setAuthTag(sent.subarray(12, 28));
  log("預けた鍵で元の画像に戻る", Buffer.concat([decipher.update(sent.subarray(28)), decipher.final()]).equals(png));

  // サーバーは本物の保管庫へ取りに行けないので、置き場所だけこのテストの保管庫に付け替える
  blobs.set("/note", sent);
  psql(`update "PrivateFile" set "blobUrl"='http://localhost:4010/note' where "blobUrl" like '%/pf-${s}.bin';`);
  const noteUrl = `http://localhost:3000/api/note-attachments/${attachmentId}`;
  const noteRes = await admin.request.get(noteUrl);
  log("本部は、メモの添付を元の画像のまま開ける", noteRes.status() === 200 && (await noteRes.body()).equals(png));
  log("スタッフ本人も別の会社も、社内メモの添付は開けない", (await subject.request.get(noteUrl)).status() === 403 && (await other.request.get(noteUrl)).status() === 403);
  log("メモの権限を通らない別の入口からは開けない", (await admin.request.get(`http://localhost:3000${attachmentUrl}`)).status() === 403);
  const again = await admin.request.post("http://localhost:3000/api/note-attachments/register", { data: { ...registered, blobUrl: "http://localhost:4010/note" } });
  log("保管庫以外のURLは登録できない", again.status() === 400);

  console.log(process.exitCode ? "PRIVATE FILES SMOKE TEST HAD FAILURES" : "PRIVATE FILES SMOKE TEST PASSED");
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
  store.close();
}
