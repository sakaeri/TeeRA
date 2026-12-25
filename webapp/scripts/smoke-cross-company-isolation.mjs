import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 2社を掛け持ちしているスタッフに、重なりを確認のうえシフトを作っても、他社のシフトは消えない。
// 重なりの確認で他社のシフトの備考がブラウザに送られない。本アカウントは「仮アカウントの引き継ぎ」で別人に渡せない。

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
const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
const s = Date.now();
try {
  await page.goto("http://localhost:3000/register");
  await fillPersonName(page, "担当者");
  await page.fill("#email", `xco-${s}@example.com`);
  await page.click("button[type=submit]");
  await page.waitForTimeout(400);
  await page.goto(extractMagicLinkFromLog());
  await page.waitForURL("http://localhost:3000/register/company");
  await page.fill("#name", `掛け持ち${s}`);
  await page.click("button[type=submit]");
  await page.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='掛け持ち${s}';`);
  const staffId = psql(`insert into "User" (id, email, "passwordHash", name, "updatedAt") values (gen_random_uuid()::text, 'xco-st-${s}@example.com', 'x', '掛け持ちさん', now()) returning id;`);
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role) values (gen_random_uuid()::text, '${staffId}', '${companyId}', 'STAFF');`);
  const ym = psql(`select to_char(date_trunc('month', (now() at time zone 'Asia/Tokyo')) + interval '1 month', 'YYYY-MM');`);
  const [d10, d12] = [`${ym}-10`, `${ym}-12`];
  psql(`insert into "ShiftRequest" (id, "staffUserId", "companyId", desire, dates, status, note) values (gen_random_uuid()::text, '${staffId}', '${companyId}', 'WORK', ARRAY['${d10}','${d12}']::date[], 'PENDING', '早番希望') returning id;`);
  // 12日には、自社のシフトと他社のシフトの両方がある
  const otherId = psql(`insert into "Company" (id, name, "updatedAt") values (gen_random_uuid()::text, '他社${s}', now()) returning id;`);
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role, "createdAt") values (gen_random_uuid()::text, '${staffId}', '${otherId}', 'STAFF', now() - interval '1 day');`);
  const addShift = (cid, start, end) =>
    psql(`insert into "Shift" (id, "companyId", "staffUserId", source, date, "startTime", "endTime", note, "createdVia", "updatedAt") values (gen_random_uuid()::text, '${cid}', '${staffId}', 'INHOUSE', '${d12}', '${start}', '${end}', 'secret-note-${s}', 'ASSIGN', now()) returning id;`);
  const ownShift = addShift(companyId, "09:00", "12:00");
  const otherShift = addShift(otherId, "13:00", "18:00");

  await page.goto(`http://localhost:3000/company/calendar?date=${d10}`);
  await page.waitForTimeout(2500);
  await page.locator("li", { hasText: "掛け持ちさんさん" }).getByRole("button", { name: "シフト作成" }).click();
  const modal = page.locator("div.fixed.inset-0.z-20").last();
  await modal.getByRole("button", { name: /社内（自社スタッフとして勤務）/ }).click();
  await modal.getByRole("button", { name: "業務内容を選ばずに次へ" }).click();
  await modal.getByText("日付を選択（複数選択可）").waitFor();
  await modal.getByRole("button", { name: "12", exact: true }).click();
  await modal.getByRole("button", { name: "次へ" }).click();
  await modal.getByText("内容を確認してください").waitFor();
  const response = page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/company/calendar"));
  await modal.getByRole("button", { name: /件のシフトを作成|シフトを作成する|作成する/ }).last().click();
  const answer = await (await response).text();
  await modal.getByText("他のシフトと重複している日があります。").waitFor();
  log("確認の返事に重なったシフトは入っているが、備考の中身は入っていない", answer.includes(otherShift) && !answer.includes(`secret-note-${s}`));
  const text = await modal.innerText();
  log("他社のシフトだけ「そのまま残ります」と出る", (text.match(/そのまま残ります/g) ?? []).length === 1);
  await page.screenshot({ path: "/tmp/xco-conflict.png" });

  await modal.getByText("スタッフ本人と確認済み").click();
  await modal.getByRole("button", { name: "重複を確認のうえ作成する" }).click();
  await page.getByText("他のシフトと重複している日があります。").waitFor({ state: "detached" });
  const status = (id) => psql(`select status from "Shift" where id='${id}';`);
  log("他社のシフトは確定のまま残る", status(otherShift) === "CONFIRMED");
  log("自社のシフトは新しいシフトに入れ替わる", status(ownShift) === "SUPERSEDED");

  // 本アカウント宛ての「仮アカウントの引き継ぎ」の招待は、残っていても使えない
  psql(`insert into "InviteToken" (id, token, kind, "companyId", "targetRole", "upgradeProxyUserId", "createdByUserId", "expiresAt") select gen_random_uuid()::text, 'xco-${s}', 'STAFF', '${companyId}', 'STAFF', '${staffId}', u.id, now() + interval '1 day' from "User" u where u.email='xco-${s}@example.com';`);
  const other = await (await browser.newContext()).newPage();
  await other.goto("http://localhost:3000/register?invite=xco-" + s);
  await fillPersonName(other, "別の人");
  await other.fill("#email", `xco-new-${s}@example.com`);
  await other.click("button[type=submit]");
  await other.waitForTimeout(600);
  await other.goto(extractMagicLinkFromLog());
  await other.waitForURL(new RegExp("/invite/"));
  await other.click("text=参加する");
  await other.waitForTimeout(2500);
  log("本アカウントは別人に引き継がれない", psql(`select count(*) from "CompanyMembership" where "userId"='${staffId}';`) === "2");

  console.log(process.exitCode ? "CROSS COMPANY ISOLATION SMOKE TEST HAD FAILURES" : "CROSS COMPANY ISOLATION SMOKE TEST PASSED");
} catch (e) {
  console.error(e);
  await page.screenshot({ path: "/tmp/xco-fail.png" }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
}
