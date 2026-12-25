import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { openSlip, requestSlipToStaff, issueAsStaff } from "./_lib/companyStaffInvoice.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 前の仕組み（スタッフが作って提出した）の請求書の取り下げ（スタッフ）：
// ・確認待ちの請求書に「この請求書を取り下げる」が出る
// ・会社がまだ開いていなければ消える（会社の一覧にも出ない）
// ・会社が開いた後なら「取り下げ」として残り、会社の一覧に「取り下げ」と出る。勤務は未請求に戻る
// ・未請求に戻った勤務は、支払明細に入る（スタッフに確認を依頼して請求書にできる）。スタッフが発行した請求書は取り下げられない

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
function prevMonth() {
  const d = new Date(Date.now() + 9 * 3600e3);
  const p = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
  return `${p.getUTCFullYear()}-${String(p.getUTCMonth() + 1).padStart(2, "0")}`;
}

async function registerCompany(page, name, email) {
  await page.goto("http://localhost:3000/register");
  await fillPersonName(page, "請求本部");
  await page.fill("#email", email);
  await page.click("button[type=submit]");
  await page.waitForTimeout(400);
  await page.goto(extractMagicLinkFromLog());
  await page.waitForURL("http://localhost:3000/register/company");
  await page.fill("#name", name);
  await page.click("button[type=submit]");
  await page.waitForURL("http://localhost:3000/company");
  return psql(`select id from "Company" where name='${name}';`);
}

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const admin = await (await browser.newContext()).newPage();
const staff = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
const suffix = Date.now();
const companyName = `請求取り下げ株式会社${suffix}`;
const month = prevMonth();

