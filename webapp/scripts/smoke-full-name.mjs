import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";

// 氏名は「姓」「名」の両方がそろわないと登録・変更できない（名字だけの登録を防ぐ）

function log(label, ok) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}`);
  if (!ok) process.exitCode = 1;
}
const psql = (sql) =>
  execSync(`PGPASSWORD=postgres psql -h localhost -U postgres -d teera -t -A -c "${sql.replace(/"/g, '\\"')}"`).toString().trim();

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
const email = `fullname-${Date.now()}@example.com`;
const nameOf = () => psql(`select name from "User" where email='${email}';`);
const family = page.locator('input[name="familyName"]');
const given = page.locator('input[name="givenName"]');

try {
  await page.goto("http://localhost:3000/register?as=company");
  await page.fill("#companyName", "氏名確認株式会社");
  await page.fill("#phoneNumber", "03-1234-5678");
  await page.check('[name="isCompanyManager"]');
  await family.fill("山田");
  await page.fill("#email", email);
  await page.click("button[type=submit]");
  await page.waitForTimeout(800);
  log("名字だけでは登録に進めない", nameOf() === "");

  // 空白だけの「名」はブラウザの必須チェックを通るので、サーバーで弾く
  await given.fill("　");
  await page.click("button[type=submit]");
  await page.getByText("姓と名の両方を入力してください。").waitFor({ timeout: 10000 });
  log("「名」が空白だけでも登録できず、理由が出る", nameOf() === "");
  log("入れた名字は消えない", (await family.inputValue()) === "山田");

  await given.fill("太郎");
  await page.click("button[type=submit]");
  await page.getByText("確認メールを送信しました").waitFor({ timeout: 10000 });
  log("日本の名前はつなげて保存される", nameOf() === "山田太郎");

  await page.goto(extractMagicLinkFromLog());
  await page.waitForURL("http://localhost:3000/register/company");
  await page.fill("#name", "氏名確認株式会社");
  await page.click("button[type=submit]");
  await page.waitForURL("http://localhost:3000/company");

  await page.goto("http://localhost:3000/account");
  await page.getByRole("button", { name: "氏名を変更する" }).click();
  const save = page.getByRole("button", { name: "変更する", exact: true }).first();
  await family.fill("Smith");
  log("アカウント設定でも、片方だけでは変更できない", await save.isDisabled());
  await given.fill("John");
  await save.click();
  await page.getByText("氏名を変更しました。").waitFor({ timeout: 10000 });
  log("ローマ字の名前は間を空けて保存される", nameOf() === "Smith John");

  await page.goto("http://localhost:3000/company/roster");
  await page.click("text=＋スタッフを追加");
  await page.click("text=仮アカウントを作成");
  await family.fill("仮名");
  const create = page.getByRole("button", { name: "作成", exact: true }).last();
  log("会社が仮アカウントを作る時も、片方だけでは作れない", await create.isDisabled());
  await given.fill("花子");
  await create.click();
  await page.waitForTimeout(1000);
  log("両方入れると仮アカウントを作れる", (await page.getByText("仮名花子").count()) > 0);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
console.log(process.exitCode ? "FULL NAME SMOKE TEST FAILED" : "FULL NAME SMOKE TEST PASSED");
