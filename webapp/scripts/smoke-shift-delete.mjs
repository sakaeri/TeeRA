import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// カレンダーのキャンセル済みを隠す切り替えと、シフトの［削除する］：
// ・ふだんはキャンセル済み・承認済みの勤務先キャンセルを出さず、「キャンセル済みも表示」で出す
// ・間違えて作ったシフトは報告ごと削除でき、変更履歴に「削除」と残る（スタッフに知らせる）
// ・発行済みの給料明細に入っている勤務は削除できない（書類名を出す）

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

const jst = new Date(Date.now() + 9 * 3600e3);
const y = jst.getUTCFullYear();
const m = jst.getUTCMonth() + 1;
const today = jst.getUTCDate();
const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
const ym = `${y}-${String(m).padStart(2, "0")}`;
const dayStr = (d) => `${ym}-${String(d).padStart(2, "0")}`;
const futureDay = dayStr(Math.min(today + 2, lastDay));
const pastDay = dayStr(today > 1 ? today - 1 : 1);

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const admin = await (await browser.newContext()).newPage();
admin.on("dialog", (d) => d.accept().catch(() => {}));
const suffix = Date.now();
const companyName = `削除確認株式会社${suffix}`;

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "削除確認本部");
  await admin.fill("#email", `sdel-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", companyName);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='${companyName}';`);

  const staffId = psql(
    `with ins as (insert into "User" (id, email, name, "updatedAt") values (gen_random_uuid()::text, 'sdel-staff-${suffix}@example.com', '削除花子', now()) returning id) select id from ins;`,
  );
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role) values (gen_random_uuid()::text, '${staffId}', '${companyId}', 'STAFF');`);
  const addShift = (date, start, end, status = "CONFIRMED") =>
    psql(
      `insert into "Shift" (id, "companyId", "staffUserId", source, "taskName", date, "startTime", "endTime", "isAllDay", "isUndecided", status, "createdVia", "createdAt", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'INHOUSE', '通常業務', '${date}', '${start}', '${end}', false, false, '${status}', 'ASSIGN', now(), now()) returning id;`,
    );
  const addReport = (shiftId, outcome, approval, minutes) =>
    psql(
      `insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "approvalStatus", "computedMinutes", "submittedAt", "createdAt", "updatedAt") values (gen_random_uuid()::text, '${shiftId}', '${staffId}', '${outcome}', '${approval}', ${minutes}, now(), now(), now());`,
    );

  // 未来の日：テストで作ったシフト（10:00〜11:00）と、キャンセル済みのシフト（13:00〜14:00）
  const testShift = addShift(futureDay, "10:00", "11:00");
  addShift(futureDay, "13:00", "14:00", "CANCELLED");
  // 過去の日：承認済みの出勤（発行済みの給料明細に入っている）と、承認済みの勤務先キャンセル
  const paidShift = addShift(pastDay, "09:00", "17:00");
  addReport(paidShift, "WORKED", "APPROVED", 480);
  const slip = psql(
    `insert into "SalarySlip" (id, "companyId", "staffUserId", "targetMonth", status, "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', '${ym}', 'ISSUED', now()) returning id;`,
  );
  psql(
    `insert into "SalarySlipLine" (id, "salarySlipId", "shiftId", kind, description, hours, rate, amount) values (gen_random_uuid()::text, '${slip}', '${paidShift}', 'SHIFT', '通常業務', 8, 1200, 9600);`,
  );
  const cancelledReportShift = addShift(pastDay, "18:00", "20:00");
  addReport(cancelledReportShift, "CANCELLED_BY_EMPLOYER", "APPROVED", 0);

  // --- キャンセル済みを隠す切り替え ---
  await admin.goto(`http://localhost:3000/company/calendar?y=${y}&m=${m}&date=${futureDay}`);
  await admin.getByRole("dialog").first().waitFor().catch(() => {});
  await admin.waitForTimeout(800);
  const bodyHidden = await admin.locator("body").innerText();
  // 変更履歴は取り消した事が分かるように、切り替えに関係なくいつも出す
  log("変更履歴はキャンセル済みを隠していても出る", bodyHidden.includes("変更履歴（"));
  await admin.keyboard.press("Escape");
  await admin.goto(`http://localhost:3000/company/calendar?y=${y}&m=${m}&date=${pastDay}`);
  await admin.waitForTimeout(800);
  log("ふだんは承認済みの勤務先キャンセルを出さない", !(await admin.locator("body").innerText()).includes("18:00"));

  await admin.goto(`http://localhost:3000/company/calendar?y=${y}&m=${m}`);
  await admin.getByTestId("toggle-show-cancelled").click();
  log("「キャンセル済みも表示」を押すとONになる", (await admin.getByTestId("toggle-show-cancelled").getAttribute("aria-pressed")) === "true");
  await admin.goto(`http://localhost:3000/company/calendar?y=${y}&m=${m}&date=${futureDay}`);
  await admin.waitForTimeout(800);
  log("ONにすると変更履歴が出る（開き直しても覚えている）", (await admin.locator("body").innerText()).includes("変更履歴（1件）"));
  await admin.getByTestId("toggle-show-cancelled").click({ force: true }).catch(() => {});

  // --- テストで作ったシフトを削除 ---
  await admin.goto(`http://localhost:3000/company/calendar?y=${y}&m=${m}&date=${futureDay}`);
  await admin.waitForTimeout(800);
  await admin.locator("div.fixed.inset-0.z-20").last().getByRole("button", { name: /削除花子/ }).first().click();
  await admin.getByTestId("delete-shift").click();
  await admin.getByTestId("delete-shift-confirm").waitFor();
  await admin.getByTestId("delete-shift-confirm").getByRole("button", { name: "削除する" }).click();
  await admin.waitForTimeout(1200);
  log("削除するとシフトがなくなる", psql(`select count(*) from "Shift" where id='${testShift}';`) === "0");
  log("削除した記録が残る（誰が消したか）", psql(`select "deletedByName" from "ShiftDeletionLog" where "companyId"='${companyId}';`) === "削除確認本部");
  // 変更履歴に「削除」と出る（キャンセル済みも表示の時）
  await admin.goto(`http://localhost:3000/company/calendar?y=${y}&m=${m}`);
  await admin.waitForTimeout(1000);
  if ((await admin.getByTestId("toggle-show-cancelled").getAttribute("aria-pressed")) !== "true") await admin.getByTestId("toggle-show-cancelled").click();
  await admin.goto(`http://localhost:3000/company/calendar?y=${y}&m=${m}&date=${futureDay}`);
  await admin.waitForTimeout(800);
  await admin.getByText(/変更履歴（2件）/).click();
  const histText = await admin.locator("body").innerText();
  log("変更履歴に「削除」と、消した人が出る", /\n削除\n/.test(histText) && histText.includes("削除：削除確認本部"));

  // --- 発行済みの給料明細に入っている勤務は消せない ---
  await admin.goto(`http://localhost:3000/company/calendar?y=${y}&m=${m}&date=${pastDay}`);
  await admin.waitForTimeout(800);
  await admin.locator("div.fixed.inset-0.z-20").last().getByRole("button", { name: /削除花子/ }).first().click();
  await admin.getByTestId("delete-shift").click();
  const blocked = await admin.getByTestId("delete-shift-blocking-docs").innerText();
  log("発行済みの給料明細に入っている勤務は、書類名を出して削除させない", blocked.includes(`${m}月分の給料明細（発行済み）`));
  log("消せない勤務は残っている", psql(`select count(*) from "Shift" where id='${paidShift}';`) === "1");

  await admin.setViewportSize({ width: 390, height: 844 });
  await admin.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/shift-delete-blocked.png" });
} catch (e) {
  console.log("SHIFT DELETE SMOKE TEST FAILED", e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
if (process.exitCode) console.log("SHIFT DELETE SMOKE TEST HAD FAILURES");
