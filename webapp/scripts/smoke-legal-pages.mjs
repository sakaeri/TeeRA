import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 利用規約・プライバシーポリシー・特定商取引法に基づく表記：
// ・ログインしなくても見られる
// ・LPの下・アカウント設定・各ページの下からリンクがある
// ・登録画面に「押すと同意したものとします」が出て、登録すると同意した版と日時が残る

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

try {
  for (const [path, title, word] of [
    ["/terms", "利用規約", "販促品として登録してはなりません"],
    ["/privacy", "プライバシーポリシー", "本人確認書類の画像"],
    ["/tokushoho", "特定商取引法に基づく表記", "1Teeあたり"],
  ]) {
    await page.goto(`http://localhost:3000${path}`);
    log(`${title}はログインしなくても見られる`, page.url().endsWith(path), page.url());
    log(`${title}の見出しと中身が出る`, (await page.getByRole("heading", { level: 1 }).textContent()) === title && (await page.textContent("main")).includes(word));
    log(`${title}の下に3つのページへのリンクがある`, (await page.getByRole("navigation", { name: "規約とポリシー" }).getByRole("link").count()) === 3);
  }
  log("特商法に有料プランの料金が出る", (await page.textContent("main")).includes("スタンダードプラン 3,980円"));

  await page.goto("http://localhost:3000/");
  const lpNav = page.getByRole("navigation", { name: "規約とポリシー" });
  log("LPの下に利用規約・プライバシーポリシー・特商法のリンクがある", (await lpNav.getByRole("link", { name: "利用規約" }).count()) === 1 && (await lpNav.getByRole("link", { name: "特定商取引法に基づく表記" }).count()) === 1);

  await page.goto("http://localhost:3000/register?as=company");
  const terms = page.getByTestId("register-terms");
  log("登録画面に「押すと利用規約とプライバシーポリシーに同意」が出る", (await terms.textContent()).includes("同意したものとします"));
  log("登録画面から利用規約・プライバシーポリシーを開ける", (await terms.getByRole("link", { name: "利用規約" }).getAttribute("href")) === "/terms" && (await terms.getByRole("link", { name: "プライバシーポリシー" }).getAttribute("href")) === "/privacy");
  const email = `legal-${suffix}@example.com`;
  await page.fill("#companyName", "規約確認株式会社");
  await page.fill("#phoneNumber", "03-1234-5678");
  await page.check('[name="isCompanyManager"]');
  await fillPersonName(page, "規約確認");
  await page.fill("#email", email);
  await page.click("button[type=submit]");
  await page.getByText("確認メールを送信しました").waitFor({ timeout: 30000 });
  log("登録すると同意した版と日時が残る", psql(`select "termsAcceptedVersion" || '|' || ("termsAcceptedAt" is not null)::text from "User" where email='${email}';`) === "2026-12-06|true");

  await page.goto(extractMagicLinkFromLog());
  await page.waitForURL("http://localhost:3000/register/company");
  await page.fill("#name", `規約確認株式会社${suffix}`);
  await page.click("button[type=submit]");
  await page.waitForURL("http://localhost:3000/company");
  await page.goto("http://localhost:3000/account");
  log("アカウント設定の下にリンクがある", (await page.getByRole("navigation", { name: "規約とポリシー" }).getByRole("link").count()) === 3);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
console.log(process.exitCode ? "LEGAL PAGES SMOKE TEST FAILED" : "LEGAL PAGES SMOKE TEST PASSED");
