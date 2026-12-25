import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 出勤で出された業務報告を、当日キャンセルに直す：
// ・会社は業務報告の詳細の「内容を直す」で「勤務先キャンセル」を選べる（時間は消え、スタッフの確認待ち）
// ・スタッフの確認画面に「結果：勤務先からのキャンセル」と出て、「これで合っています」で承認済み＋キャンセル料の記録
// ・差し戻された報告は、時刻が入っていてもスタッフが「勤務先からのキャンセル」に選び直せる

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
const staff = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
const suffix = Date.now();

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "直し担当");
  await admin.fill("#email", `co-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", `結果直し株式会社${suffix}`);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='結果直し株式会社${suffix}';`);

  await admin.goto("http://localhost:3000/company/roster");
  await admin.getByText("＋スタッフを追加").first().click();
  await admin.click("text=本アカウントを招待");
  await admin.getByRole("button", { name: "招待URLを発行する" }).click();
  await admin.waitForSelector("input[readonly]");
  const inviteUrl = await admin.locator("input[readonly]").inputValue();
  await staff.goto(inviteUrl);
  await staff.click("text=アカウントを作成して参加する");
  await fillPersonName(staff, "直されスタッフ");
  await staff.fill("#email", `co-staff-${suffix}@example.com`);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(400);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(new RegExp("/invite/"));
  await staff.click("text=参加する");
  await staff.waitForURL("http://localhost:3000/staff");
  const staffId = psql(`select id from "User" where email='co-staff-${suffix}@example.com';`);

  const relId = psql(
    `insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "proxyName", status, "createdAt") values (gen_random_uuid()::text, '${companyId}', '${companyId}', '茨木テスト倶楽部', 'ACTIVE', now()) returning id;`,
  );
  const day = (n) => psql(`select ((now() at time zone 'Asia/Tokyo')::date - ${n})::text;`);
  const addReport = (date, status) => {
    const shiftId = psql(
      `insert into "Shift" (id, "companyId", "staffUserId", source, "companyRelationshipId", date, "startTime", "endTime", "taskName", status, "createdVia", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'CLIENT', '${relId}', '${date}', '07:00', '13:00', 'キャディ業務', 'CONFIRMED', 'ASSIGN', now()) returning id;`,
    );
    psql(
      `insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "approvalStatus", "clockIn", "clockOut", "breakMinutes", "computedMinutes", "submittedAt", "rejectionReason", "updatedAt") values (gen_random_uuid()::text, '${shiftId}', '${staffId}', 'WORKED', '${status}', '${date} 07:00:00+09', '${date} 13:00:00+09', 0, 360, now(), ${status === "REJECTED" ? "'当日キャンセルでした'" : "null"}, now());`,
    );
    return shiftId;
  };
  const dateA = day(2);
  const shiftA = addReport(dateA, "PENDING");

  // 会社：業務報告の詳細 →「内容を直す」→「勤務先キャンセル」
  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=直されスタッフ");
  const panel = admin.locator("div.fixed.inset-0.z-30").last();
  await panel.getByText(dateA.slice(5)).first().click();
  const detail = admin.getByRole("dialog", { name: "業務報告の詳細" });
  await detail.getByRole("button", { name: "内容を直す" }).click();
  const outcome = detail.getByTestId("correction-outcome");
  await outcome.getByRole("radio", { name: "キャンセル" }).click();
  log("勤務先キャンセルを選ぶと、時刻の欄が消える", (await detail.locator('input[type="time"]').count()) === 0);
  await detail.getByRole("button", { name: "保存してスタッフに確認してもらう" }).click();
  await admin.waitForTimeout(1200);
  const row = psql(`select outcome||'|'||"approvalStatus"||'|'||coalesce("clockIn"::text,'-')||'|'||"computedMinutes" from "WorkReport" where "shiftId"='${shiftA}';`);
  log("会社が勤務先キャンセルに直せる（時間は消え、スタッフの確認待ち）", row === "CANCELLED_BY_EMPLOYER|NEEDS_CONFIRMATION|-|0");

  // スタッフ：確認する
  await staff.goto("http://localhost:3000/staff/timecard");
  const corrected = staff.locator("[data-testid=corrected-report]:visible").first();
  await corrected.waitFor();
  log("スタッフの確認画面に「結果：勤務先からのキャンセル」と出る", (await corrected.innerText()).includes("勤務先からのキャンセル"));
  await staff.locator("button:visible", { hasText: "これで合っています" }).first().click();
  await staff.waitForTimeout(1200);
  log("確認すると承認済みになる", psql(`select "approvalStatus" from "WorkReport" where "shiftId"='${shiftA}';`) === "APPROVED");
  log("依頼主の現場なので、キャンセル料の記録ができる（会社の確認待ち）", psql(`select source||'|'||"feeReviewPending" from "ShiftCancellation" where "shiftId"='${shiftA}';`) === "STAFF_REPORTED|true");

  // 差し戻された報告は、スタッフも勤務先キャンセルに選び直せる
  const dateB = day(3);
  const shiftB = addReport(dateB, "REJECTED");
  staff.on("dialog", (d) => d.accept());
  await staff.goto("http://localhost:3000/staff/timecard");
  const card = staff.locator("li", { hasText: dateB }).first();
  const others = card.getByTestId("report-other-outcomes");
  await others.waitFor();
  log("差し戻された報告に、時刻が入っていても「欠勤」「勤務先からのキャンセル」が出る", (await others.getByRole("button").count()) === 2);
  await others.getByRole("button", { name: "勤務先からのキャンセル" }).click();
  await staff.getByRole("button", { name: "報告する", exact: true }).click();
  await staff.waitForTimeout(1200);
  log("スタッフが勤務先キャンセルで出し直せる", psql(`select outcome||'|'||"approvalStatus" from "WorkReport" where "shiftId"='${shiftB}';`) === "CANCELLED_BY_EMPLOYER|PENDING");

  console.log(process.exitCode ? "CORRECT OUTCOME SMOKE TEST HAD FAILURES" : "CORRECT OUTCOME SMOKE TEST PASSED");
} catch (err) {
  console.error("CORRECT OUTCOME SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-correct-outcome-failure.png" });
  await staff.screenshot({ path: "/tmp/smoke-correct-outcome-staff-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
