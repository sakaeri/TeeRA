import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { expandSalaryGroups } from "./_lib/salarySlip.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 時給の時間の丸め：
// ・設定＞会社情報で「15分単位・切り捨て」にすると、給料明細の時給の行は実働7時間53分→7時間45分で計算され、元の実働も出る
// ・切り捨ての時は、雇用のスタッフについての注意が出る
// ・依頼主の詳細で、請求だけ「15分単位・切り上げ」にできる（請求書は8時間）。「給与と同じ」に戻すと7時間45分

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

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "丸め担当");
  await admin.fill("#email", `hr-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", `丸め株式会社${suffix}`);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='丸め株式会社${suffix}';`);
  psql(`update "Company" set "agencyEnabled"=true where id='${companyId}';`);

  const staffId = psql(`insert into "User" (id, email, name, "isProxy", "createdAt", "updatedAt") values (gen_random_uuid()::text, 'hr-staff-${suffix}@example.com', '丸めスタッフ', true, now(), now()) returning id;`);
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role, "createdAt") values (gen_random_uuid()::text, '${staffId}', '${companyId}', 'STAFF', now());`);
  const tpl = psql(
    `insert into "ContractTemplate" (id, "companyId", title, "employmentType", "workplaceType", "jobDescription", "scheduleType", "wageType", "wageAmount", "contractPeriodType", "contractStartDate", status, "updatedAt") values (gen_random_uuid()::text, '${companyId}', 'アルバイト契約', 'PART_TIME', 'INHOUSE', 'キャディ', 'SHIFT', 'HOURLY', 1200, 'INDEFINITE', '2026-01-01', 'LOCKED', now()) returning id;`,
  );
  const contractId = psql(
    `insert into "StaffContract" (id, "templateId", "staffUserId", "wageAmountSnapshot", "contractStartDate", status, "consentedAt", "updatedAt") values (gen_random_uuid()::text, '${tpl}', '${staffId}', 1200, '2026-01-01', 'ACTIVE', now(), now()) returning id;`,
  );
  psql(`insert into "StaffContractWageVersion" (id, "staffContractId", "wageAmount", "effectiveFrom") values (gen_random_uuid()::text, '${contractId}', 1200, '2026-01-01');`);
  const relName = `丸めゴルフ${suffix}`;
  const relId = psql(
    `insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "proxyName", status, "createdAt") values (gen_random_uuid()::text, '${companyId}', '${companyId}', '${relName}', 'ACTIVE', now()) returning id;`,
  );
  const rateId = psql(`insert into "CompanyPlacementRate" (id, "companyId", "companyRelationshipId", "taskName") values (gen_random_uuid()::text, '${companyId}', '${relId}', 'キャディ') returning id;`);
  psql(`insert into "CompanyPlacementRateVersion" (id, "placementRateId", "wageType", amount, "effectiveFrom", "createdAt") values (gen_random_uuid()::text, '${rateId}', 'HOURLY', 1500, '2020-01-01', now());`);
  const date = psql(`select ((now() at time zone 'Asia/Tokyo')::date - 3)::text;`);
  const month = date.slice(0, 7);
  const shiftId = psql(
    `insert into "Shift" (id, "companyId", "staffUserId", source, "companyRelationshipId", date, "startTime", "endTime", "taskName", status, "createdVia", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'CLIENT', '${relId}', '${date}', '08:00', '17:00', 'キャディ', 'CONFIRMED', 'ASSIGN', now()) returning id;`,
  );
  // 実働7時間53分
  psql(`insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "computedMinutes", "approvalStatus", "submittedAt", "updatedAt") values (gen_random_uuid()::text, '${shiftId}', '${staffId}', 'WORKED', 473, 'APPROVED', now(), now());`);

  // --- 設定＞会社情報：15分単位・切り捨て ---
  await admin.goto("http://localhost:3000/company/settings");
  await admin.locator("section, div", { hasText: "会社情報" }).getByRole("button", { name: /変更/ }).first().click();
  const box = admin.getByTestId("hourly-rounding");
  await box.getByLabel("丸めの単位").selectOption("15");
  await box.getByLabel("丸め方").selectOption("DOWN");
  log("切り捨てを選ぶと、雇用のスタッフについての注意が出る", (await box.getByTestId("hourly-rounding-warning").count()) === 1);
  await admin.getByRole("button", { name: "保存", exact: true }).first().click();
  await admin.getByTestId("hourly-rounding-label").waitFor({ timeout: 15000 });
  log("保存できる（15分単位・切り捨て）", psql(`select "hourlyRoundingMinutes"||'|'||"hourlyRoundingMode" from "Company" where id='${companyId}';`) === "15|DOWN" && (await admin.getByTestId("hourly-rounding-label").innerText()).includes("15分単位・切り捨て"));

  // --- 給料明細 ---
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}&staff=${staffId}`);
  await expandSalaryGroups(admin);
  await admin.locator("tr[data-kind=SHIFT]").first().waitFor({ timeout: 15000 });
  log("給料明細：7時間53分→7.75時間×1,200円＝9,300円", psql(`select l.hours||'|'||l.amount from "SalarySlipLine" l join "SalarySlip" s on s.id=l."salarySlipId" where s."staffUserId"='${staffId}' and l.kind='SHIFT';`) === "7.75|9300");
  log("明細に「実働 7:53 → 7:45（丸めて計算）」と出る", (await admin.getByTestId("rounded-note").first().innerText()).includes("7:53 → 7:45"));

  // --- 依頼主への請求書：まずは給与と同じ ---
  const invoiceUrl = `http://localhost:3000/company/invoices?month=${month}&client=${relId}`;
  const invHours = () => psql(`select l.hours||'|'||l.amount from "InvoiceLine" l join "Invoice" i on i.id=l."invoiceId" where i."companyRelationshipId"='${relId}' and l."shiftId"='${shiftId}';`);
  await admin.goto(invoiceUrl);
  await admin.getByTestId("invoice-line-groups").waitFor({ timeout: 15000 });
  log("請求書：設定が無ければ給与と同じ（7.75時間×1,500円＝11,625円）", invHours() === "7.75|11625");

  // 依頼主の詳細で、請求だけ15分単位・切り上げ
  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=依頼主一覧");
  await admin.waitForTimeout(300);
  await admin.click(`text=${relName}`);
  const panel = admin.locator("div.fixed.inset-0.z-30").last();
  await panel.getByRole("button", { name: "設定", exact: true }).click();
  const br = panel.getByTestId("billing-rounding");
  await br.getByLabel("請求の丸めの単位").selectOption("15");
  await br.getByLabel("請求の丸め方").selectOption("UP");
  await panel.getByRole("button", { name: "保存", exact: true }).click();
  await panel.getByTestId("client-billing-rounding").waitFor({ timeout: 15000 });
  log("依頼主ごとに請求の丸めを保存でき、詳細に出る", psql(`select "billingRoundingMinutes"||'|'||"billingRoundingMode" from "CompanyRelationship" where id='${relId}';`) === "15|UP");
  await admin.goto(invoiceUrl);
  await admin.getByTestId("invoice-line-groups").waitFor({ timeout: 15000 });
  log("請求書：15分単位・切り上げで8時間×1,500円＝12,000円", invHours() === "8|12000");
  log("給料明細は会社の設定のまま（7.75時間）", psql(`select l.hours from "SalarySlipLine" l join "SalarySlip" s on s.id=l."salarySlipId" where s."staffUserId"='${staffId}' and l.kind='SHIFT';`) === "7.75");

  // 「給与と同じ」に戻す
  psql(`update "CompanyRelationship" set "billingRoundingMinutes"=null, "billingRoundingMode"=null where id='${relId}';`);
  await admin.goto(invoiceUrl);
  await admin.getByTestId("invoice-line-groups").waitFor({ timeout: 15000 });
  log("「給与と同じ」に戻すと7.75時間", invHours() === "7.75|11625");

  // --- 業務内容ごと：依頼主の単価（キャディ）を30分単位・切り上げ ---
  await admin.goto(`http://localhost:3000/company/roster?client=${relId}&clientTab=rates`);
  const rateCard = admin.getByTestId("client-rate-card").filter({ hasText: "キャディ" }).first();
  await rateCard.getByRole("button", { name: "変更", exact: true }).click();
  await admin.getByTestId("rate-settings-dialog").getByLabel("時間の丸め").selectOption("30:UP");
  await admin.getByTestId("rate-settings-dialog").getByRole("button", { name: "保存" }).click();
  await admin.waitForTimeout(1200);
  log("依頼主の業務内容ごとに丸めを保存できる", psql(`select "roundingMinutes"||'|'||"roundingMode" from "CompanyPlacementRate" where id='${rateId}';`) === "30|UP");
  await admin.goto(invoiceUrl);
  await admin.getByTestId("invoice-line-groups").waitFor({ timeout: 15000 });
  log("請求書：業務内容の丸め（30分・切り上げ）が優先されて8時間", invHours() === "8|12000");

  // --- スタッフの単価（キャディ・時給1,300円） ---
  const staffRateId = psql(
    `insert into "StaffTaskRate" (id, "companyId", "staffUserId", "taskName", "companyRelationshipId", "createdAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'キャディ', '${relId}', now()) returning id;`,
  );
  psql(`insert into "StaffTaskRateVersion" (id, "staffTaskRateId", "wageType", amount, "effectiveFrom", "createdAt") values (gen_random_uuid()::text, '${staffRateId}', 'HOURLY', 1300, '2020-01-01', now());`);
  const slipHours = () => psql(`select l.hours||'|'||l.amount from "SalarySlipLine" l join "SalarySlip" s on s.id=l."salarySlipId" where s."staffUserId"='${staffId}' and l.kind='SHIFT';`);
  const payrollUrl = `http://localhost:3000/company/payroll?month=${month}&staff=${staffId}`;
  await admin.goto(payrollUrl);
  await expandSalaryGroups(admin);
  await admin.locator("tr[data-kind=SHIFT]").first().waitFor({ timeout: 15000 });
  log("スタッフの単価は最初「会社の基本設定と同じ」（15分・切り捨てで7.75時間×1,300円）", slipHours() === "7.75|10075");

  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=丸めスタッフ");
  const staffPanel = admin.locator("div.fixed.inset-0.z-30").last();
  const openStaffRates = () => staffPanel.getByRole("button", { name: "業務内容単価" }).click();
  await openStaffRates();
  const staffRateCard = staffPanel.getByTestId("staff-rate-card").filter({ hasText: "キャディ" }).first();
  await staffRateCard.waitFor({ timeout: 15000 });
  await staffRateCard.getByRole("button", { name: "変更", exact: true }).click();
  await admin.getByTestId("rate-settings-dialog").getByLabel("時間の丸め").selectOption("client");
  await admin.getByTestId("rate-settings-dialog").getByRole("button", { name: "保存" }).click();
  await admin.waitForTimeout(1200);
  log("スタッフの単価を「依頼主の同じ業務内容と同じ」にできる", psql(`select "roundingSource" from "StaffTaskRate" where id='${staffRateId}';`) === "CLIENT");
  await admin.goto(payrollUrl);
  await expandSalaryGroups(admin);
  await admin.locator("tr[data-kind=SHIFT]").first().waitFor({ timeout: 15000 });
  log("給料明細：依頼主のキャディと同じ30分・切り上げで8時間", slipHours() === "8|10400");

  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=丸めスタッフ");
  await openStaffRates();
  await staffRateCard.waitFor({ timeout: 15000 });
  await staffRateCard.getByRole("button", { name: "変更", exact: true }).click();
  await admin.getByTestId("rate-settings-dialog").getByLabel("時間の丸め").selectOption("5:DOWN");
  await admin.getByTestId("rate-settings-dialog").getByRole("button", { name: "保存" }).click();
  await admin.waitForTimeout(1200);
  await admin.goto(payrollUrl);
  await expandSalaryGroups(admin);
  await admin.locator("tr[data-kind=SHIFT]").first().waitFor({ timeout: 15000 });
  log("スタッフの単価を個別（5分・切り捨て）にすると7時間50分", slipHours() === "7.83|10179");

  console.log(process.exitCode ? "HOURLY ROUNDING SMOKE TEST HAD FAILURES" : "HOURLY ROUNDING SMOKE TEST PASSED");
} catch (err) {
  console.error("HOURLY ROUNDING SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-hourly-rounding-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
