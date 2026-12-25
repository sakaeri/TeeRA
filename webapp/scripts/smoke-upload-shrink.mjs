import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { insertUploadedFile } from "./_lib/privateFile.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// スマホの大きな写真（4.5MB超）でも身分証などをアップロードできる：
// ・画像はブラウザで縮小してから送る（サーバーが受け取れるのは約4.5MBまで）
// ・日本語のファイル名でも送れる
// ・サーバーが413（大きすぎ）を返した時は日本語で理由を出す

function log(label, ok, detail) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${!ok && detail !== undefined ? ` — ${detail}` : ""}`);
  if (!ok) process.exitCode = 1;
}
function psql(sql) {
  return execSync(`PGPASSWORD=postgres psql -h localhost -U postgres -d teera -t -A -c "${sql.replace(/"/g, '\\"')}"`)
    .toString()
    .trim();
}

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const page = await (await browser.newContext()).newPage();
const suffix = Date.now();
const companyName = `写真縮小確認${suffix}`;

try {
  // 4000×3000のノイズ写真（JPEGでも大きくなる）をブラウザで作る
  await page.goto("about:blank");
  const bigJpegBase64 = await page.evaluate(async () => {
    const c = document.createElement("canvas");
    c.width = 4000;
    c.height = 3000;
    const ctx = c.getContext("2d");
    const img = ctx.createImageData(c.width, c.height);
    for (let i = 0; i < img.data.length; i++) img.data[i] = (Math.random() * 256) | 0;
    ctx.putImageData(img, 0, 0);
    const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.95));
    const buf = new Uint8Array(await blob.arrayBuffer());
    let s = "";
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(s);
  });
  const bigJpeg = Buffer.from(bigJpegBase64, "base64");
  log("元の写真は4.5MBを超える", bigJpeg.length > 4.5 * 1024 * 1024, bigJpeg.length);

  await page.goto("http://localhost:3000/register");
  await fillPersonName(page, "写真本部");
  await page.fill("#email", `shrink-${suffix}@example.com`);
  await page.click("button[type=submit]");
  await page.waitForTimeout(400);
  await page.goto(extractMagicLinkFromLog());
  await page.waitForURL("http://localhost:3000/register/company");
  await page.fill("#name", companyName);
  await page.click("button[type=submit]");
  await page.waitForURL("http://localhost:3000/company");

  await page.goto("http://localhost:3000/company/roster");
  await page.click("text=＋スタッフを追加");
  await page.click("text=仮アカウントを作成");
  await fillPersonName(page, "写真花子");
  await page.getByRole("button", { name: "作成", exact: true }).click();
  await page.waitForTimeout(600);

  // 送られた中身を確かめる（実際のストレージには繋がない）
  const sent = [];
  let status = 200;
  await page.route("**/api/upload", async (route) => {
    const body = route.request().postDataBuffer() ?? Buffer.alloc(0);
    sent.push(body);
    if (status === 413) return route.fulfill({ status: 413, contentType: "text/plain", body: "Request Entity Too Large" });
    const uploaderEmail = `shrink-${suffix}@example.com`;
    const companyId = psql(`select m."companyId" from "CompanyMembership" m join "User" u on u.id=m."userId" where u.email='${uploaderEmail}';`);
    const url = insertUploadedFile(psql, { companyId, uploaderEmail, ext: "jpg" });
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ url }) });
  });

  await page.goto("http://localhost:3000/company/roster");
  await page.click("text=写真花子");
  await page.waitForTimeout(400);
  const panel = page.locator("div.fixed.inset-0").last();
  await panel.getByRole("button", { name: "契約書管理" }).click();
  await page.waitForTimeout(300);
  await panel.getByRole("button", { name: "アップロード" }).click();
  await page.waitForTimeout(200);
  const modal = page.locator("div.fixed.inset-0.z-40").last();
  await modal.locator('input[type="file"]').first().setInputFiles({ name: "免許証の表.jpg", mimeType: "image/jpeg", buffer: bigJpeg });
  await page.waitForFunction(() => !document.body.textContent.includes("アップロード中"), null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(300);
  const first = sent[0];
  log("大きな写真でもアップロードが送られる", Boolean(first));
  log("送る前に4MB以下へ縮小される", first && first.length < 4 * 1024 * 1024, first?.length);
  log("縮小した写真はJPEGで送られる", first && first.includes(Buffer.from("Content-Type: image/jpeg")));
  log("エラーは出ない", !(await modal.textContent()).includes("失敗") && !(await modal.textContent()).includes("大きすぎ"));

  // サーバーが413を返したら日本語で理由を出す
  status = 413;
  await modal.locator('input[type="file"]').nth(1).setInputFiles({
    name: "back.png",
    mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"),
  });
  await page.waitForTimeout(800);
  log("413の時は「ファイルが大きすぎます（4MBまで）」と出る", (await modal.textContent()).includes("ファイルが大きすぎます（4MBまで）"));
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
console.log(process.exitCode ? "UPLOAD SHRINK SMOKE TEST FAILED" : "UPLOAD SHRINK SMOKE TEST PASSED");
