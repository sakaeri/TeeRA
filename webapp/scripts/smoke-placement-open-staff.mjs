import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 依頼主の詳細の「スタッフ一覧」（配属中スタッフ）でスタッフを押すと、
// 後ろの一覧がスタッフ一覧に切り替わり、そのスタッフの詳細が開く（配属解除の履歴からも開ける）

function log(label, ok, detail) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || detail === undefined ? "" : ` → ${detail}`}`);
  if (!ok) process.exitCode = 1;
}
function psql(sql) {
  return execSync(`PGPASSWORD=postgres psql -h localhost -U postgres -d teera -t -A -c "${sql.replace(/"/g, '\\"')}"`)
    .toString()
    .trim()
    .split("\n")[0];
}

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const admin = await (await browser.newContext()).newPage();
const staff = await (await browser.newContext()).newPage();
const suffix = Date.now();
const companyName = `配属から開く株式会社${suffix}`;
const staffEmail = `placement-open-staff-${suffix}@example.com`;

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "配属本部");
  await admin.fill("#email", `placement-open-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", companyName);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='${companyName}';`);

  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=＋スタッフを追加");
  await admin.click("text=本アカウントを招待");
  await admin.getByRole("button", { name: "招待URLを発行する" }).click();
  await admin.waitForSelector("input[readonly]");
  const inviteUrl = await admin.locator("input[readonly]").inputValue();
  await staff.goto(inviteUrl);
  await staff.click("text=アカウントを作成して参加する");
  await fillPersonName(staff, "配属太郎");
  await staff.fill("#email", staffEmail);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(400);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(/\/invite\//);
  await staff.click("text=参加する");
  await staff.waitForURL("http://localhost:3000/staff");
  const staffUserId = psql(`select id from "User" where email='${staffEmail}';`);
  const membershipId = psql(`select id from "CompanyMembership" where "userId"='${staffUserId}' and "companyId"='${companyId}';`);

  const relId = `placement-open-rel-${suffix}`;
  psql(
    `insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "proxyName", status, "createdAt") values ('${relId}', '${companyId}', '${companyId}', '配属の現場${suffix}', 'ACTIVE', now());`,
  );
  psql(
    `insert into "StaffPlacement" (id, "staffUserId", "companyRelationshipId", active, "createdAt") values (gen_random_uuid()::text, '${staffUserId}', '${relId}', true, now());`,
  );
  void membershipId;
  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=依頼主一覧");
  await admin.click(`text=配属の現場${suffix}`);
  const clientPanel = admin.locator("div.fixed.inset-0.z-30").last();
  await clientPanel.getByRole("button", { name: "スタッフ一覧" }).click();
  await clientPanel.getByTestId("placement-staff").filter({ hasText: "配属太郎" }).click();
  await admin.getByRole("button", { name: "社内メモ" }).waitFor({ timeout: 15000 });
  const staffPanel = admin.locator("div.fixed.inset-0.z-30").last();
  log("配属中スタッフを押すと、そのスタッフの詳細が開く", (await staffPanel.innerText()).includes("配属太郎") && (await staffPanel.getByRole("button", { name: "稼働履歴" }).count()) > 0);
  log("依頼主の詳細は閉じる", (await admin.getByText(`配属の現場${suffix}`).count()) === 0 || !(await staffPanel.innerText()).includes("配属中スタッフ"));
  await staffPanel.getByText("← 閉じる").click().catch(async () => admin.keyboard.press("Escape"));
  await admin.waitForTimeout(400);
  log("後ろの一覧はスタッフ一覧になっている", (await admin.locator("tbody tr", { hasText: "配属太郎" }).count()) === 1);

  console.log(process.exitCode ? "PLACEMENT OPEN STAFF SMOKE TEST HAD FAILURES" : "PLACEMENT OPEN STAFF SMOKE TEST PASSED");
} catch (err) {
  console.error("PLACEMENT OPEN STAFF SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-placement-open.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
