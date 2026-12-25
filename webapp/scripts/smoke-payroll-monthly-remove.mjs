import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 月給の人の給料明細と、手当・控除の✕：
// ・月給の人は「月給」の行が自動で入る（前の月から0円で引き継いだ「月給」の行は置き換える）。勤務ごとには払わない
// ・月給の人の依頼主の勤務には、単価未設定の案内を出さない
// ・手当・勤務から入る控除・固定の控除・月給の行を✕で消せる。開き直しても戻らない
// ・「✕で外した手当・控除など」から戻せる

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
  await admin.fill("#email", `mon-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", `月給確認株式会社${suffix}`);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='月給確認株式会社${suffix}';`);
  psql(`update "Company" set "agencyEnabled"=true where id='${companyId}';`);

  const staffId = psql(`insert into "User" (id, email, name, "isProxy", "createdAt", "updatedAt") values (gen_random_uuid()::text, 'mon-staff-${suffix}@example.com', '月給社員', true, now(), now()) returning id;`);
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role, "createdAt") values (gen_random_uuid()::text, '${staffId}', '${companyId}', 'STAFF', now());`);
  const tpl = psql(
    `insert into "ContractTemplate" (id, "companyId", title, "employmentType", "workplaceType", "jobDescription", "scheduleType", "wageType", "wageAmount", "contractPeriodType", "contractStartDate", status, "updatedAt") values (gen_random_uuid()::text, '${companyId}', '正社員契約', 'FULL_TIME', 'INHOUSE', '事務', 'SHIFT', 'MONTHLY', 250000, 'INDEFINITE', '2026-01-01', 'LOCKED', now()) returning id;`,
  );
  const contractId = psql(
    `insert into "StaffContract" (id, "templateId", "staffUserId", "wageAmountSnapshot", "contractStartDate", status, "consentedAt", "updatedAt") values (gen_random_uuid()::text, '${tpl}', '${staffId}', 250000, '2026-01-01', 'ACTIVE', now(), now()) returning id;`,
  );
  psql(`insert into "StaffContractWageVersion" (id, "staffContractId", "wageAmount", "effectiveFrom") values (gen_random_uuid()::text, '${contractId}', 250000, '2026-01-01');`);
  const relId = psql(`insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "proxyName", status, "createdAt") values (gen_random_uuid()::text, '${companyId}', '${companyId}', '月給倶楽部${suffix}', 'ACTIVE', now()) returning id;`);
  const allowId = psql(`insert into "Allowance" (id, "companyId", name, "staffAmount") values (gen_random_uuid()::text, '${companyId}', '帯同手当', 1000) returning id;`);
  const dedId = psql(`insert into "Allowance" (id, "companyId", name, "staffAmount", "isDeduction") values (gen_random_uuid()::text, '${companyId}', '食堂利用', 400, true) returning id;`);

  const today = psql(`select ((now() at time zone 'Asia/Tokyo')::date)::text;`);
  const month = today.slice(0, 7);
  const [y, m] = month.split("-").map(Number);
  const prev = `${m === 1 ? y - 1 : y}-${String(m === 1 ? 12 : m - 1).padStart(2, "0")}`;
  // 前の月の明細で、手で「月給」を入れていた（翌月には0円で引き継がれていた）
  const prevSlip = psql(
    `insert into "SalarySlip" (id, "companyId", "staffUserId", "targetMonth", status, deductions, "createdAt", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', '${prev}', 'DRAFT', jsonb_build_array(jsonb_build_object('id','fixed-0','label','社会保険料','amount',30000), jsonb_build_object('id','fixed-3','label','所得税','amount',5000)), now(), now()) returning id;`,
  );
  psql(`insert into "SalarySlipLine" (id, "salarySlipId", kind, description, hours, rate, amount) values (gen_random_uuid()::text, '${prevSlip}', 'CUSTOM', '月給', 1, 250000, 250000);`);
  psql(`insert into "SalarySlipLine" (id, "salarySlipId", kind, description, hours, rate, amount) values (gen_random_uuid()::text, '${prevSlip}', 'CUSTOM', '営業手当', 1, 80000, 80000);`);

  // 今月：依頼主の勤務1件（手当・食堂利用つき）
  const s = psql(
    `insert into "Shift" (id, "companyId", "staffUserId", source, "companyRelationshipId", date, "startTime", "endTime", "taskName", status, "createdVia", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'CLIENT', '${relId}', '${today}', '07:00', '13:00', 'キャディ', 'CONFIRMED', 'ASSIGN', now()) returning id;`,
  );
  psql(
    `insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "approvalStatus", "clockIn", "clockOut", "computedMinutes", "submittedAt", "updatedAt") values (gen_random_uuid()::text, '${s}', '${staffId}', 'WORKED', 'APPROVED', '${today}T07:00:00+09:00', '${today}T13:00:00+09:00', 360, now(), now());`,
  );
  psql(`insert into "ShiftAllowance" (id, "shiftId", "allowanceId", amount) values (gen_random_uuid()::text, '${s}', '${allowId}', 1000);`);
  psql(`insert into "ShiftAllowance" (id, "shiftId", "allowanceId", amount) values (gen_random_uuid()::text, '${s}', '${dedId}', 400);`);

  const open = async () => {
    await admin.goto(`http://localhost:3000/company/payroll?month=${month}&staff=${staffId}`);
    await admin.getByText("勤務内訳").first().waitFor({ timeout: 20000 });
    // 「まとめる」の表示では、行の▽を開くと✕が出る
    while ((await admin.getByText("▽1件ずつ").count()) > 0) await admin.getByText("▽1件ずつ").first().click();
  };
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}&staff=${staffId}`);
  await admin.getByText("勤務内訳").first().waitFor({ timeout: 20000 });
  const salaryRow = (await admin.getByTestId("salary-line-group-label").filter({ hasText: /^月給$/ }).locator("xpath=..").innerText()).replace(/\s+/g, "");
  log("月給の行は「1×250,000円」と出さず金額だけ", !salaryRow.includes("×"), salaryRow);
  await open();
  const slipId = psql(`select id from "SalarySlip" where "staffUserId"='${staffId}' and "targetMonth"='${month}';`);
  const lines = () => psql(`select coalesce(string_agg(description||':'||amount, ',' order by description), '') from "SalarySlipLine" where "salarySlipId"='${slipId}';`);
  const first = lines();
  log("月給の行（250,000円）が自動で入り、0円で引き継いだ「月給」は残らない", first.includes("月給:250000") && !first.includes("月給:0"), first);
  log("勤務ごとの行は入らず、手当は入る", !first.includes("勤務") && first.includes("帯同手当:1000"), first);
  log("月給の人の勤務には単価未設定の案内を出さない", !(await admin.locator("body").innerText()).includes("単価が決まらず"));
  log("勤務から入る控除（食堂利用）が入る", (await admin.getByTestId("auto-deduction").count()) === 1);
  log("手で入れた手当（営業手当）は前の月の金額のまま引き継ぐ", first.includes("営業手当:80000"), first);
  log("手で入れた「月給」は引き継がず、契約の月給の行だけ", (first.match(/月給:/g) ?? []).length === 1, first);

  // ✕で消す：手当・食堂利用・所得税
  await admin.getByRole("button", { name: new RegExp("帯同手当を消す") }).click();
  await admin.waitForTimeout(800);
  await admin.getByRole("button", { name: "食堂利用を消す" }).click();
  await admin.waitForTimeout(800);
  await admin.getByRole("button", { name: "所得税を消す" }).click();
  await admin.waitForTimeout(1200);
  await open();
  const after = lines();
  log("手当を✕で消すと、開き直しても戻らない", !after.includes("帯同手当") && after.includes("月給:250000"), after);
  const ded = psql(`select deductions::text from "SalarySlip" where id='${slipId}';`);
  log("食堂利用・所得税を✕で消すと、開き直しても戻らない（社会保険料は残る）", !ded.includes("食堂利用") && !ded.includes("所得税") && ded.includes("社会保険料"), ded);

  // 月給の行も✕で消せる
  await admin.getByRole("button", { name: "月給を消す" }).click();
  await admin.waitForTimeout(1200);
  await open();
  log("月給の行も✕で消せて、開き直しても戻らない", !lines().includes("月給"), lines());

  // 戻す
  const excluded = admin.getByTestId("excluded-salary-lines");
  await excluded.getByRole("button", { name: /✕で外した手当・控除など（3件）/ }).click();
  const rowFor = (label) => excluded.locator("li", { hasText: label });
  await rowFor("月給").getByRole("button", { name: "明細に戻す" }).click();
  await admin.waitForTimeout(1200);
  await open();
  log("「明細に戻す」で月給の行が戻る", lines().includes("月給:250000"), lines());
  await admin.getByTestId("excluded-salary-lines").getByRole("button", { name: /（2件）/ }).click();
  await admin.getByTestId("excluded-salary-lines").locator("li", { hasText: "食堂利用" }).getByRole("button", { name: "明細に戻す" }).click();
  await admin.waitForTimeout(1200);
  await open();
  log("「明細に戻す」で食堂利用も戻る", (await admin.getByTestId("auto-deduction").count()) === 1);

  console.log(process.exitCode ? "PAYROLL MONTHLY SMOKE TEST HAD FAILURES" : "PAYROLL MONTHLY SMOKE TEST PASSED");
} catch (err) {
  console.error("PAYROLL MONTHLY SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-monthly-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
