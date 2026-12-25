import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { expandSalaryGroups } from "./_lib/salarySlip.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 「基本給と同じ」の単価と、未確認の勤務先×業務内容を必ず聞く：
// ・依頼主の現場の勤務でスタッフの単価が無ければ、雇用契約の業務内容と同じ名前でも「●●の「A」は、基本給と同じでいいですか？」と聞く
// ・発行する時に未確認があれば確認が出る（キャンセルすれば発行しない）
// ・［基本給と同じにする］で「基本給と同じ」の単価になり、聞かれなくなる。スタッフ詳細に「基本給と同じ（時給1,200円）」と出る
// ・「基本給と同じ」の単価にも残業を付けられる
// ・前の「基本給のままでいい」は、働いた勤務先×業務内容ごとの「基本給と同じ」の単価に移される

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
  await fillPersonName(admin, "基本給担当");
  await admin.fill("#email", `bw-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", `基本給株式会社${suffix}`);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='基本給株式会社${suffix}';`);
  psql(`update "Company" set "agencyEnabled"=true, "teeBalance"=10 where id='${companyId}';`);

  const addStaff = (name) => {
    const id = psql(`insert into "User" (id, email, name, "isProxy", "createdAt", "updatedAt") values (gen_random_uuid()::text, 'bw-' || gen_random_uuid()::text || '@example.com', '${name}', true, now(), now()) returning id;`);
    psql(`insert into "CompanyMembership" (id, "userId", "companyId", role, "createdAt") values (gen_random_uuid()::text, '${id}', '${companyId}', 'STAFF', now());`);
    const tpl = psql(
      `insert into "ContractTemplate" (id, "companyId", title, "employmentType", "workplaceType", "jobDescription", "scheduleType", "wageType", "wageAmount", "contractPeriodType", "contractStartDate", status, "updatedAt") values (gen_random_uuid()::text, '${companyId}', 'アルバイト契約', 'PART_TIME', 'INHOUSE', 'キャディ', 'SHIFT', 'HOURLY', 1200, 'INDEFINITE', '2026-01-01', 'LOCKED', now()) returning id;`,
    );
    const contractId = psql(
      `insert into "StaffContract" (id, "templateId", "staffUserId", "wageAmountSnapshot", "contractStartDate", status, "consentedAt", "updatedAt") values (gen_random_uuid()::text, '${tpl}', '${id}', 1200, '2026-01-01', 'ACTIVE', now(), now()) returning id;`,
    );
    psql(`insert into "StaffContractWageVersion" (id, "staffContractId", "wageAmount", "effectiveFrom") values (gen_random_uuid()::text, '${contractId}', 1200, '2026-01-01');`);
    return id;
  };
  const staffId = addStaff("基本給スタッフ");
  const relName = `基本給ゴルフ${suffix}`;
  const relId = psql(
    `insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "proxyName", status, "createdAt") values (gen_random_uuid()::text, '${companyId}', '${companyId}', '${relName}', 'ACTIVE', now()) returning id;`,
  );
  const date = psql(`select ((now() at time zone 'Asia/Tokyo')::date - 3)::text;`);
  const month = date.slice(0, 7);
  const addWork = (sid, task) => {
    const id = psql(
      `insert into "Shift" (id, "companyId", "staffUserId", source, "companyRelationshipId", date, "startTime", "endTime", "taskName", status, "createdVia", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${sid}', 'CLIENT', '${relId}', '${date}', '07:00', '17:00', '${task}', 'CONFIRMED', 'ASSIGN', now()) returning id;`,
    );
    psql(`insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "computedMinutes", "approvalStatus", "submittedAt", "updatedAt") values (gen_random_uuid()::text, '${id}', '${sid}', 'WORKED', 540, 'APPROVED', now(), now());`);
  };
  addWork(staffId, "キャディ");

  // --- 給料明細：雇用契約の業務内容（キャディ）と同じ名前でも、依頼主の現場なら聞く ---
  const payrollUrl = `http://localhost:3000/company/payroll?month=${month}&staff=${staffId}`;
  await admin.goto(payrollUrl);
  await expandSalaryGroups(admin);
  const q = admin.getByTestId("base-wage-question");
  await q.waitFor({ timeout: 15000 });
  log("「基本給ゴルフの「キャディ」は、基本給と同じでいいですか？」と聞かれる", (await q.innerText()).includes(`${relName}の「キャディ」は、基本給と同じでいいですか？`));
  const slipId = psql(`select id from "SalarySlip" where "staffUserId"='${staffId}' and "targetMonth"='${month}';`);
  log("決まるまでは基本給（時給1,200円）で仮に計算", psql(`select hours||'x'||rate from "SalarySlipLine" where "salarySlipId"='${slipId}' and kind='SHIFT';`) === "9x1200");

  // 発行しようとすると確認が出る（キャンセルすると発行しない）
  let dialogMessage = "";
  admin.once("dialog", (d) => {
    dialogMessage = d.message();
    d.dismiss();
  });
  await admin.getByRole("button", { name: "PDFで明細を発行する" }).click();
  await admin.waitForTimeout(800);
  log("発行しようとすると「未確認です。基本給で計算したまま発行しますか？」と出る", dialogMessage.includes("未確認です") && dialogMessage.includes("キャディ"));
  log("キャンセルすると発行しない", psql(`select status from "SalarySlip" where id='${slipId}';`) === "DRAFT");

  // ［基本給と同じにする］
  await admin.getByTestId("rate-fix-group").getByRole("button", { name: "基本給と同じにする" }).click();
  await admin.waitForTimeout(1500);
  await admin.reload();
  await expandSalaryGroups(admin, { timeout: 5000 });
  await admin.waitForTimeout(800);
  log("［基本給と同じにする］で、もう聞かれない", (await admin.getByTestId("base-wage-question").count()) === 0);
  log("スタッフの単価として「基本給と同じ」が登録される", psql(`select "followsBaseWage"::text from "StaffTaskRate" where "staffUserId"='${staffId}' and "taskName"='キャディ' and "companyRelationshipId"='${relId}';`) === "true");

  // スタッフ詳細：「基本給と同じ（時給1200円）」、残業を付ける
  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=基本給スタッフ");
  const panel = admin.locator("div.fixed.inset-0.z-30").last();
  await panel.getByRole("button", { name: "業務内容単価" }).click();
  const card = panel.getByTestId("staff-rate-card").filter({ hasText: "キャディ" }).first();
  await card.waitFor({ timeout: 15000 });
  log("スタッフ詳細に「基本給と同じ（時給1200円）」と出る", (await card.innerText()).includes("基本給と同じ（時給1200円）"));
  await card.getByRole("button", { name: "変更", exact: true }).click();
  const form = admin.getByTestId("rate-settings-dialog");
  await form.getByLabel("残業あり").check();
  await form.getByLabel("残業になる時間").fill("8");
  await form.getByLabel("残業の割増（%）").fill("25");
  await form.getByRole("button", { name: "保存" }).click();
  await admin.waitForTimeout(1200);
  await admin.goto(payrollUrl);
  await expandSalaryGroups(admin);
  await admin.locator("tr[data-kind=OVERTIME]").first().waitFor({ timeout: 15000 });
  const lines = psql(`select string_agg(kind||':'||hours||'x'||rate, ',' order by kind::text) from "SalarySlipLine" where "salarySlipId"='${slipId}';`);
  log(`「基本給と同じ」の単価にも残業が付く（8時間×1,200円＋残業1時間×1,500円）（${lines}）`, lines === "SHIFT:8x1200,OVERTIME:1x1500" || lines === "OVERTIME:1x1500,SHIFT:8x1200");

  // --- 前の「基本給のままでいい」の移し替え（マイグレーション） ---
  const oldStaff = addStaff("前の基本給スタッフ");
  addWork(oldStaff, "清掃");
  psql(`update "CompanyMembership" set "baseWageTaskNames"='["清掃"]'::jsonb where "userId"='${oldStaff}';`);
  execSync(`PGPASSWORD=postgres psql -h localhost -U postgres -d teera -q -f prisma/migrations/20261201210000_follows_base_wage/migration.sql`);
  log(
    "「基本給のままでいい」にしていた業務内容は、働いた勤務先ごとの「基本給と同じ」の単価になる",
    psql(`select count(*) from "StaffTaskRate" where "staffUserId"='${oldStaff}' and "taskName"='清掃' and "companyRelationshipId"='${relId}' and "followsBaseWage";`) === "1",
  );
  execSync(`PGPASSWORD=postgres psql -h localhost -U postgres -d teera -q -f prisma/migrations/20261201210000_follows_base_wage/migration.sql`);
  log("移し替えはもう一度流しても増えない", psql(`select count(*) from "StaffTaskRate" where "staffUserId"='${oldStaff}' and "taskName"='清掃';`) === "1");
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}&staff=${oldStaff}`);
  await expandSalaryGroups(admin);
  await admin.locator("tr[data-kind=SHIFT]").first().waitFor({ timeout: 15000 });
  log("移し替えた後は聞かれない", (await admin.getByTestId("base-wage-question").count()) === 0);

  console.log(process.exitCode ? "BASE WAGE FOLLOW SMOKE TEST HAD FAILURES" : "BASE WAGE FOLLOW SMOKE TEST PASSED");
} catch (err) {
  console.error("BASE WAGE FOLLOW SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-base-wage-follow-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
