import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// スタッフが「勤務先キャンセル」と報告した依頼主の現場のシフト：
// ・承認すると、キャンセルとして記録する（請求書にはまだ入らない。請求書の「この月のキャンセル」で入れるか決める）
// ・業務報告の詳細に「キャンセルのメモ」が出て、書いて残せる
// ・やることには出ない（確認の画面は無い）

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
const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
const suffix = Date.now();
const companyName = `キャンセル料確認株式会社${suffix}`;
const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);

try {
  await page.goto("http://localhost:3000/register");
  await fillPersonName(page, "キャンセル料管理者");
  await page.fill("#email", `cancel-fee-admin-${suffix}@example.com`);
  await page.click("button[type=submit]");
  await page.waitForTimeout(400);
  await page.goto(extractMagicLinkFromLog());
  await page.waitForURL("http://localhost:3000/register/company");
  await page.fill("#name", companyName);
  await page.click("button[type=submit]");
  await page.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='${companyName}';`);
  psql(`update "Company" set "agencyEnabled" = true where id = '${companyId}';`);
  const relId = psql(
    `with ins as (insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "proxyName", status, "createdAt") values (gen_random_uuid()::text, '${companyId}', '${companyId}', 'キャンセルゴルフ場', 'ACTIVE', now()) returning id) select id from ins;`,
  );
  const staffId = psql(
    `with ins as (insert into "User" (id, email, name, "createdAt", "updatedAt") values (gen_random_uuid()::text, 'cancel-fee-staff-${suffix}@example.com', 'キャンセル報告スタッフ', now(), now()) returning id) select id from ins;`,
  );
  psql(
    `insert into "CompanyMembership" (id, "userId", "companyId", role, "createdAt") values (gen_random_uuid()::text, '${staffId}', '${companyId}', 'STAFF', now());`,
  );
  const shiftId = psql(
    `with ins as (insert into "Shift" (id, "companyId", "staffUserId", "companyRelationshipId", source, date, "startTime", "endTime", "taskName", "createdVia", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', '${relId}', 'CLIENT', '${today}', '08:00', '17:00', 'キャディ', 'ASSIGN', now()) returning id) select id from ins;`,
  );
  psql(
    `insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "computedMinutes", "approvalStatus", "submittedAt", "updatedAt") values (gen_random_uuid()::text, '${shiftId}', '${staffId}', 'CANCELLED_BY_EMPLOYER', 0, 'PENDING', now(), now());`,
  );

  // 業務内容が入っていないシフト（単価が決まらず請求書に載らない）は「業務内容なし」と目立たせる
  const noTaskShift = psql(
    `with ins as (insert into "Shift" (id, "companyId", "staffUserId", "companyRelationshipId", source, date, "startTime", "endTime", "createdVia", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', '${relId}', 'CLIENT', '${today}', '08:00', '17:00', 'ASSIGN', now()) returning id) select id from ins;`,
  );
  psql(
    `insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "computedMinutes", "approvalStatus", "submittedAt", "updatedAt") values (gen_random_uuid()::text, '${noTaskShift}', '${staffId}', 'WORKED', 480, 'PENDING', now(), now());`,
  );
  await page.goto(`http://localhost:3000/company/roster?client=${relId}`);
  await page.getByTestId("missing-task-name").first().waitFor({ timeout: 15000 });
  log("依頼主の稼働履歴で、業務内容が無い行に「業務内容なし」と出る", (await page.getByTestId("missing-task-name").count()) === 1);

  // 依頼主の詳細から業務報告の詳細を開いて承認する
  await page.goto(`http://localhost:3000/company/roster?client=${relId}`);
  await page.getByRole("button", { name: /キャンセル報告スタッフ/ }).first().click();
  const dialog = page.getByRole("dialog", { name: "業務報告の詳細" });
  await dialog.waitFor();
  page.once("dialog", (d) => d.accept());
  await dialog.getByRole("button", { name: "承認する" }).first().click();
  const noteBox = dialog.getByTestId("cancellation-note");
  await noteBox.waitFor({ timeout: 15000 });
  log("承認すると、キャンセルとして記録する（請求書にはまだ入らない）", psql(`select "feeReviewPending"||'|'||source from "ShiftCancellation" where "shiftId"='${shiftId}';`) === "true|STAFF_REPORTED");
  await noteBox.locator("textarea").fill("雨で中止と本人から連絡");
  await dialog.getByText("業務報告の詳細").first().click().catch(() => {});
  await noteBox.locator("textarea").blur();
  await page.waitForTimeout(1200);
  log("業務報告の詳細でキャンセルのメモを書ける", psql(`select note from "ShiftCancellation" where "shiftId"='${shiftId}';`) === "雨で中止と本人から連絡");

  // やることには出ない
  await page.goto("http://localhost:3000/company");
  await page.waitForTimeout(1500);
  log("やることに「キャンセル料を確認」は出ない", !(await page.locator("body").innerText()).includes("キャンセル料を確認"));

  console.log(process.exitCode ? "STAFF CANCEL FEE SMOKE TEST HAD FAILURES" : "STAFF CANCEL FEE SMOKE TEST PASSED");
} catch (e) {
  console.error("STAFF CANCEL FEE SMOKE TEST FAILED", e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
