import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 有給の抜け：シフトがある日の確定・出勤した日を有給に数えない・1日単位・残りより多い日数・入れ忘れたままの発行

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
const admin = await (await browser.newContext()).newPage();
const suffix = Date.now();
const companyName = `有給確認株式会社${suffix}`;
const SHOT = process.env.SHOT_DIR ?? "/tmp";

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "有給確認管理者");
  await admin.fill("#email", `paidguard-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", companyName);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='${companyName}';`);
  const adminId = psql(`select id from "User" where email='paidguard-admin-${suffix}@example.com';`);
  const staffEmail = `paidguard-staff-${suffix}@example.com`;
  const staffId = psql(
    `with ins as (insert into "User" (id, email, "passwordHash", name, "updatedAt") values (gen_random_uuid()::text, '${staffEmail}', '\\$2b\\$10\\$/mEEG3MjInUs/GTnDFsVM./2.GDR18u06dgvlLCPnc1Xz2kVQRLga', '有給確認スタッフ', now()) returning id) select id from ins;`,
  );
  const membershipId = psql(`with ins as (insert into "CompanyMembership" (id, "userId", "companyId", role) values (gen_random_uuid()::text, '${staffId}', '${companyId}', 'STAFF') returning id) select id from ins;`);
  const ym = psql(`select to_char(now() at time zone 'Asia/Tokyo' + interval '1 month', 'YYYY-MM');`);
  const [, m] = ym.split("-").map(Number);
  psql(`update "CompanyMembership" set "paidLeaveBalance"=3, "nextPaidLeaveGrantDate"='${Number(ym.slice(0, 4)) + 1}-04-01' where id='${membershipId}';`);
  psql(`insert into "PaidLeaveEvent" (id, "membershipId", type, days, "balanceAfter", "createdByUserId") values (gen_random_uuid()::text, '${membershipId}', 'GRANT', 3, 3, '${adminId}');`);
  const addShift = (day) =>
    psql(`with ins as (insert into "Shift" (id, "companyId", "staffUserId", source, date, "startTime", "endTime", status, "createdVia", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'INHOUSE', '${ym}-${day}', '09:00', '17:00', 'CONFIRMED', 'ASSIGN', now()) returning id) select id from ins;`);
  const addLeave = (days, acknowledged) =>
    psql(`with ins as (insert into "ShiftRequest" (id, "staffUserId", "companyId", desire, dates, "usePaidLeave", "acknowledgedAt") values (gen_random_uuid()::text, '${staffId}', '${companyId}', 'OFF', array[${days.map((d) => `'${ym}-${d}'::date`).join(",")}], true, ${acknowledged ? "now()" : "null"}) returning id) select id from ins;`);

  // ① シフトが入っている日の有給：すぐには確定せず、外して確定するかを聞く
  const shiftId = addShift("10");
  const requestId = addLeave(["10", "11"], false);
  await admin.goto("http://localhost:3000/company?open=unconfirmed");
  const card = admin.getByTestId("unconfirmed-card").filter({ hasText: "（有給休暇の希望）" });
  await card.waitFor({ timeout: 60000 });
  await card.getByTestId("acknowledge-off-request").click();
  await card.getByTestId("off-request-has-shift").waitFor({ timeout: 20000 });
  log("シフトがある日は「シフトが入っています」と出る", (await card.getByTestId("off-request-has-shift").innerText()) === `${m}/10はシフトが入っています`);
  log("まだ確定もシフトの解除もしていない", psql(`select (r."acknowledgedAt" is null) || ':' || s.status from "ShiftRequest" r, "Shift" s where r.id='${requestId}' and s.id='${shiftId}';`) === "true:CONFIRMED");
  await card.screenshot({ path: `${SHOT}/paidguard-has-shift.png` });
  await card.getByRole("button", { name: "シフトを外して確定" }).click();
  await admin.waitForTimeout(2500);
  log("「シフトを外して確定」でシフトが外れ、有給が確定する", psql(`select (r."acknowledgedAt" is not null) || ':' || s.status from "ShiftRequest" r, "Shift" s where r.id='${requestId}' and s.id='${shiftId}';`) === "true:CANCELLED");
  log("スタッフにシフトがなくなったと知らせる", psql(`select count(*) from "StaffNotice" where "staffUserId"='${staffId}' and message like '%シフトはなくなりました%';`) === "1");

  // ② 確定した後に出勤にした日（12日）は、有給に数えない
  addLeave(["12"], true);
  addShift("12");
  await admin.goto(`http://localhost:3000/company/payroll?month=${ym}&staff=${staffId}`);
  const box = admin.getByTestId("paid-leave-confirmed");
  await box.waitFor({ timeout: 60000 });
  log("出勤にした日は有給の日数に入らない", (await box.innerText()).includes(`2日（${m}/10・${m}/11）`));

  // ③ 1日単位だけ・残りより多い時は聞く
  const section = admin.locator("section", { has: box });
  const days = section.locator("input[type=number]").first();
  const rate = section.locator("input[type=number]").nth(1);
  const save = section.getByRole("button", { name: "保存" });
  const saved = () => psql(`select s."paidLeaveDaysUsed" || ':' || s."paidLeaveDailyRate" || ':' || cm."paidLeaveBalance" from "SalarySlip" s join "CompanyMembership" cm on cm."userId"=s."staffUserId" and cm."companyId"=s."companyId" where s."staffUserId"='${staffId}' and s."targetMonth"='${ym}';`);
  await days.fill("0.5");
  log("0.5日は保存できず「1日単位で」と出る", (await save.isDisabled()) && (await admin.getByTestId("paid-leave-error").innerText()).includes("1日単位"));
  await admin.screenshot({ path: `${SHOT}/paidguard-half.png` });
  await days.fill("-1");
  log("マイナスも保存できない", await save.isDisabled());
  const dialogs = [];
  let accept = false;
  admin.on("dialog", async (d) => {
    dialogs.push(d.message());
    await (accept ? d.accept() : d.dismiss());
  });
  await days.fill("5");
  await save.click();
  await admin.waitForTimeout(1200);
  log("残りより多い日数は確認が出て、やめると変わらない", dialogs.at(-1)?.includes("使える有給は3日です") && saved() === "0:0:3");
  await days.fill("0");

  // ④ 確定した有給を入れ忘れたまま発行しようとすると聞く
  const issue = admin.getByRole("button", { name: /発行する/ }).first();
  await issue.click();
  await admin.waitForTimeout(1200);
  const issues = () => psql(`select count(*) from "SalarySlipIssue" i join "SalarySlip" s on s.id=i."salarySlipId" where s."staffUserId"='${staffId}';`);
  log("入れ忘れたままの発行は確認が出て、やめると発行されない", dialogs.at(-1)?.includes("有給で確定した休みが2日ありますが、明細の使用日数は0日です") && issues() === "0");
  await admin.getByTestId("paid-leave-apply-confirmed").click();
  await admin.waitForTimeout(1500);
  log("ボタンで2日になる", saved() === "2:0:1");
  await issue.click();
  await admin.waitForTimeout(1200);
  log("日額0円のままの発行も確認が出る", dialogs.at(-1)?.includes("日額が0円") && issues() === "0");
  await rate.fill("8000");
  await save.click();
  await admin.waitForTimeout(1500);
  const before = dialogs.length;
  log("日額を入れて保存できる", saved() === "2:8000:1");
  await issue.click();
  await admin.waitForTimeout(2500);
  log("そろっていれば確認は出ない", dialogs.length === before);

  console.log(process.exitCode ? "PAID LEAVE GUARDS SMOKE TEST HAD FAILURES" : "PAID LEAVE GUARDS SMOKE TEST PASSED");
} catch (e) {
  console.error(e);
  await admin.screenshot({ path: "/tmp/paidguard-fail.png" }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
}