try {
  const companyId = await registerCompany(admin, companyName, `swd-admin-${suffix}@example.com`);
  psql(`update "Company" set "teeBalance"=5 where id='${companyId}';`); // 無料プラン（無料枠0）＋5Tee

  // スタッフを招待して登録
  await admin.goto("http://localhost:3000/company/roster");
  await admin.getByText("＋スタッフを追加").first().click();
  await admin.click("text=本アカウントを招待");
  await admin.getByRole("button", { name: "招待URLを発行する" }).click();
  await admin.waitForSelector("input[readonly]");
  const inviteUrl = await admin.locator("input[readonly]").inputValue();
  await staff.goto(inviteUrl);
  await staff.click("text=アカウントを作成して参加する");
  await fillPersonName(staff, "委託太郎");
  await staff.fill("#email", `swd-staff-${suffix}@example.com`);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(400);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(new RegExp("/invite/"));
  await staff.click("text=参加する");
  await staff.waitForURL("http://localhost:3000/staff");
  const staffId = psql(`select id from "User" where email='swd-staff-${suffix}@example.com';`);

  // 業務委託ではない間は、メニューに請求書が出ない
  await staff.goto("http://localhost:3000/staff/contracts");
  // 業務委託の契約（同意済み・時給1,200円）と、先月の承認済みの勤務2件（8時間・4時間30分）
  const tpl = psql(
    `insert into "ContractTemplate" (id, "companyId", title, "employmentType", "workplaceType", "jobDescription", "scheduleType", "wageType", "wageAmount", "contractPeriodType", "contractStartDate", status, "updatedAt") values (gen_random_uuid()::text, '${companyId}', '業務委託契約', 'CONTRACTOR', 'INHOUSE', 'キャディ', 'SHIFT', 'HOURLY', 1200, 'INDEFINITE', '2026-01-01', 'LOCKED', now()) returning id;`,
  );
  const contractId = psql(
    `insert into "StaffContract" (id, "templateId", "staffUserId", "wageAmountSnapshot", "contractStartDate", status, "consentedAt", "partyName", "partyAddress", "updatedAt") values (gen_random_uuid()::text, '${tpl}', '${staffId}', 1200, '2026-01-01', 'ACTIVE', now(), '委託 太郎', '東京都千代田区1-1', now()) returning id;`,
  );
  psql(`insert into "StaffContractWageVersion" (id, "staffContractId", "wageAmount", "effectiveFrom") values (gen_random_uuid()::text, '${contractId}', 1200, '2026-01-01');`);
  psql(`update "CompanyMembership" set "bankName"='テスト銀行', "branchName"='本店', "accountType"='普通', "accountNumber"='1234567', "accountHolderName"='イタク タロウ' where "userId"='${staffId}';`);
  const addShift = (day, minutes, approved = true) => {
    const shiftId = psql(
      `insert into "Shift" (id, "companyId", "staffUserId", source, "taskName", date, "startTime", "endTime", "isAllDay", "isUndecided", status, "createdVia", "createdAt", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'INHOUSE', 'キャディ', '${month}-${day}', '08:00', '17:00', false, false, 'CONFIRMED', 'ASSIGN', now(), now()) returning id;`,
    );
    psql(
      `insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "approvalStatus", "computedMinutes", "submittedAt", "createdAt", "updatedAt") values (gen_random_uuid()::text, '${shiftId}', '${staffId}', 'WORKED', '${approved ? "APPROVED" : "PENDING"}', ${minutes}, now(), now(), now());`,
    );
    return shiftId;
  };
  const shift05 = addShift("05", 480);
  const shift12 = addShift("12", 270);
  addShift("20", 300, false); // 未承認は入らない



  admin.on("dialog", (d) => d.accept());
  staff.on("dialog", (d) => d.accept());
  // 前の仕組み（スタッフが作って提出した）の請求書。新しい仕組みではスタッフは作れないので、提出済みの請求書を直接用意する
  const workLines = JSON.stringify([
    { shiftId: shift05, description: `${month}-05 勤務（キャディ）`, hours: 8, rate: 1200, amount: 9600 },
    { shiftId: shift12, description: `${month}-12 勤務（キャディ）`, hours: 4.5, rate: 1200, amount: 5400 },
  ]);
  const submitNew = async () => {
    psql(
      `insert into "StaffInvoice" (id, "companyId", "staffUserId", "targetMonth", sequence, status, "workLines", expenses, "issuerName", "issuerAddress", "workSubtotal", "expensesTotal", total, "submittedAt", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', '${month}', 1, 'SUBMITTED', '${workLines}'::jsonb, '[]'::jsonb, '委託 太郎', '東京都千代田区1-1', 15000, 0, 15000, now(), now());`,
    );
    await staff.goto(`http://localhost:3000/staff/invoices?month=${month}&company=${companyId}`);
    await staff.getByTestId("staff-invoice-editor").waitFor();
  };
  const withdrawCurrent = async () => {
    await staff.getByRole("button", { name: "この請求書を取り下げる" }).click();
    await staff.getByRole("button", { name: "取り下げる", exact: true }).click();
    await staff.waitForURL(/\/staff\/invoices\?month=/);
    await staff.waitForTimeout(500);
  };

  // 1) 会社が開く前に取り下げ → 消える
  await submitNew();
  log("確認待ちの請求書に「この請求書を取り下げる」が出る", await staff.getByRole("button", { name: "この請求書を取り下げる" }).isVisible());
  await staff.evaluate(() => window.scrollTo(0, 0));
  await staff.waitForTimeout(300);
  await staff.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/withdraw-button.png" });
  await withdrawCurrent();
  log("会社が開く前なら請求書は消える", psql(`select count(*) from "StaffInvoice" where "staffUserId"='${staffId}';`) === "0");
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}`);
  await admin.locator("main").waitFor();
  log("会社の一覧にも出ない（届いた請求書の欄ごと出ない）", (await admin.getByTestId("received-staff-invoices").count()) === 0);

  // 2) 出し直して、会社が開いた後に取り下げ → 「取り下げ」で残る
  await submitNew();
  const firstId = psql(`select id from "StaffInvoice" where "staffUserId"='${staffId}' order by "createdAt" desc limit 1;`);
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}`);
  await admin.getByTestId("received-staff-invoices").getByRole("button", { name: /委託太郎/ }).click();
  await admin.getByTestId("received-staff-invoice").waitFor();
  await staff.goto(`http://localhost:3000/staff/invoices?month=${month}&company=${companyId}`);
  await staff.getByTestId("staff-invoice-editor").waitFor();
  await withdrawCurrent();
  log("会社が開いた後なら「取り下げ」で残る", psql(`select status from "StaffInvoice" where id='${firstId}';`) === "WITHDRAWN");
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}`);
  log("会社の一覧に「取り下げ」と出る", (await admin.getByTestId("received-staff-invoices").innerText()).includes("取り下げ"));
  log("スタッフの一覧からは消える", !(await staff.getByTestId("staff-invoice-submitted").innerText()).includes(companyName));

  // 3) 勤務は未請求に戻り、支払明細に入る（スタッフに確認を依頼して請求書に）。発行済みは取り下げられない
  await openSlip(admin, month, staffId);
  log(
    "取り下げた勤務は、支払明細に入る（2件）",
    psql(`select count(*) from "SalarySlipLine" l join "SalarySlip" s on s.id=l."salarySlipId" where s."staffUserId"='${staffId}' and l.kind='SHIFT';`) === "2",
  );
  await requestSlipToStaff(admin);
  await issueAsStaff(staff, { companyId, month, sequence: 2 });
  log("スタッフが発行した請求書には「取り下げる」が出ない", (await staff.getByRole("button", { name: "この請求書を取り下げる" }).count()) === 0);

  console.log(process.exitCode ? "STAFF INVOICE WITHDRAW SMOKE TEST FAILED" : "STAFF INVOICE WITHDRAW SMOKE TEST PASSED");
} catch (e) {
  console.error("STAFF INVOICE WITHDRAW SMOKE TEST FAILED", e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
