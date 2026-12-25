import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 給料明細に勤務が入らない時の、雇用契約まわりの案内：
// ・雇用契約書がない →「雇用契約書がまだないため、勤務が入っていません」
// ・同意待ちの契約しかない →「まだ同意待ちです。同意されると、勤務が自動で入ります」
// ・契約の開始日より前の勤務 →「開始日より前のため、まだ入っていません」＋［開始日を◯/◯に直す］
//   押すと契約の開始日と最初の基本給の開始日がずれ、勤務が入り、スタッフにお知らせが届く

function log(label, ok, detail) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${!ok && detail !== undefined ? ` — ${detail}` : ""}`);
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
  await fillPersonName(admin, "契約案内担当");
  await admin.fill("#email", `scn-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.getByText("確認メールを送信しました").waitFor({ timeout: 30000 });
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", `契約案内株式会社${suffix}`);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='契約案内株式会社${suffix}';`);

  const date = psql(`select ((now() at time zone 'Asia/Tokyo')::date - 3)::text;`);
  const nextDay = psql(`select ('${date}'::date + 1)::text;`);
  const month = date.slice(0, 7);
  const [, m, d] = date.split("-").map(Number);
  const [, nm, nd] = nextDay.split("-").map(Number);

  const addStaff = (name, contract) => {
    const id = psql(`insert into "User" (id, email, name, "isProxy", "createdAt", "updatedAt") values (gen_random_uuid()::text, 'scn-' || gen_random_uuid()::text || '@example.com', '${name}', true, now(), now()) returning id;`);
    psql(`insert into "CompanyMembership" (id, "userId", "companyId", role, "createdAt") values (gen_random_uuid()::text, '${id}', '${companyId}', 'STAFF', now());`);
    let contractId = null;
    if (contract) {
      const tpl = psql(
        `insert into "ContractTemplate" (id, "companyId", title, "employmentType", "workplaceType", "jobDescription", "scheduleType", "wageType", "wageAmount", "contractPeriodType", "contractStartDate", status, "updatedAt") values (gen_random_uuid()::text, '${companyId}', 'アルバイト契約', 'PART_TIME', 'INHOUSE', 'キャディ', 'SHIFT', 'HOURLY', 1200, 'INDEFINITE', '${contract.start}', 'LOCKED', now()) returning id;`,
      );
      contractId = psql(
        `insert into "StaffContract" (id, "templateId", "staffUserId", "wageAmountSnapshot", "contractStartDate", status, "consentedAt", "updatedAt") values (gen_random_uuid()::text, '${tpl}', '${id}', 1200, '${contract.start}', '${contract.status}', now(), now()) returning id;`,
      );
      psql(`insert into "StaffContractWageVersion" (id, "staffContractId", "wageAmount", "effectiveFrom") values (gen_random_uuid()::text, '${contractId}', 1200, '${contract.start}');`);
    }
    const shiftId = psql(
      `insert into "Shift" (id, "companyId", "staffUserId", source, date, "startTime", "endTime", "taskName", status, "createdVia", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${id}', 'INHOUSE', '${date}', '09:00', '18:00', 'キャディ', 'CONFIRMED', 'ASSIGN', now()) returning id;`,
    );
    psql(`insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "computedMinutes", "approvalStatus", "submittedAt", "updatedAt") values (gen_random_uuid()::text, '${shiftId}', '${id}', 'WORKED', 480, 'APPROVED', now(), now());`);
    return { id, contractId };
  };
  const openSlip = async (staffId) => {
    await admin.goto(`http://localhost:3000/company/payroll?month=${month}&staff=${staffId}`);
    await admin.getByText("勤務内訳").first().waitFor({ timeout: 30000 });
  };
  const notice = () => admin.getByTestId("salary-contract-notice");

  // 契約がない
  const none = addStaff("契約なしスタッフ", null);
  await openSlip(none.id);
  log("契約がない時：「雇用契約書がまだないため、勤務が入っていません」", (await notice().innerText()).includes("雇用契約書がまだないため、勤務が入っていません"));
  log("［契約書を作る］で契約書管理へ", (await notice().getByRole("link", { name: "契約書を作る" }).getAttribute("href")) === `/company/roster?staff=${none.id}&tab=contracts`);

  // 同意待ち
  const pending = addStaff("同意待ちスタッフ", { start: "2026-01-01", status: "PENDING_CONSENT" });
  await openSlip(pending.id);
  log("同意待ちの時：「まだ同意待ちです。同意されると、勤務が自動で入ります」", (await notice().innerText()).includes("まだ同意待ちです。同意されると、勤務が自動で入ります"));

  // 開始日より前
  const before = addStaff("開始日前スタッフ", { start: nextDay, status: "ACTIVE" });
  await openSlip(before.id);
  const text = await notice().innerText();
  log("開始日より前の時：「雇用契約の開始日は◯/◯からです。◯/◯の勤務（1件）は、開始日より前のため、まだ入っていません」", text.includes(`雇用契約の開始日は${nm}/${nd}からです。`) && text.includes(`${m}/${d}の勤務（1件）は、開始日より前のため、まだ入っていません`), text);
  const slipId = psql(`select id from "SalarySlip" where "staffUserId"='${before.id}' and "targetMonth"='${month}';`);
  log("直す前は勤務が入っていない", psql(`select count(*) from "SalarySlipLine" where "salarySlipId"='${slipId}' and kind='SHIFT';`) === "0");
  await notice().getByRole("button", { name: `開始日を${m}/${d}に直す` }).click();
  await notice().waitFor({ state: "detached", timeout: 15000 });
  log("［開始日を直す］で契約の開始日がずれる", psql(`select "contractStartDate"::text from "StaffContract" where id='${before.contractId}';`) === date);
  log("最初の基本給の開始日も一緒にずれる", psql(`select min("effectiveFrom")::text from "StaffContractWageVersion" where "staffContractId"='${before.contractId}';`) === date);
  log("契約はそのまま有効", psql(`select status from "StaffContract" where id='${before.contractId}';`) === "ACTIVE");
  await admin.waitForTimeout(800);
  log("勤務が明細に入る（8時間×1,200円）", psql(`select hours||'x'||rate from "SalarySlipLine" where "salarySlipId"='${slipId}' and kind='SHIFT';`) === "8x1200");
  log("スタッフにお知らせが届く", psql(`select count(*) from "StaffNotice" where "staffUserId"='${before.id}' and message like '雇用契約の開始日を${m}月${d}日に変更しました%';`) === "1");

  // 契約があって勤務が入る人には案内を出さない
  await openSlip(before.id);
  log("勤務が入っている時は案内を出さない", (await notice().count()) === 0);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
console.log(process.exitCode ? "SALARY CONTRACT NOTICE SMOKE TEST FAILED" : "SALARY CONTRACT NOTICE SMOKE TEST PASSED");
