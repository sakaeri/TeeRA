import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { openSlip, requestSlipToStaff, issueAsStaff } from "./_lib/companyStaffInvoice.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 業務委託の人の支払明細の「控除」（家賃控除など）→ スタッフに確認を依頼して請求書にする：
// ・控除は請求書でマイナスの行として入り、合計から引かれる
// ・請求金額がマイナスになるとスタッフに確認を依頼できない（Teeも減らない）
// ・スタッフの画面でも引く項目が分かり、そのまま発行できる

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
const other = await (await browser.newContext()).newPage();
const suffix = Date.now();
const companyName = `請求書受取株式会社${suffix}`;
const month = prevMonth();

try {
  const companyId = await registerCompany(admin, companyName, `sinv-admin-${suffix}@example.com`);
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
  await staff.fill("#email", `sinv-staff-${suffix}@example.com`);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(400);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(new RegExp("/invite/"));
  await staff.click("text=参加する");
  await staff.waitForURL("http://localhost:3000/staff");
  const staffId = psql(`select id from "User" where email='sinv-staff-${suffix}@example.com';`);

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
  };
  addShift("05", 480);
  addShift("12", 270);
  addShift("20", 300, false); // 未承認は入らない

  // --- 会社：支払明細に控除を入れる ---
  await openSlip(admin, month, staffId);
  const main = admin.locator("main");
  const slipId = psql(`select id from "SalarySlip" where "staffUserId"='${staffId}';`);
  log("勤務の分は15,000円", psql(`select sum(amount) from "SalarySlipLine" where "salarySlipId"='${slipId}';`) === "15000");
  const section = (name) => main.locator("section").filter({ has: admin.getByRole("heading", { name, exact: true }) });
  // 引きすぎると確認を依頼できない
  await section("控除").getByRole("button", { name: "＋追加", exact: true }).click();
  await admin.getByLabel("項目名").fill("家賃控除（12月分）");
  await admin.getByLabel("単価").fill("20000");
  await admin.getByRole("button", { name: "追加する" }).click();
  await waitDb(`select deductions::text like '%家賃控除%' from "SalarySlip" where id='${slipId}';`, "t");
  await admin.reload();
  await admin.getByTestId("slip-request").click();
  await admin.getByRole("button", { name: "確認を依頼する" }).click();
  await admin.getByText("請求金額がマイナスになっています").waitFor();
  log(
    "請求金額がマイナスだと確認を依頼できない（Teeも減らない）",
    psql(`select count(*) from "StaffInvoice" where "staffUserId"='${staffId}' and status='REQUESTED';`) === "0" &&
      psql(`select "teeBalance" from "Company" where id='${companyId}';`) === "5",
  );
  await section("勤務内訳").getByRole("button", { name: "＋追加", exact: true }).click();
  await admin.getByLabel("内容").fill("SNS投稿");
  await admin.getByLabel("数量").fill("1");
  await admin.getByLabel("単価").fill("25000");
  await admin.getByRole("button", { name: "追加する" }).click();
  await waitDb(`select count(*) from "SalarySlipLine" where "salarySlipId"='${slipId}' and description='SNS投稿';`, "1");
  await admin.reload();
  await admin.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/slip-contractor-editor.png", fullPage: true });
  await requestSlipToStaff(admin);
  const inv = psql(`select id||'|'||total||'|'||"expensesTotal" from "StaffInvoice" where "staffUserId"='${staffId}';`).split("|");
  log("依頼すると合計20,000円（15,000＋25,000−20,000）・控除は−20,000円で入る", inv[1] === "20000" && inv[2] === "-20000");

  // --- スタッフ：引く項目が分かる形で確認して発行 ---
  await staff.goto(`http://localhost:3000/staff/invoices?month=${month}&company=${companyId}&seq=1`);
  const sEditor = staff.getByTestId("staff-invoice-editor");
  await sEditor.waitFor();
  const sText = await sEditor.innerText();
  log("スタッフの画面に「家賃控除 -20,000円」と合計20,000円が出る", sText.includes("家賃控除（12月分）") && sText.includes("-20,000円") && (await staff.getByTestId("staff-invoice-total").innerText()) === "20,000円");
  await issueAsStaff(staff, { companyId, month });
  log("発行しても金額はそのまま", psql(`select status||'|'||total from "StaffInvoice" where id='${inv[0]}';`) === "APPROVED|20000");
  const pdf = await admin.request.get(`http://localhost:3000/api/staff-invoices/${inv[0]}/pdf`);
  log("PDFも作れる", pdf.status() === 200);
  console.log(process.exitCode ? "STAFF INVOICE DEDUCTION SMOKE TEST FAILED" : "STAFF INVOICE DEDUCTION SMOKE TEST PASSED");
} catch (e) {
  console.error("STAFF INVOICE DEDUCTION SMOKE TEST FAILED", e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
