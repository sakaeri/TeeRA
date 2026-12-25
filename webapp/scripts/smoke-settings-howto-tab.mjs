import { chromium } from "playwright-core";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

const browser = await chromium.launch({
  executablePath: "/opt/pw-browsers/chromium",
});
const page = await browser.newPage();
const email = `howto-smoke-${Date.now()}@example.com`;

function log(label, ok) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}`);
  if (!ok) process.exitCode = 1;
}

try {
  await page.goto("http://localhost:3000/register");
  await fillPersonName(page, "ハウツー太郎");
  await page.fill("#email", email);
  await page.click("button[type=submit]");
  await page.waitForTimeout(400);
  await page.goto(extractMagicLinkFromLog());
  await page.waitForURL("http://localhost:3000/register/company");
  await page.fill("#name", "ハウツーテスト株式会社");
  await page.click("button[type=submit]");
  await page.waitForURL("http://localhost:3000/company");

  await page.click("text=設定");
  await page.waitForURL("http://localhost:3000/company/settings");
  await page.click("text=使い方");
  await page.waitForTimeout(800);
  const body = await page.textContent("body");
  // 上には「使い方マニュアルを印刷する」「権限ごとの機能」「ホーム画面に追加」のボタン（権限・ホームはポップアップ）
  log("「このページを印刷する」の枠はない", !(await page.getByText("このページを印刷する").isVisible().catch(() => false)));
  log("権限の表は画面には出さない（印刷用）", !(await page.getByText("権限ごとに使える機能").isVisible()));
  await page.getByRole("button", { name: "権限ごとの機能" }).click();
  const roles = page.getByTestId("role-permissions");
  log("権限ごとの機能はポップアップ（最初は本部管理者）", (await roles.innerText()).includes("全社"));
  await roles.getByRole("tab", { name: "リーダー" }).click();
  const leaderText = await roles.innerText();
  log("役職を押すとその役職の分だけ出る", leaderText.includes("閲覧も不可") && !leaderText.includes("全社"));
  await page.getByRole("dialog").getByRole("button", { name: "閉じる" }).click();
  await page.getByRole("button", { name: "ホーム画面に追加" }).click();
  log("ホーム画面に追加はポップアップ", (await page.getByRole("dialog").innerText()).includes("iPhone"));
  await page.getByRole("dialog").getByRole("button", { name: "閉じる" }).click();
  await page.emulateMedia({ media: "print" });
  log("印刷すると権限ごとの機能・ホーム画面に追加も載る", (await page.getByText("権限ごとに使える機能").isVisible()) && (await page.getByText("スマートフォンのホーム画面に追加する").isVisible()));
  await page.emulateMedia({ media: "screen" });
  for (const title of ["シフト希望を確認する", "募集を出す", "有給休暇を管理する", "ダッシュボードで「やること」を確認する", "通知・ログイン方法を設定する", "シフト外の勤務を報告してもらう", "業務内容ごとのキャンセル規定を決める", "依頼主に取り消された時", "スタッフにお知らせを出す", "依頼主とシフトを共有する", "「勤務終了」を押し忘れた時", "締め日にまとめて", "Tee・プラン"]) {
    log(`howto section shown: ${title}`, body.includes(title));
  }
  const brokenImages = await page.$$eval("img[src^='/howto/']", (imgs) => imgs.filter((i) => !i.complete || i.naturalWidth === 0).map((i) => i.src));
  log("all howto images load", brokenImages.length === 0);

  // スマホ（ホーム画面のアプリでは印刷が効かない）では、マニュアルのPDFをアプリ内で開く
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: /使い方マニュアルを印刷する/ }).click();
  await page.waitForURL(/\/pdf-view\?src=%2Fhowto%2Fmanual\.pdf/, { timeout: 15000 });
  await page.locator("canvas").first().waitFor({ timeout: 30000 });
  log("スマホでは「印刷する」でマニュアルのPDFが開く", (await page.locator("canvas").count()) > 0);
  log("マニュアルのPDFは保存・共有できる", (await page.getByRole("button", { name: "保存・共有" }).count()) === 1);
  // 見本のPDFには保存・共有を出さない
  await page.goto("http://localhost:3000/pdf-view?src=%2Fhowto%2Fmanual.pdf&sample=1");
  await page.getByText("見本", { exact: true }).waitFor({ timeout: 15000 });
  log("見本のPDFには保存・共有のボタンが出ない", (await page.getByRole("button", { name: "保存・共有" }).count()) === 0);

  console.log(process.exitCode ? "HOWTO TAB SMOKE TEST HAD FAILURES" : "HOWTO TAB SMOKE TEST PASSED");
} catch (err) {
  console.error("HOWTO TAB SMOKE TEST FAILED", err);
  await page.screenshot({ path: "/tmp/smoke-settings-howto-tab-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
