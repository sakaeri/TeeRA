import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { expandSalaryGroups } from "./_lib/salarySlip.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 残業（単価ごと）：
// ・依頼主の単価・スタッフの単価に「残業：なし／あり（◯時間を超えた分を◯%増し・時給◯円）」を設定できる
// ・給料明細・請求書で、残業ありの勤務は「勤務」と「残業」の行に分かれる（残業なしは今まで通り）
// ・日給の単価でも残業を付けられる
// ・スタッフの単価で8時間より後・25%未満にすると、雇用のスタッフについての注意が出る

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
  await fillPersonName(admin, "残業担当");
  await admin.fill("#email", `ot-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", `残業株式会社${suffix}`);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='残業株式会社${suffix}';`);
  psql(`update "Company" set "agencyEnabled"=true where id='${companyId}';`);

  const staffId = psql(`insert into "User" (id, email, name, "isProxy", "createdAt", "updatedAt") values (gen_random_uuid()::text, 'ot-staff-${suffix}@example.com', '残業スタッフ', true, now(), now()) returning id;`);
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role, "createdAt") values (gen_random_uuid()::text, '${staffId}', '${companyId}', 'STAFF', now());`);
  const tpl = psql(
    `insert into "ContractTemplate" (id, "companyId", title, "employmentType", "workplaceType", "jobDescription", "scheduleType", "wageType", "wageAmount", "contractPeriodType", "contractStartDate", status, "updatedAt") values (gen_random_uuid()::text, '${companyId}', 'アルバイト契約', 'PART_TIME', 'INHOUSE', 'キャディ', 'SHIFT', 'HOURLY', 1200, 'INDEFINITE', '2026-01-01', 'LOCKED', now()) returning id;`,
  );
  const contractId = psql(
    `insert into "StaffContract" (id, "templateId", "staffUserId", "wageAmountSnapshot", "contractStartDate", status, "consentedAt", "updatedAt") values (gen_random_uuid()::text, '${tpl}', '${staffId}', 1200, '2026-01-01', 'ACTIVE', now(), now()) returning id;`,
  );
  psql(`insert into "StaffContractWageVersion" (id, "staffContractId", "wageAmount", "effectiveFrom") values (gen_random_uuid()::text, '${contractId}', 1200, '2026-01-01');`);
  const relId = psql(
    `insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "proxyName", status, "createdAt") values (gen_random_uuid()::text, '${companyId}', '${companyId}', '残業ゴルフ${suffix}', 'ACTIVE', now()) returning id;`,
  );
  const placementRate = (task, wageType, amount) => {
    const id = psql(`insert into "CompanyPlacementRate" (id, "companyId", "companyRelationshipId", "taskName") values (gen_random_uuid()::text, '${companyId}', '${relId}', '${task}') returning id;`);
    psql(`insert into "CompanyPlacementRateVersion" (id, "placementRateId", "wageType", amount, "effectiveFrom", "createdAt") values (gen_random_uuid()::text, '${id}', '${wageType}', ${amount}, '2020-01-01', now());`);
    return id;
  };
  const staffRate = (task, wageType, amount) => {
    const id = psql(`insert into "StaffTaskRate" (id, "companyId", "staffUserId", "taskName", "companyRelationshipId", "createdAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', '${task}', '${relId}', now()) returning id;`);
    psql(`insert into "StaffTaskRateVersion" (id, "staffTaskRateId", "wageType", amount, "effectiveFrom", "createdAt") values (gen_random_uuid()::text, '${id}', '${wageType}', ${amount}, '2020-01-01', now());`);
    return id;
  };
  const caddyP = placementRate("キャディ", "HOURLY", 1500);
  const cleanP = placementRate("清掃", "DAILY", 12000);
  const caddyS = staffRate("キャディ", "HOURLY", 1300);
  staffRate("清掃", "DAILY", 10000);
  const addWork = (date, task) => {
    const id = psql(
      `insert into "Shift" (id, "companyId", "staffUserId", source, "companyRelationshipId", date, "startTime", "endTime", "taskName", status, "createdVia", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'CLIENT', '${relId}', '${date}', '07:00', '17:00', '${task}', 'CONFIRMED', 'ASSIGN', now()) returning id;`,
    );
    psql(`insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "computedMinutes", "approvalStatus", "submittedAt", "updatedAt") values (gen_random_uuid()::text, '${id}', '${staffId}', 'WORKED', 540, 'APPROVED', now(), now());`);
    return id;
  };
  const day = (n) => psql(`select ((now() at time zone 'Asia/Tokyo')::date - ${n})::text;`);
  const dateA = day(3);
  const dateB = day(4);
  const month = dateA.slice(0, 7);
  addWork(dateA, "キャディ");
  addWork(dateB, "清掃");

  // --- 依頼主の単価：キャディは8時間超25%増し、清掃（日給）は8時間超時給1,800円 ---
  await admin.goto(`http://localhost:3000/company/roster?client=${relId}&clientTab=rates`);
  const setOt = async (card, after, kind, value) => {
    await card.getByRole("button", { name: "変更", exact: true }).click();
    const form = admin.getByTestId("rate-settings-dialog");
    await form.getByLabel("残業あり").check();
    await form.getByLabel("残業になる時間").fill(String(after));
    await form.getByLabel("残業の計算").selectOption(kind);
    await form.getByLabel(kind === "percent" ? "残業の割増（%）" : "残業の時給").fill(String(value));
    return form;
  };
  let form = await setOt(admin.getByTestId("client-rate-card").filter({ hasText: "キャディ" }).first(), 8, "percent", 25);
  await form.getByRole("button", { name: "保存" }).click();
  await admin.waitForTimeout(1200);
  form = await setOt(admin.getByTestId("client-rate-card").filter({ hasText: "清掃" }).first(), 8, "hourly", 1800);
  await form.getByRole("button", { name: "保存" }).click();
  await admin.waitForTimeout(1200);
  log(
    "依頼主の単価に残業を保存できる（キャディ：8時間超25%増し／清掃：8時間超時給1,800円）",
    psql(`select "overtimeAfterMinutes"||'|'||coalesce("overtimePercent"::text,'-')||'|'||coalesce("overtimeHourly"::text,'-') from "CompanyPlacementRate" where id='${caddyP}';`) === "480|25|-" &&
      psql(`select "overtimeAfterMinutes"||'|'||coalesce("overtimePercent"::text,'-')||'|'||coalesce("overtimeHourly"::text,'-') from "CompanyPlacementRate" where id='${cleanP}';`) === "480|-|1800",
  );
  log("単価のカードに「残業：8時間を超えた分は25%増し」と出る", (await admin.getByTestId("client-rate-card").filter({ hasText: "キャディ" }).first().innerText()).includes("8時間を超えた分は25%増し"));

  // --- スタッフの単価：キャディだけ8時間超25%増し（清掃は残業なし） ---
  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=残業スタッフ");
  const panel = admin.locator("div.fixed.inset-0.z-30").last();
  await panel.getByRole("button", { name: "業務内容単価" }).click();
  const staffCard = panel.getByTestId("staff-rate-card").filter({ hasText: "キャディ" }).first();
  form = await setOt(staffCard, 9, "percent", 25);
  log("スタッフの単価で9時間超にすると、雇用のスタッフについての注意が出る", (await form.innerText()).includes("25%以上の割増が必要"));
  await form.getByLabel("残業になる時間").fill("8");
  await form.getByRole("button", { name: "保存" }).click();
  await admin.waitForTimeout(1200);
  log("スタッフの単価に残業を保存できる", psql(`select "overtimeAfterMinutes"||'|'||"overtimePercent" from "StaffTaskRate" where id='${caddyS}';`) === "480|25");

  // --- 給料明細 ---
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}&staff=${staffId}`);
  await expandSalaryGroups(admin);
  await admin.locator("tr[data-kind=OVERTIME]").first().waitFor({ timeout: 15000 });
  const slip = psql(
    `select string_agg(l.kind||':'||l.hours||'x'||l.rate||'='||l.amount, ',' order by l.description) from "SalarySlipLine" l join "SalarySlip" s on s.id=l."salarySlipId" where s."staffUserId"='${staffId}' and s."targetMonth"='${month}';`,
  );
  log(`給料明細：キャディは勤務8時間＋残業1時間（1,300円の25%増し＝1,625円）、清掃（残業なし）は日給のまま（${slip}）`, slip.includes("SHIFT:8x1300=10400") && slip.includes("OVERTIME:1x1625=1625") && slip.includes("SHIFT:1x10000=10000") && slip.split("OVERTIME").length === 2);
  log("明細に「残業」の印が出る", (await admin.locator("tr[data-kind=OVERTIME]").first().innerText()).includes("残業"));

  // --- 請求書 ---
  await admin.goto(`http://localhost:3000/company/invoices?month=${month}&client=${relId}`);
  await admin.getByTestId("invoice-line-groups").waitFor({ timeout: 15000 });
  const inv = psql(
    `select string_agg(substr(l.description,12)||':'||l.hours||'x'||l.rate||'='||l.amount, ',' order by l.description) from "InvoiceLine" l join "Invoice" i on i.id=l."invoiceId" where i."companyRelationshipId"='${relId}' and i."periodLabel"='${month}';`,
  );
  log(`請求書：キャディは8時間＋残業1時間（1,875円）、清掃（日給）は1日＋残業1時間（時給1,800円）（${inv}）`, inv.includes("勤務（キャディ）:8x1500=12000") && inv.includes("残業（キャディ）:1x1875=1875") && inv.includes("勤務（清掃）:1x12000=12000") && inv.includes("残業（清掃）:1x1800=1800"));
  const labels = await admin.getByTestId("invoice-line-group-label").allInnerTexts();
  log("請求書の明細も「残業（キャディ）」の行にまとまる", labels.includes("残業（キャディ）"));

  console.log(process.exitCode ? "OVERTIME SMOKE TEST HAD FAILURES" : "OVERTIME SMOKE TEST PASSED");
} catch (err) {
  console.error("OVERTIME SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-overtime-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
