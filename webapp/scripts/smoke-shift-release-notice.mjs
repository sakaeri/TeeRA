import { chromium } from "playwright-core";
import { loginViaEmail } from "./_lib/login.mjs";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 会社がシフトを解除した・勤務先を振り替えた時に、スタッフ側で黙って消えないこと：
// ・「休みにする」＋通知ありで、スタッフのお知らせに「…のシフトはなくなりました（休み）」が残る
// ・スタッフのカレンダーの日付に「休み」が出て、タップすると「〇〇のシフトはなくなりました」と出る
// ・通知のチェックを外すとお知らせは出ないが、カレンダーの「休み」は出る
// ・別の勤務先に振り替えた時は、お知らせに「勤務先が変わりました」が残り、カレンダーには新しいシフトだけ出る（「休み」は出さない）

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
const staffPage = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
const s = Date.now();
try {
  await page.goto("http://localhost:3000/register");
  await fillPersonName(page, "担当者");
  await page.fill("#email", `srn-${s}@example.com`);
  await page.click("button[type=submit]");
  await page.waitForTimeout(400);
  await page.goto(extractMagicLinkFromLog());
  await page.waitForURL("http://localhost:3000/register/company");
  await page.fill("#name", `解除通知${s}`);
  await page.click("button[type=submit]");
  await page.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='解除通知${s}';`);
  psql(`update "Company" set "agencyEnabled"=true where id='${companyId}';`);
  const relA = psql(`with ins as (insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "clientCompanyId", "proxyName", status, "createdAt") values (gen_random_uuid()::text, '${companyId}', '${companyId}', null, 'Aゴルフ場', 'ACTIVE', now()) returning id) select id from ins;`);
  psql(`insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "clientCompanyId", "proxyName", status, "createdAt") values (gen_random_uuid()::text, '${companyId}', '${companyId}', null, 'Bゴルフ場', 'ACTIVE', now());`);
  const staffEmail = `srn-staff-${s}@example.com`;
  const staffId = psql(`insert into "User" (id, email, name, "updatedAt") values (gen_random_uuid()::text, '${staffEmail}', '田中', now()) returning id;`);
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role) values (gen_random_uuid()::text, '${staffId}', '${companyId}', 'STAFF');`);
  // 月をまたがないよう、今月の中の日を使う（明日・明後日・その次。月末なら今月の前の日）
  const days = psql(`select string_agg(to_char(d, 'YYYY-MM-DD'), ',') from (select (now() at time zone 'Asia/Tokyo')::date + i as d from generate_series(1, 3) i) x;`).split(",");
  const sameMonth = days.every((d) => d.slice(0, 7) === days[0].slice(0, 7));
  const [d1, d2, d3] = sameMonth ? days : psql(`select string_agg(to_char(d, 'YYYY-MM-DD'), ',') from (select (now() at time zone 'Asia/Tokyo')::date - i as d from generate_series(1, 3) i) x;`).split(",");
  const addShift = (date) =>
    psql(`with ins as (insert into "Shift" (id, "companyId", "staffUserId", source, date, "startTime", "endTime", status, "createdVia", "companyRelationshipId", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'CLIENT', '${date}', '09:00', '18:00', 'CONFIRMED', 'ASSIGN', '${relA}', now()) returning id) select id from ins;`);
  const sh1 = addShift(d1);
  const sh2 = addShift(d2);
  const sh3 = addShift(d3);

  const openCancel = async (date) => {
    await page.goto(`http://localhost:3000/company/calendar?date=${date}`);
    await page.waitForTimeout(2500);
    await page.getByRole("button", { name: "シフトを解除" }).first().click();
    return page.locator("div.fixed.inset-0.z-20").last();
  };
  const noticeCount = (like) => psql(`select count(*) from "StaffNotice" where "staffUserId"='${staffId}' and message like '%${like}%';`);

  // ① 休みにする＋通知あり
  {
    const modal = await openCancel(d1);
    await modal.getByRole("radio", { name: "自社都合" }).check();
    await modal.getByTestId("cancel-shift-confirm").click();
    await page.waitForTimeout(2000);
  }
  log("① シフトが解除される", psql(`select status from "Shift" where id='${sh1}';`) === "CANCELLED");
  log("① スタッフのお知らせに「シフトはなくなりました（休み）」が残る", noticeCount("Aゴルフ場のシフトはなくなりました（休み）") === "1");

  // ② 通知のチェックを外して休みにする
  {
    const modal = await openCancel(d2);
    await modal.getByRole("radio", { name: "自社都合" }).check();
    await modal.getByRole("checkbox", { name: /と通知する/ }).uncheck();
    await modal.getByTestId("cancel-shift-confirm").click();
    await page.waitForTimeout(2000);
  }
  log("② 通知を外すとお知らせは増えない", noticeCount("シフトはなくなりました") === "1");

  // ③ 別の勤務先に振り替える
  {
    const modal = await openCancel(d3);
    await modal.getByRole("radio", { name: "自社都合" }).check();
    await modal.getByTestId("transfer-radio").check();
    await modal.getByTestId("transfer-to").selectOption({ label: "Bゴルフ場" });
    await modal.getByTestId("cancel-shift-confirm").click();
    await page.waitForTimeout(2000);
  }
  log("③ 振り替えるとお知らせに「勤務先が変わりました」が残る", noticeCount("勤務先が変わりました：Aゴルフ場 → Bゴルフ場") === "1");

  // スタッフ側
  await loginViaEmail(staffPage, staffEmail);
  const [y, m] = d1.split("-").map(Number);
  await staffPage.goto(`http://localhost:3000/staff?y=${y}&m=${m}`);
  await staffPage.waitForTimeout(1500);
  const body = await staffPage.locator("main").innerText();
  log("スタッフのホームにお知らせが出る", body.includes("シフトはなくなりました（休み）") && body.includes("勤務先が変わりました"));
  const releasedTags = await staffPage.locator("[data-released-tag=off]").count();
  log("カレンダーに「休み」が2日分出る（通知なしの日も出る・振り替えた日は出さない）", releasedTags === 2);
  const dayButton = (date) => staffPage.locator("button").filter({ has: staffPage.locator("[data-released-tag=off]") }).filter({ hasText: String(Number(date.slice(8, 10))) }).first();
  await dayButton(d1).click();
  await staffPage.getByTestId("released-shift-detail").waitFor();
  log("日付をタップすると「Aゴルフ場のシフトはなくなりました」と出る", (await staffPage.getByTestId("released-shift-detail").innerText()).includes("Aゴルフ場のシフトはなくなりました"));
  await staffPage.screenshot({ path: "/tmp/smoke-shift-release-detail.png" });

  console.log(process.exitCode ? "SHIFT RELEASE NOTICE SMOKE TEST HAD FAILURES" : "SHIFT RELEASE NOTICE SMOKE TEST PASSED");
} catch (err) {
  console.error("SHIFT RELEASE NOTICE SMOKE TEST FAILED", err);
  await page.screenshot({ path: "/tmp/smoke-shift-release-failure.png" });
  await staffPage.screenshot({ path: "/tmp/smoke-shift-release-staff-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
