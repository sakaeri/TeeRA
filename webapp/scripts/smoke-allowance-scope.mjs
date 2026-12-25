import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 手当を使う勤務先・対象のスタッフで絞る：
// ・設定＞手当で「選んだ勤務先だけ」「選んだスタッフだけ」にできる（今ある手当は「すべて」のまま）
// ・スタッフの業務報告には、その勤務先・自分に使える手当だけが出る
// ・会社の業務報告の詳細には全部が出るが、使えない手当は「ほかの手当」に畳まれる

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
admin.on("dialog", (d) => d.accept());
const staff = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
const suffix = Date.now();
const companyName = `手当範囲株式会社${suffix}`;

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "手当管理者");
  await admin.fill("#email", `allowsc-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", companyName);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='${companyName}';`);
  psql(`update "Company" set "agencyEnabled"=true where id='${companyId}';`);

  // スタッフを招待
  await admin.goto("http://localhost:3000/company/roster");
  await admin.getByText("＋スタッフを追加").first().click();
  await admin.click("text=本アカウントを招待");
  await admin.getByRole("button", { name: "招待URLを発行する" }).click();
  await admin.waitForSelector("input[readonly]");
  const inviteUrl = await admin.locator("input[readonly]").inputValue();
  await staff.goto(inviteUrl);
  await staff.click("text=アカウントを作成して参加する");
  await fillPersonName(staff, "手当スタッフ");
  await staff.fill("#email", `allowsc-staff-${suffix}@example.com`);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(400);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(new RegExp("/invite/"));
  await staff.click("text=参加する");
  await staff.waitForURL("http://localhost:3000/staff");
  const staffId = psql(`select id from "User" where email='allowsc-staff-${suffix}@example.com';`);

  // 契約（日給11,000円）・依頼主（キャディ 日給15,000円）
  const tpl = psql(
    `insert into "ContractTemplate" (id, "companyId", title, "employmentType", "workplaceType", "jobDescription", "scheduleType", "wageType", "wageAmount", "contractPeriodType", "contractStartDate", status, "updatedAt") values (gen_random_uuid()::text, '${companyId}', 'アルバイト契約', 'PART_TIME', 'INHOUSE', 'キャディ', 'SHIFT', 'DAILY', 11000, 'INDEFINITE', '2026-01-01', 'LOCKED', now()) returning id;`,
  );
  const contractId = psql(
    `insert into "StaffContract" (id, "templateId", "staffUserId", "wageAmountSnapshot", "contractStartDate", status, "consentedAt", "updatedAt") values (gen_random_uuid()::text, '${tpl}', '${staffId}', 11000, '2026-01-01', 'ACTIVE', now(), now()) returning id;`,
  );
  psql(`insert into "StaffContractWageVersion" (id, "staffContractId", "wageAmount", "effectiveFrom") values (gen_random_uuid()::text, '${contractId}', 11000, '2026-01-01');`);
  const relId = psql(
    `insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "proxyName", status, "createdAt") values (gen_random_uuid()::text, '${companyId}', '${companyId}', '範囲ゴルフ倶楽部', 'ACTIVE', now()) returning id;`,
  );
  psql(`insert into "StaffPlacement" (id, "staffUserId", "companyRelationshipId", active, "createdAt") values (gen_random_uuid()::text, '${staffId}', '${relId}', true, now());`);
  // 別のスタッフ（代理アカウント）
  const otherId = psql(`insert into "User" (id, email, name, "isProxy", "createdAt", "updatedAt") values (gen_random_uuid()::text, 'allowsc-other-${suffix}@example.com', '別のスタッフ', true, now(), now()) returning id;`);
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role, "createdAt") values (gen_random_uuid()::text, '${otherId}', '${companyId}', 'STAFF', now());`);

  // --- 設定＞手当：すべて／勤務先だけ／別のスタッフだけ の3つを作る ---
  await admin.goto("http://localhost:3000/company/settings?tab=allowances");
  const settings = admin.getByTestId("allowances-settings");
  await settings.waitFor();
  const dialog = admin.getByRole("dialog", { name: "手当" });
  const addAllowance = async (name, scope) => {
    await settings.getByRole("button", { name: "＋追加" }).click();
    await dialog.getByLabel("手当の名前", { exact: true }).fill(name);
    await dialog.getByLabel("1回の金額").fill("1000");
    if (scope === "workplace") {
      const w = dialog.getByTestId("allowance-workplaces");
      await w.getByRole("radio", { name: "選んだ勤務先だけ" }).click();
      await w.getByLabel("範囲ゴルフ倶楽部").check();
    }
    if (scope === "staff") {
      const st = dialog.getByTestId("allowance-staff");
      await st.getByRole("radio", { name: "選んだ人だけ" }).click();
      await st.getByLabel("別のスタッフ").check();
    }
    await dialog.getByRole("button", { name: "保存" }).click();
    await dialog.waitFor({ state: "detached" });
  };
  log("最初は「すべての勤務先」「すべてのスタッフ」", await (async () => {
    await settings.getByRole("button", { name: "＋追加" }).click();
    const ok = (await dialog.getByTestId("allowance-workplaces").getByRole("checkbox").count()) === 0 && (await dialog.getByTestId("allowance-staff").getByRole("checkbox").count()) === 0;
    await dialog.getByRole("button", { name: "閉じる" }).click();
    return ok;
  })());
  await addAllowance("帯同手当", null);
  await addAllowance("ゴルフ場手当", "workplace");
  await addAllowance("別人手当", "staff");
  await admin.waitForTimeout(500);
  log("勤務先だけの手当が保存される", psql(`select "workplaceKeys"::text from "Allowance" where "companyId"='${companyId}' and name='ゴルフ場手当';`) === `["${relId}"]`);
  log("スタッフだけの手当が保存される", psql(`select "staffUserIds"::text from "Allowance" where "companyId"='${companyId}' and name='別人手当';`) === `["${otherId}"]`);
  log("一覧に使う勤務先が出る", (await settings.getByTestId("allowance-row").filter({ hasText: "ゴルフ場手当" }).getByTestId("allowance-scope").innerText()).includes("勤務先：範囲ゴルフ倶楽部"));
  log("すべての手当には範囲を出さない", (await settings.getByTestId("allowance-row").filter({ hasText: "帯同手当" }).getByTestId("allowance-scope").count()) === 0);

  // --- スタッフ：勤務先のシフトと自社のシフト ---
  const d1 = psql(`select ((now() at time zone 'Asia/Tokyo')::date - 1)::text;`);
  const d2 = psql(`select ((now() at time zone 'Asia/Tokyo')::date - 3)::text;`);
  const clientShift = psql(
    `insert into "Shift" (id, "companyId", "staffUserId", source, "companyRelationshipId", date, "startTime", "endTime", "taskName", status, "createdVia", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'CLIENT', '${relId}', '${d1}', '08:00', '17:00', 'キャディ', 'CONFIRMED', 'ASSIGN', now()) returning id;`,
  );
  psql(
    `insert into "Shift" (id, "companyId", "staffUserId", source, date, "startTime", "endTime", "taskName", status, "createdVia", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'INHOUSE', '${d2}', '08:00', '17:00', '事務', 'CONFIRMED', 'ASSIGN', now());`,
  );
  await staff.goto("http://localhost:3000/staff/timecard");
  const names = async (date) => {
    const card = staff.locator("li", { hasText: date }).first();
    await card.waitFor();
    const picker = card.getByTestId("allowance-picker");
    return (await picker.count()) ? await picker.innerText() : "";
  };
  const clientNames = await names(d1);
  log("勤務先のシフトには「帯同手当」「ゴルフ場手当」が出る", clientNames.includes("帯同手当") && clientNames.includes("ゴルフ場手当"));
  log("ほかのスタッフだけの手当は出ない", !clientNames.includes("別人手当"));
  const inhouseNames = await names(d2);
  log("自社のシフトには勤務先だけの手当は出ない", inhouseNames.includes("帯同手当") && !inhouseNames.includes("ゴルフ場手当"));

  // --- 会社：業務報告の詳細（代わりに入力した勤務）。使えない手当は「ほかの手当」に畳む ---
  psql(
    `insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "computedMinutes", "approvalStatus", "submittedAt", "updatedAt") values (gen_random_uuid()::text, '${clientShift}', '${staffId}', 'WORKED', 480, 'PENDING', now(), now());`,
  );
  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=手当スタッフ");
  const panel = admin.locator("div.fixed.inset-0.z-30").last();
  await panel.getByText(d1.slice(5)).first().click();
  const detail = admin.getByRole("dialog", { name: "業務報告の詳細" });
  const section = detail.getByTestId("report-allowances");
  await section.waitFor({ timeout: 10000 });
  await section.getByRole("button", { name: "手当を付ける" }).click();
  const scoped = section.getByTestId("allowance-picker-scoped");
  const mainText = await scoped.getByTestId("allowance-picker").first().innerText();
  log("会社の画面では、使える手当が上に出る", mainText.includes("帯同手当") && mainText.includes("ゴルフ場手当") && !mainText.includes("別人手当"));
  await scoped.getByTestId("allowance-others-toggle").click();
  log("使えない手当は「ほかの手当」から付けられる", (await scoped.getByLabel("別人手当").count()) === 1);

  console.log(process.exitCode ? "ALLOWANCE SCOPE SMOKE TEST HAD FAILURES" : "ALLOWANCE SCOPE SMOKE TEST PASSED");
} catch (err) {
  console.error("ALLOWANCE SCOPE SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-allowance-scope-admin.png" });
  await staff.screenshot({ path: "/tmp/smoke-allowance-scope-staff.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
