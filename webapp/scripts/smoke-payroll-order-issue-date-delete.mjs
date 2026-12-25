import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 給料明細：
// ・手で足した行の数量・単価を直しても、▲▼で決めた位置から動かない（開き直しても同じ順番）
// ・発行日を手で入れると、その日がPDFの発行日になる
// ・発行してから「内容を修正する」で戻した明細を、✕で明細ごと削除できる（発行の記録は無料枠の数え方用に残る）

function log(label, ok, detail) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || detail === undefined ? "" : ` → ${detail}`}`);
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
const suffix = Date.now();

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "給与担当");
  await admin.fill("#email", `ord-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", `並び順確認株式会社${suffix}`);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='並び順確認株式会社${suffix}';`);
  // 無料枠のあるプラン（発行の確認ダイアログを出さない）
  psql(`update "Company" set "planTier"='STANDARD' where id='${companyId}';`);

  const staffId = psql(`insert into "User" (id, email, name, "isProxy", "createdAt", "updatedAt") values (gen_random_uuid()::text, 'ord-staff-${suffix}@example.com', '並び順社員', true, now(), now()) returning id;`);
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role, "createdAt") values (gen_random_uuid()::text, '${staffId}', '${companyId}', 'STAFF', now());`);
  const tpl = psql(
    `insert into "ContractTemplate" (id, "companyId", title, "employmentType", "workplaceType", "jobDescription", "scheduleType", "wageType", "wageAmount", "contractPeriodType", "contractStartDate", status, "updatedAt") values (gen_random_uuid()::text, '${companyId}', '正社員契約', 'FULL_TIME', 'INHOUSE', '事務', 'SHIFT', 'MONTHLY', 150000, 'INDEFINITE', '2026-01-01', 'LOCKED', now()) returning id;`,
  );
  const contractId = psql(
    `insert into "StaffContract" (id, "templateId", "staffUserId", "wageAmountSnapshot", "contractStartDate", status, "consentedAt", "updatedAt") values (gen_random_uuid()::text, '${tpl}', '${staffId}', 150000, '2026-01-01', 'ACTIVE', now(), now()) returning id;`,
  );
  psql(`insert into "StaffContractWageVersion" (id, "staffContractId", "wageAmount", "effectiveFrom") values (gen_random_uuid()::text, '${contractId}', 150000, '2026-01-01');`);

  const today = psql(`select ((now() at time zone 'Asia/Tokyo')::date)::text;`);
  const month = today.slice(0, 7);
  const [y, m] = month.split("-").map(Number);
  const prev = `${m === 1 ? y - 1 : y}-${String(m === 1 ? 12 : m - 1).padStart(2, "0")}`;
  // 前の月：交通費・管理手当・営業手当を手で入れていた（今月はこの順で引き継ぐ）
  const prevSlip = psql(
    `insert into "SalarySlip" (id, "companyId", "staffUserId", "targetMonth", status, deductions, "createdAt", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', '${prev}', 'DRAFT', '[]'::jsonb, now(), now()) returning id;`,
  );
  for (const [i, [name, amount]] of [["交通費", 40000], ["管理手当", 25000], ["営業手当", 80000]].entries()) {
    psql(`insert into "SalarySlipLine" (id, "salarySlipId", kind, description, hours, rate, amount, "sortOrder") values (gen_random_uuid()::text, '${prevSlip}', 'CUSTOM', '${name}', 1, ${amount}, ${amount}, ${i});`);
  }

  const url = `http://localhost:3000/company/payroll?month=${month}&staff=${staffId}`;
  const labels = async () => (await admin.getByTestId("salary-line-group-label").allInnerTexts()).map((t) => t.trim());
  await admin.goto(url);
  await admin.getByText("勤務内訳").first().waitFor({ timeout: 20000 });
  log("最初の並び（月給・交通費・管理手当・営業手当）", (await labels()).join(",") === "月給,交通費,管理手当,営業手当", (await labels()).join(","));

  // 営業手当を▲で交通費の上へ
  const rowOf = (name) => admin.getByTestId("salary-line-group-label").filter({ hasText: new RegExp(`^${name}$`) }).locator("xpath=ancestor::div[.//button[@aria-label='上へ']][1]");
  await rowOf("営業手当").getByRole("button", { name: "上へ" }).click();
  await admin.waitForTimeout(600);
  await rowOf("営業手当").getByRole("button", { name: "上へ" }).click();
  await admin.waitForTimeout(1000);
  log("▲で営業手当を交通費の上へ", (await labels()).join(",") === "月給,営業手当,交通費,管理手当", (await labels()).join(","));

  // 交通費の単価と、管理手当の数量を直す
  await admin.getByText("▽1件ずつ").nth(2).click();
  const inputs = admin.locator("tr", { hasText: "交通費" }).locator("input[type=number]");
  await inputs.nth(1).fill("42000");
  await inputs.nth(1).blur();
  await admin.waitForTimeout(1200);
  await admin.goto(url);
  await admin.getByText("勤務内訳").first().waitFor();
  log("交通費の単価を直しても位置が変わらない", (await labels()).join(",") === "月給,営業手当,交通費,管理手当", (await labels()).join(","));
  await admin.getByText("▽1件ずつ").nth(3).click();
  const kanri = admin.locator("tr", { hasText: "管理手当" }).locator("input[type=number]");
  await kanri.nth(0).fill("2");
  await kanri.nth(0).blur();
  await admin.waitForTimeout(1200);
  await admin.goto(url);
  await admin.getByText("勤務内訳").first().waitFor();
  log("管理手当の数量を直しても位置が変わらない", (await labels()).join(",") === "月給,営業手当,交通費,管理手当", (await labels()).join(","));
  const slipId = psql(`select id from "SalarySlip" where "staffUserId"='${staffId}' and "targetMonth"='${month}';`);
  log("直した金額が入っている", psql(`select string_agg(description||':'||amount, ',' order by description) from "SalarySlipLine" where "salarySlipId"='${slipId}';`) === "交通費:42000,営業手当:80000,月給:150000,管理手当:50000");

  // 発行日を入れて発行
  await admin.getByLabel("発行日").fill(`${month}-01`);
  await admin.waitForTimeout(1000);
  log("発行日を保存できる", psql(`select "issueDate" from "SalarySlip" where id='${slipId}';`) === `${month}-01`);
  await admin.getByRole("button", { name: "PDFで明細を発行する" }).click();
  await admin.waitForTimeout(2000);
  log("発行するとPDFの発行日が手で入れた日になる", psql(`select snapshot->>'issuedAt' from "SalarySlipIssue" where "salarySlipId"='${slipId}';`) === `${month}-01`);

  // 内容を修正する → 一覧の✕で明細ごと削除
  await admin.goto(url);
  await admin.getByRole("button", { name: "内容を修正する" }).click();
  await admin.waitForTimeout(1500);
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}`);
  const row = admin.getByTestId("draft-slip-row").filter({ hasText: "並び順社員" });
  await row.getByTestId("delete-draft").click();
  await admin.waitForTimeout(1500);
  log("修正中の明細を✕で削除できる", psql(`select count(*) from "SalarySlip" where id='${slipId}';`) === "0");
  log(
    "発行の記録は無料枠を数えるために残る",
    psql(`select count(*) from "SalarySlipIssue" where "salarySlipId" is null and "companyId"='${companyId}' and "targetMonth"='${month}' and "countsAgainstQuota";`) === "1",
  );

  console.log(process.exitCode ? "PAYROLL ORDER SMOKE TEST HAD FAILURES" : "PAYROLL ORDER SMOKE TEST PASSED");
} catch (err) {
  console.error("PAYROLL ORDER SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-order-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
