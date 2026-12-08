import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { loginViaEmail } from "./_lib/login.mjs";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";

// 打刻をすぐできるようにする3つ：
// ・会社の「打刻用QR」：設定から開けて、QRの中身は /staff/clock/<会社>。読み取ると打刻画面が開き、
//   今日のシフトが一番上に出る（複数の会社で働く人は、読み取った会社の分だけが上に出る）
// ・シフト前のお知らせから来た時（?focus=today）も、今日のシフトが未提出の報告より上に出る
// ・スタッフの「シフト前のお知らせ」オン／オフ：オフにした人にはリマインドが送られない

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
  await page.fill("#name", "担当者");
  await page.fill("#email", `cqr-${s}@example.com`);
  await page.click("button[type=submit]");
  await page.waitForTimeout(400);
  await page.goto(extractMagicLinkFromLog());
  await page.waitForURL("http://localhost:3000/register/company");
  await page.fill("#name", `打刻QR${s}`);
  await page.click("button[type=submit]");
  await page.waitForURL("http://localhost:3000/company");
  const companyA = psql(`select id from "Company" where name='打刻QR${s}';`);
  const companyB = psql(`insert into "Company" (id, name, "updatedAt") values (gen_random_uuid()::text, '別会社${s}', now()) returning id;`);
  const relA = psql(`insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "clientCompanyId", "proxyName", status, "createdAt") values (gen_random_uuid()::text, '${companyA}', '${companyA}', null, 'Aゴルフ場', 'ACTIVE', now()) returning id;`);
  const relB = psql(`insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "clientCompanyId", "proxyName", status, "createdAt") values (gen_random_uuid()::text, '${companyB}', '${companyB}', null, 'Bホテル', 'ACTIVE', now()) returning id;`);

  const staffEmail = `cqr-staff-${s}@example.com`;
  const staffId = psql(`insert into "User" (id, email, name, "updatedAt") values (gen_random_uuid()::text, '${staffEmail}', '田中', now()) returning id;`);
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role) values (gen_random_uuid()::text, '${staffId}', '${companyA}', 'STAFF');`);
  const today = psql(`select to_char((now() at time zone 'Asia/Tokyo')::date, 'YYYY-MM-DD');`);
  const yesterday = psql(`select to_char((now() at time zone 'Asia/Tokyo')::date - 1, 'YYYY-MM-DD');`);
  const addShift = (companyId, relId, date, userId = staffId, start = "09:00") =>
    psql(`insert into "Shift" (id, "companyId", "staffUserId", source, date, "startTime", "endTime", status, "createdVia", "companyRelationshipId", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${userId}', 'CLIENT', '${date}', '${start}', '18:00', 'CONFIRMED', 'ASSIGN', '${relId}', now()) returning id;`);
  const shA = addShift(companyA, relA, today);
  const shB = addShift(companyB, relB, today);
  addShift(companyA, relA, yesterday); // 未提出の過去分（ふだんは今日のシフトより上に出る）

  // ① 会社側：設定から打刻用QRを開ける
  await page.goto("http://localhost:3000/company/settings");
  await page.getByTestId("clock-qr-open").click();
  await page.waitForURL("**/company/clock-qr");
  const qr = page.getByTestId("clock-qr-image");
  const qrUrl = await qr.getAttribute("data-url");
  log("① 打刻用QRの中身が /staff/clock/<会社> になっている", Boolean(qrUrl?.endsWith(`/staff/clock/${companyA}`)));
  log("① QRの画像が出ている", (await qr.locator("svg").count()) === 1);

  // ② スタッフがQRを読み取る → 打刻画面が開き、Aの今日のシフトだけが一番上に出る
  await loginViaEmail(staffPage, staffEmail);
  // 2社目の所属はログインの後に足す（所属が複数だとログイン直後に会社の選択画面が出るため）
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role, "createdAt") values (gen_random_uuid()::text, '${staffId}', '${companyB}', 'STAFF', now() + interval '1 second');`);
  await staffPage.goto(`http://localhost:3000/staff/clock/${companyA}`);
  await staffPage.waitForURL(/\/staff\/timecard\?focus=today&c=/);
  const focus = staffPage.getByTestId("today-focus");
  await focus.waitFor();
  const firstSection = await staffPage.locator("main section").first().getAttribute("data-testid");
  log("② 今日のシフトが一番上（未提出の報告より上）に出る", firstSection === "today-focus");
  log("② 読み取った会社（Aゴルフ場）のシフトが出る", (await focus.getByText("Aゴルフ場").count()) > 0);
  log("② ほかの会社（Bホテル）のシフトは上に出ない", (await focus.getByText("Bホテル").count()) === 0);
  log("② すぐ「勤務開始」を押せる", (await focus.getByRole("button", { name: /勤務開始/ }).count()) === 1);

  // ③ シフト前のお知らせから来た時（会社の指定なし）は、今日のシフトが全部上に出る
  await staffPage.goto("http://localhost:3000/staff/timecard?focus=today");
  await focus.waitFor();
  log("③ お知らせから来た時は両方の会社の今日のシフトが上に出る", (await focus.getByText("Aゴルフ場").count()) > 0 && (await focus.getByText("Bホテル").count()) > 0);

  // ④ 会社の所属がない人がQRを読み取っても、打刻画面（会社の指定なし）になる
  const otherCompany = psql(`insert into "Company" (id, name, "updatedAt") values (gen_random_uuid()::text, '無関係${s}', now()) returning id;`);
  await staffPage.goto(`http://localhost:3000/staff/clock/${otherCompany}`);
  await staffPage.waitForURL(/\/staff\/timecard\?focus=today$/);
  log("④ 所属していない会社のQRでは会社を指定しない", true);

  // ⑤ アカウント設定の「シフト前のお知らせ」：最初はオン → オフにすると保存される
  await staffPage.goto("http://localhost:3000/account");
  const sw = staffPage.getByTestId("shift-reminder-setting").getByRole("switch");
  log("⑤ 最初はオン", (await sw.getAttribute("aria-checked")) === "true");
  await sw.click();
  await staffPage.waitForTimeout(1200);
  log("⑤ オフにすると保存される", psql(`select "shiftReminderOptOut" from "User" where id='${staffId}';`) === "t");

  // ⑥ リマインド：オフの人には送らない、オンの人には送る（お知らせの行き先は打刻画面）
  const otherStaff = psql(`insert into "User" (id, email, name, "updatedAt") values (gen_random_uuid()::text, 'cqr-staff2-${s}@example.com', '佐藤', now()) returning id;`);
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role) values (gen_random_uuid()::text, '${otherStaff}', '${companyA}', 'STAFF');`);
  psql(`update "Shift" set "startTime"='12:00' where id in ('${shA}', '${shB}');`);
  const shOther = addShift(companyA, relA, today, otherStaff, "12:00");
  const now = new Date(`${today}T11:30:00+09:00`).toISOString();
  await fetch(`http://localhost:3000/api/cron/notifications?job=shift-start-reminders&now=${encodeURIComponent(now)}`, {
    headers: { Authorization: "Bearer local-dev-cron-secret-not-for-production" },
  });
  await staffPage.waitForTimeout(800);
  log("⑥ オフにした人にはシフト前のお知らせを送らない", psql(`select count(*) from "Shift" where id in ('${shA}', '${shB}') and "reminderSentAt" is not null;`) === "0");
  log("⑥ オンの人には送る", psql(`select count(*) from "Shift" where id='${shOther}' and "reminderSentAt" is not null;`) === "1");

  // ⑦ オンに戻せる
  await staffPage.reload();
  await sw.click();
  await staffPage.waitForTimeout(1200);
  log("⑦ オンに戻すと保存される", psql(`select "shiftReminderOptOut" from "User" where id='${staffId}';`) === "f");
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
