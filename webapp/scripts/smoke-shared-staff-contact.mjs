import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 掛け持ちのスタッフの住所・電話番号は会社ごとに持ち、別の会社からは見えない・書き換えられない。
// 氏名は全社共通なので、掛け持ちの人の分は会社側では変えられず、本人がアカウント設定で変える。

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

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const s = Date.now();
const newPage = async () => (await browser.newContext()).newPage();

async function register(page, slug, name) {
  await page.goto("http://localhost:3000/register");
  await fillPersonName(page, name);
  await page.fill("#email", `sc-${slug}-${s}@example.com`);
  await page.click("button[type=submit]");
  await page.waitForTimeout(500);
  await page.goto(extractMagicLinkFromLog());
  await page.waitForURL("http://localhost:3000/register/company");
}
async function registerCompany(page, slug) {
  await register(page, slug, `担当${slug}`);
  await page.fill("#name", `会社${slug}${s}`);
  await page.click("button[type=submit]");
  await page.waitForURL("http://localhost:3000/company");
  return psql(`select id from "Company" where name='会社${slug}${s}';`);
}
async function openNotes(page, staffName) {
  await page.goto("http://localhost:3000/company/roster");
  await page.locator("tbody tr", { hasText: staffName }).click();
  const panel = page.locator("div.fixed.inset-0.z-30").first();
  await panel.getByRole("button", { name: "社内メモ" }).click();
  await page.waitForTimeout(400);
  return panel;
}
async function saveContact(page, panel, address, phone) {
  await panel.locator("div.border-primary\\/40").getByRole("button", { name: "編集" }).click();
  await panel.locator('label:has-text("住所") input').fill(address);
  await panel.locator('label:has-text("電話番号") input').fill(phone);
  await panel.getByRole("button", { name: "保存する" }).click();
  await page.waitForTimeout(800);
}

try {
  const [a, b, staff] = [await newPage(), await newPage(), await newPage()];
  const companyA = await registerCompany(a, "a");
  const companyB = await registerCompany(b, "b");
  await register(staff, "staff", `掛持花子${s}`);
  const userId = psql(`select id from "User" where email='sc-staff-${s}@example.com';`);
  const join = (companyId) =>
    psql(`insert into "CompanyMembership" (id, "userId", "companyId", role, "createdAt") values (gen_random_uuid()::text, '${userId}', '${companyId}', 'STAFF', now());`);
  const contactOf = (companyId) =>
    psql(`select coalesce(address,'') || '/' || coalesce("phoneNumber",'') from "CompanyMembership" where "userId"='${userId}' and "companyId"='${companyId}';`);

  join(companyA);
  let panel = await openNotes(a, `掛持花子${s}`);
  log("1社だけの人の氏名は、会社が直せる", (await panel.getByRole("button", { name: "氏名・連絡先を編集" }).count()) === 1);
  await saveContact(a, panel, "東京都A区1-1", "090-1111-1111");
  log("住所・電話番号は、入れた会社の分として保存される", contactOf(companyA) === "東京都A区1-1/090-1111-1111");

  join(companyB);
  panel = await openNotes(b, `掛持花子${s}`);
  const seen = await panel.textContent();
  log("A社に届けた住所・電話番号は、B社には見えない", !seen.includes("東京都A区") && !seen.includes("090-1111-1111"));
  await saveContact(b, panel, "大阪府B市2-2", "080-2222-2222");
  log("B社が入れても、A社の分は書き換わらない", contactOf(companyA) === "東京都A区1-1/090-1111-1111" && contactOf(companyB) === "大阪府B市2-2/080-2222-2222");
  log("B社のメモに、A社の住所が履歴として残らない", psql(`select count(*) from "StaffNote" n join "CompanyMembership" m on m.id=n."membershipId" where m."companyId"='${companyB}';`) === "0");
  log(
    "掛け持ちの人の氏名は、会社側では変えられないと出る",
    (await panel.getByRole("button", { name: "氏名・連絡先を編集" }).count()) === 0 && seen.includes("氏名は本人がアカウント設定で変更できます"),
  );

  // 編集画面を開いたまま掛け持ちになった場合も、保存で弾く
  psql(`delete from "CompanyMembership" where "userId"='${userId}' and "companyId"='${companyB}';`);
  panel = await openNotes(a, `掛持花子${s}`);
  await panel.getByRole("button", { name: "氏名・連絡先を編集" }).click();
  await fillPersonName(panel, "勝手な名前");
  join(companyB);
  await panel.getByRole("button", { name: "保存", exact: true }).click();
  await panel.getByText("変更できませんでした。").waitFor({ timeout: 10000 });
  log("画面を開いた後に掛け持ちになっても、氏名は変えられない", psql(`select name from "User" where id='${userId}';`) === `掛持花子${s}`);

  await staff.goto("http://localhost:3000/account");
  await staff.getByRole("button", { name: "氏名を変更する" }).click();
  await fillPersonName(staff, `掛持はなこ${s}`);
  await staff.getByRole("button", { name: "変更する", exact: true }).first().click();
  await staff.getByText("氏名を変更しました。").waitFor({ timeout: 10000 });
  log("本人はアカウント設定で氏名を変えられる", psql(`select name from "User" where id='${userId}';`) === `掛持はなこ${s}`);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
console.log(process.exitCode ? "SHARED STAFF CONTACT SMOKE TEST FAILED" : "SHARED STAFF CONTACT SMOKE TEST PASSED");
