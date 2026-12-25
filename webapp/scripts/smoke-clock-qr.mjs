import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { loginViaEmail } from "./_lib/login.mjs";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 打刻をすぐできるようにする3つ：
// ・会社の「打刻用QR」：設定から開けて、QRの中身は /staff/clock/<会社>。読み取ると打刻画面が開き、
//   今日のシフトが一番上に出る（複数の会社で働く人は、読み取った会社の分だけが上に出る）
// ・シフト前のお知らせから来た時（?focus=today）も、今日のシフトが未提出の報告より上に出る
// ・スタッフの「シフト前のお知らせ」オン／オフ：オフにした人にはリマインドが送られない
// ・打刻の印：QRから開いた画面で押すと「QR」、ふつうに押すと「打刻」、あとで時刻を直すと「手入力（打刻 …）」。
//   読み取った会社以外のシフトはQRの画面で押しても「打刻」。元の打刻時刻は直しても残る
// ・QRは読み取っただけで打刻する：勤務前なら勤務開始、勤務中なら勤務終了（提出は画面で確かめてから）。
//   勤務開始のすぐ後に読んでも終了にしない。「取り消す」で戻せる。
//   今日のシフトが無い人は「シフトなしで勤務開始」で始められる（シフト外の勤務になる）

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
  log("① QRの画像が出ている（長押しで保存できる画像）", (await qr.evaluate((el) => el.tagName === "IMG" && el.naturalWidth > 0)) === true);
  // 共有シートが無いブラウザ（PC）では「画像で保存」でPNGがダウンロードされる
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("clock-qr-save").click()]);
  log("① 「画像で保存」でPNGが保存される", download.suggestedFilename().endsWith(".png"));

  // ② スタッフがQRを読み取る → 打刻画面が開き、Aの今日のシフトだけが一番上に出る
  await loginViaEmail(staffPage, staffEmail);
  // 2社目の所属はログインの後に足す（所属が複数だとログイン直後に会社の選択画面が出るため）
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role, "createdAt") values (gen_random_uuid()::text, '${staffId}', '${companyB}', 'STAFF', now() + interval '1 second');`);
  await staffPage.goto(`http://localhost:3000/staff/clock/${companyA}`);
  await staffPage.waitForURL(/\/staff\/timecard\?focus=today&qr=1&c=/);
  const focus = staffPage.getByTestId("today-focus");
  await focus.waitFor();
  const firstSection = await staffPage.locator("main section").first().getAttribute("data-testid");
  log("② 今日のシフトが一番上（未提出の報告より上）に出る", firstSection === "today-focus");
  log("② 読み取った会社（Aゴルフ場）のシフトが出る", (await focus.getByText("Aゴルフ場").count()) > 0);
  log("② ほかの会社（Bホテル）のシフトは上に出ない", (await focus.getByText("Bホテル").count()) === 0);
  const punch = staffPage.getByTestId("qr-punch");
  await staffPage.locator('[data-testid="qr-punch"]:not([data-kind="pending"])').waitFor();
  log("② 読み取っただけでAのシフトが勤務開始になる", (await punch.getAttribute("data-kind")) === "clocked_in" && psql(`select "clockInVia" from "WorkReport" where "shiftId"='${shA}';`) === "QR");
  log("② 読み取った会社以外（B）のシフトは勤務開始にならない", psql(`select count(*) from "WorkReport" where "shiftId"='${shB}';`) === "0");
  await staffPage.waitForURL((url) => !url.searchParams.has("scan"));
  log("② 打刻の後はURLから読み取りの印が消える（再読み込みで二重に打刻しない）", true);
  await punch.getByRole("button", { name: "取り消す" }).click();
  await staffPage.locator('[data-testid="qr-punch"][data-kind="undone"]').waitFor();
  log("② 「取り消す」で打刻前に戻る", psql(`select count(*) from "WorkReport" where "shiftId"='${shA}';`) === "0");
  await staffPage.reload();
  await focus.waitFor();
  log("② 取り消した後は「勤務開始」を押せる（再読み込みしても打刻しない）", (await focus.getByRole("button", { name: /勤務開始/ }).count()) === 1 && psql(`select count(*) from "WorkReport" where "shiftId"='${shA}';`) === "0");

  // ③ シフト前のお知らせから来た時（会社の指定なし）は、今日のシフトが全部上に出る
  await staffPage.goto("http://localhost:3000/staff/timecard?focus=today");
  await focus.waitFor();
  log("③ お知らせから来た時は両方の会社の今日のシフトが上に出る", (await focus.getByText("Aゴルフ場").count()) > 0 && (await focus.getByText("Bホテル").count()) > 0);

  // ④ 会社の所属がない人がQRを読み取っても、打刻画面（会社の指定なし）になる
  const otherCompany = psql(`insert into "Company" (id, name, "updatedAt") values (gen_random_uuid()::text, '無関係${s}', now()) returning id;`);
  await staffPage.goto(`http://localhost:3000/staff/clock/${otherCompany}`);
  await staffPage.waitForURL(/\/staff\/timecard\?focus=today&qr=1$/);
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

  // ⑧ 打刻の印
  psql(`update "Shift" set "taskName"='キャディ' where id in ('${shA}', '${shB}');`);
  await staffPage.goto(`http://localhost:3000/staff/clock/${companyA}`);
  await staffPage.locator('[data-testid="qr-punch"][data-kind="clocked_in"]').waitFor();
  log("⑧ QRで読み取った勤務開始は「QR」で記録される", psql(`select "clockInVia" || ',' || ("clockInPunchedAt" is not null)::text from "WorkReport" where "shiftId"='${shA}';`) === "QR,true");
  // 同じQRの画面の「ほかの今日のシフト」（別の会社）は「打刻」
  // 勤務開始のすぐ後にもう一度読み取っても、勤務終了にはしない
  await staffPage.goto(`http://localhost:3000/staff/clock/${companyA}`);
  await staffPage.locator('[data-testid="qr-punch"]:not([data-kind="pending"])').waitFor();
  log("⑧ 勤務開始のすぐ後に読み取っても終了にしない（勤務中です）", (await punch.getAttribute("data-kind")) === "already_working" && psql(`select count(*) from "WorkReport" where "shiftId"='${shA}' and "clockOut" is not null;`) === "0");
  await staffPage.getByRole("button", { name: "勤務開始" }).first().click();
  await staffPage.waitForTimeout(1500);
  log("⑧ 読み取った会社以外のシフトは「打刻」で記録される", psql(`select "clockInVia" from "WorkReport" where "shiftId"='${shB}';`) === "APP");
  // 勤務時間が0分だと終了できないので、勤務開始を（打刻時刻ごと）1時間前にずらしてから終了する
  psql(`update "WorkReport" set "clockIn"="clockIn" - interval '1 hour', "clockInPunchedAt"="clockInPunchedAt" - interval '1 hour' where "shiftId"='${shA}';`);
  // 勤務中に読み取ると勤務終了（提出はまだ）。取り消せる
  await staffPage.goto(`http://localhost:3000/staff/clock/${companyA}`);
  await staffPage.locator('[data-testid="qr-punch"]:not([data-kind="pending"])').waitFor();
  log("⑧ 勤務中に読み取ると勤務終了になる（「QR」、提出はまだ）", (await punch.getAttribute("data-kind")) === "clocked_out" && psql(`select "clockOutVia" || ',' || ("submittedAt" is not null)::text from "WorkReport" where "shiftId"='${shA}';`) === "QR,false");
  await punch.getByRole("button", { name: "取り消す" }).click();
  await staffPage.locator('[data-testid="qr-punch"][data-kind="undone"]').waitFor();
  log("⑧ 勤務終了も取り消せる", psql(`select count(*) from "WorkReport" where "shiftId"='${shA}' and "clockOut" is null and "clockIn" is not null;`) === "1");
  await staffPage.goto(`http://localhost:3000/staff/clock/${companyA}`);
  await staffPage.locator('[data-testid="qr-punch"][data-kind="clocked_out"]').waitFor();
  await staffPage.getByTestId("today-focus").getByRole("button", { name: "業務報告を提出する" }).click();
  await staffPage.waitForTimeout(2000);
  log("⑧ QRで読み取った勤務終了も「QR」で記録され、画面から提出できる", psql(`select "clockOutVia" || ',' || ("submittedAt" is not null)::text from "WorkReport" where "shiftId"='${shA}';`) === "QR,true");

  // Bの報告は時刻を直して出したことにする（元の打刻時刻は残る）
  psql(`update "WorkReport" set "clockOut"=now(), "clockOutPunchedAt"=now(), "clockOutVia"='APP', "clockIn"="clockInPunchedAt" - interval '2 hours', "submittedAt"=now() where "shiftId"='${shB}';`);
  const punchedB = psql(`select to_char("clockInPunchedAt" at time zone 'UTC' at time zone 'Asia/Tokyo', 'HH24:MI') from "WorkReport" where "shiftId"='${shB}';`);
  // 会社Aの業務報告の一覧に「QR」が出る
  await page.goto("http://localhost:3000/company/settings?tab=workreports");
  const badgeA = page.getByTestId("clock-source").first();
  await badgeA.waitFor();
  log("⑧ 会社の業務報告の一覧に「QR」の印が出る", (await badgeA.getAttribute("data-kind")) === "QR" && (await badgeA.textContent()) === "QR");
  // 会社Bの管理者として見る代わりに、Aに所属を足さずに済むよう、BのシフトをAに移して一覧で確かめる
  psql(`update "Shift" set "companyId"='${companyA}', "companyRelationshipId"='${relA}' where id='${shB}';`);
  await page.reload();
  await page.waitForTimeout(1500);
  const manualBadge = page.locator('[data-testid="clock-source"][data-kind="MANUAL"]');
  log("⑧ 時刻を直した報告は「手入力（打刻 出勤…）」になり、元の打刻時刻が出る", (await manualBadge.count()) === 1 && (await manualBadge.textContent()) === `手入力（打刻 出勤${punchedB}）`);

  // ⑨ 今日のシフトが無い人（急に来た人など）：「シフトなしで勤務開始」→ 取り消し → もう一度 → 読み取りで勤務終了 → 提出
  const s3Email = `cqr-staff3-${s}@example.com`;
  const staff3 = psql(`insert into "User" (id, email, name, "updatedAt") values (gen_random_uuid()::text, '${s3Email}', '鈴木', now()) returning id;`);
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role) values (gen_random_uuid()::text, '${staff3}', '${companyA}', 'STAFF');`);
  const p3 = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await loginViaEmail(p3, s3Email);
  await p3.goto(`http://localhost:3000/staff/clock/${companyA}`);
  const punch3 = p3.getByTestId("qr-punch");
  await p3.locator('[data-testid="qr-punch"][data-kind="no_shift"]').waitFor();
  log("⑨ 今日のシフトが無い時は「シフトなしで勤務開始」が出る（勝手には始めない）", psql(`select count(*) from "Shift" where "staffUserId"='${staff3}';`) === "0");
  await p3.getByTestId("qr-start-unscheduled").click();
  await p3.locator('[data-testid="qr-punch"][data-kind="clocked_in"]').waitFor();
  log("⑨ 押すとシフト外の勤務として勤務開始になる（QR）", psql(`select s."createdVia" || ',' || w."clockInVia" from "Shift" s join "WorkReport" w on w."shiftId"=s.id where s."staffUserId"='${staff3}';`) === "STAFF_REPORT,QR");
  await punch3.getByRole("button", { name: "取り消す" }).click();
  await p3.locator('[data-testid="qr-punch"][data-kind="undone"]').waitFor();
  log("⑨ 取り消すと作ったシフトごと消える", psql(`select count(*) from "Shift" where "staffUserId"='${staff3}';`) === "0");
  await p3.goto(`http://localhost:3000/staff/clock/${companyA}`);
  await p3.getByTestId("qr-start-unscheduled").click();
  await p3.locator('[data-testid="qr-punch"][data-kind="clocked_in"]').waitFor();
  const sh3 = psql(`select id from "Shift" where "staffUserId"='${staff3}';`);
  await p3.waitForTimeout(800);
  log("⑨ 始めた勤務のカードが今日のシフトに出る", (await p3.getByTestId("today-focus").locator(`#shift-${sh3}`).count()) === 1);
  psql(`update "WorkReport" set "clockIn"="clockIn" - interval '2 hours', "clockInPunchedAt"="clockInPunchedAt" - interval '2 hours' where "shiftId"='${sh3}';`);
  await p3.goto(`http://localhost:3000/staff/clock/${companyA}`);
  await p3.locator('[data-testid="qr-punch"][data-kind="clocked_out"]').waitFor();
  const nowHm = psql(`select to_char(now() at time zone 'Asia/Tokyo', 'HH24:MI');`);
  log("⑨ 読み取ると勤務終了になり、シフトの終わりの時刻も入る", psql(`select "endTime" from "Shift" where id='${sh3}';`) === nowHm);
  await p3.getByTestId("today-focus").getByRole("button", { name: "業務報告を提出する" }).click();
  await p3.waitForTimeout(2000);
  log("⑨ 提出すると会社に確認待ちで届く", psql(`select ("submittedAt" is not null)::text || ',' || "approvalStatus" from "WorkReport" where "shiftId"='${sh3}';`) === "true,PENDING");
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
