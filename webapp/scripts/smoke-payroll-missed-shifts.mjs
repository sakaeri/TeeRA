import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 前の月までの入れ忘れ（明細を出した後に承認した勤務など）：
// ・明細を出した月に、明細に入っていない承認済みの勤務があれば、次の月の明細の上に出る（一覧には「入れ忘れあり」）
// ・「入れる」でこの明細に入る（開き直しても残る）。入れた行を✕で消すと入れ忘れに戻る
// ・「❌」で払わない：この月の「✕で外した勤務」に（前の月の勤務）として残り、「戻す」で入れ忘れに戻る
// ・入れた・❌にした勤務は、翌月の明細には出ない
// ・業務委託の仮スタッフは、確認を依頼せず会社が支払明細を発行する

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
async function waitDb(sql, expected, ms = 8000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (psql(sql) === expected) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}
function monthAgo(n) {
  const d = new Date(Date.now() + 9 * 3600e3);
  const p = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - n, 1));
  return `${p.getUTCFullYear()}-${String(p.getUTCMonth() + 1).padStart(2, "0")}`;
}

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const admin = await (await browser.newContext()).newPage();
const suffix = Date.now();
const companyName = `入れ忘れ株式会社${suffix}`;
const m2 = monthAgo(2);
const m1 = monthAgo(1);
const m0 = monthAgo(0);

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "給与担当");
  await admin.fill("#email", `missed-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", companyName);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='${companyName}';`);

  const staffId = psql(
    `with ins as (insert into "User" (id, email, name, "updatedAt") values (gen_random_uuid()::text, 'missed-staff-${suffix}@example.com', '入忘花子', now()) returning id) select id from ins;`,
  );
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role) values (gen_random_uuid()::text, '${staffId}', '${companyId}', 'STAFF');`);
  const tpl = psql(
    `insert into "ContractTemplate" (id, "companyId", title, "employmentType", "workplaceType", "jobDescription", "scheduleType", "wageType", "wageAmount", "contractPeriodType", "contractStartDate", status, "updatedAt") values (gen_random_uuid()::text, '${companyId}', '業務委託契約', 'CONTRACTOR', 'INHOUSE', 'キャディ', 'SHIFT', 'HOURLY', 1000, 'INDEFINITE', '2026-01-01', 'LOCKED', now()) returning id;`,
  );
  const contractId = psql(
    `insert into "StaffContract" (id, "templateId", "staffUserId", "wageAmountSnapshot", "contractStartDate", status, "consentedAt", "partyName", "partyAddress", "updatedAt") values (gen_random_uuid()::text, '${tpl}', '${staffId}', 1000, '2026-01-01', 'ACTIVE', now(), '入忘 花子', '東京都', now()) returning id;`,
  );
  psql(`insert into "StaffContractWageVersion" (id, "staffContractId", "wageAmount", "effectiveFrom") values (gen_random_uuid()::text, '${contractId}', 1000, '2026-01-01');`);
  const addShift = (date, minutes) => {
    const shiftId = psql(
      `insert into "Shift" (id, "companyId", "staffUserId", source, "taskName", date, "startTime", "endTime", "isAllDay", "isUndecided", status, "createdVia", "createdAt", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'INHOUSE', 'キャディ', '${date}', '08:00', '17:00', false, false, 'CONFIRMED', 'ASSIGN', now(), now()) returning id;`,
    );
    psql(
      `insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "approvalStatus", "computedMinutes", "submittedAt", "createdAt", "updatedAt") values (gen_random_uuid()::text, '${shiftId}', '${staffId}', 'WORKED', 'APPROVED', ${minutes}, now(), now(), now());`,
    );
    return shiftId;
  };
  const slipUrl = (m) => `http://localhost:3000/company/payroll?month=${m}&staff=${staffId}`;
  const openSlip = async (m) => {
    await admin.goto(slipUrl(m));
    await admin.getByRole("heading", { name: "勤務内訳" }).waitFor();
  };
  const slipOf = (m) => psql(`select id from "SalarySlip" where "staffUserId"='${staffId}' and "targetMonth"='${m}';`);

  // 2か月前：勤務1件で明細を作って出した（発行済み）。その後に2件を承認した
  addShift(`${m2}-03`, 480);
  await openSlip(m2);
  psql(`update "SalarySlip" set status='ISSUED' where id='${slipOf(m2)}';`);
  const lateA = addShift(`${m2}-10`, 300); // 5,000円
  const lateB = addShift(`${m2}-17`, 120); // 2,000円
  addShift(`${m1}-05`, 60);

  // 先月の明細：入れ忘れが出る
  await openSlip(m1);
  const box = admin.getByTestId("missed-shifts");
  await box.waitFor();
  log("前の月の入れ忘れが2件出る", (await box.getByTestId("missed-shift-row").count()) === 2 && (await box.innerText()).includes("5,000円"));
  await admin.goto(`http://localhost:3000/company/payroll?month=${m1}`);
  log("下書き中の一覧に「入れ忘れあり」と出る", (await admin.getByTestId("missed-shifts-chip").count()) === 1);

  // 入れる
  await openSlip(m1);
  const slip1 = slipOf(m1);
  await box.getByTestId("missed-shift-row").filter({ hasText: "5,000円" }).getByRole("button", { name: "入れる" }).click();
  log("「入れる」で明細に入る", await waitDb(`select count(*) from "SalarySlipLine" where "salarySlipId"='${slip1}' and "shiftId"='${lateA}' and kind='SHIFT';`, "1"));
  await admin.reload();
  await admin.getByRole("heading", { name: "勤務内訳" }).waitFor();
  log(
    "開き直しても残り、入れ忘れは1件になる",
    psql(`select count(*) from "SalarySlipLine" where "salarySlipId"='${slip1}' and "shiftId"='${lateA}';`) === "1" && (await box.getByTestId("missed-shift-row").count()) === 1,
  );

  // 入れた行を✕で消すと、入れ忘れに戻る
  await admin.locator("main").getByRole("radio", { name: "1件ずつ" }).click();
  await waitDb(`select "groupShiftLines" from "SalarySlip" where id='${slip1}';`, "f");
  await admin.reload();
  await admin.getByRole("button", { name: new RegExp(`${m2}-10.*を消す`) }).click();
  await waitDb(`select count(*) from "SalarySlipLine" where "salarySlipId"='${slip1}' and "shiftId"='${lateA}';`, "0");
  await admin.reload();
  await box.waitFor();
  log("入れた行を✕で消すと入れ忘れに戻る（2件）", (await box.getByTestId("missed-shift-row").count()) === 2);
  await admin.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/missed-shifts.png" });

  // ❌（払わない）→「✕で外した勤務」に残る →「戻す」で入れ忘れに戻る → もう一度❌
  const [, bm, bd] = `${m2}-17`.split("-").map(Number);
  await box.getByRole("button", { name: `${bm}/${bd}の勤務を入れない` }).click();
  await waitDb(`select "excludedShiftIds"::text like '%${lateB}%' from "SalarySlip" where id='${slip1}';`, "t");
  await admin.reload();
  await admin.getByRole("heading", { name: "勤務内訳" }).waitFor();
  log("❌にすると入れ忘れから消える", (await box.getByTestId("missed-shift-row").count()) === 1);
  const excluded = admin.getByTestId("excluded-salary-shifts");
  await excluded.getByRole("button", { name: /で外した勤務/ }).click();
  log("「✕で外した勤務」に（前の月の勤務）として残る", (await excluded.innerText()).includes("前の月の勤務"));
  await excluded.getByRole("button", { name: "戻す" }).click();
  await waitDb(`select "excludedShiftIds"::text like '%${lateB}%' from "SalarySlip" where id='${slip1}';`, "f");
  await admin.reload();
  await box.waitFor();
  log("「戻す」で入れ忘れに戻る（明細には入らない）", (await box.getByTestId("missed-shift-row").count()) === 2 && psql(`select count(*) from "SalarySlipLine" where "shiftId"='${lateB}';`) === "0");
  await box.getByRole("button", { name: `${bm}/${bd}の勤務を入れない` }).click();
  await waitDb(`select "excludedShiftIds"::text like '%${lateB}%' from "SalarySlip" where id='${slip1}';`, "t");
  await admin.reload();
  await box.getByRole("button", { name: "入れる" }).click();
  await waitDb(`select count(*) from "SalarySlipLine" where "salarySlipId"='${slip1}' and "shiftId"='${lateA}';`, "1");
  await admin.reload();
  await admin.getByRole("heading", { name: "勤務内訳" }).waitFor();
  log("入れ忘れが無くなると知らせは消える", (await box.count()) === 0);
  log("先月の明細：先月の勤務1,000円＋入れた5,000円", psql(`select sum(amount) from "SalarySlipLine" where "salarySlipId"='${slip1}';`) === "6000");

  // 先月の明細を出した後の今月：入れた・❌にした勤務は出ない
  psql(`update "SalarySlip" set status='ISSUED' where id='${slip1}';`);
  await openSlip(m0);
  log("翌月には、入れた・❌にした勤務は出ない", (await box.count()) === 0);

  // 業務委託の仮スタッフ：確認を依頼せず、会社が支払明細を発行する
  await openSlip(m0);
  log("業務委託の人（本登録）には「スタッフに確認を依頼」が出る", (await admin.getByTestId("slip-request").count()) === 1);
  psql(`update "User" set "isProxy"=true where id='${staffId}';`);
  await openSlip(m0);
  log(
    "仮スタッフなら「PDFで明細を発行する」が出て、確認の依頼は出ない",
    (await admin.getByTestId("proxy-contractor-note").count()) === 1 &&
      (await admin.getByTestId("slip-request").count()) === 0 &&
      (await admin.getByRole("button", { name: "PDFで明細を発行する", exact: true }).count()) === 1,
  );

  console.log(process.exitCode ? "PAYROLL MISSED SHIFTS SMOKE TEST FAILED" : "PAYROLL MISSED SHIFTS SMOKE TEST PASSED");
} catch (e) {
  console.error("PAYROLL MISSED SHIFTS SMOKE TEST FAILED", e);
  await admin.screenshot({ path: "/tmp/missed-fail.png" }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
}
