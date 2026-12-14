import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { openCompanyInvoice } from "./_lib/companyStaffInvoice.mjs";

// 業務委託の請求書の対象月：
// ・会社が今月を開いても、勤務が先月の分だけなら「◯月分にする」を出す（押すとその月の下書きへ。そのまま依頼すると確認に出る）
// ・前の仕組みで届いた請求書は、会社が対象月を変えられる（金額はそのまま・本人に知らせる・後の月の勤務が入っていれば変えられない）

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
  await page.fill("#name", "請求本部");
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
const companyName = `対象月確認株式会社${suffix}`;
const month = prevMonth();

try {
  const companyId = await registerCompany(admin, companyName, `sinvm-admin-${suffix}@example.com`);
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
  await staff.fill("#name", "委託太郎");
  await staff.fill("#email", `sinvm-staff-${suffix}@example.com`);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(400);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(new RegExp("/invite/"));
  await staff.click("text=参加する");
  await staff.waitForURL("http://localhost:3000/staff");
  const staffId = psql(`select id from "User" where email='sinvm-staff-${suffix}@example.com';`);


  // 業務委託の契約（同意済み・時給1,200円）と、先月の承認済みの勤務2件（8時間・4時間30分）
  const tpl = psql(
    `insert into "ContractTemplate" (id, "companyId", title, "employmentType", "workplaceType", "jobDescription", "scheduleType", "wageType", "wageAmount", "contractPeriodType", "contractStartDate", status, "updatedAt") values (gen_random_uuid()::text, '${companyId}', '業務委託契約', 'CONTRACTOR', 'INHOUSE', 'キャディ', 'SHIFT', 'HOURLY', 1200, 'INDEFINITE', '2026-01-01', 'LOCKED', now()) returning id;`,
  );
  const contractId = psql(
    `insert into "StaffContract" (id, "templateId", "staffUserId", "wageAmountSnapshot", "contractStartDate", status, "consentedAt", "partyName", "partyAddress", "updatedAt") values (gen_random_uuid()::text, '${tpl}', '${staffId}', 1200, '2026-01-01', 'ACTIVE', now(), '委託 太郎', '東京都千代田区1-1', now()) returning id;`,
  );
  psql(`insert into "StaffContractWageVersion" (id, "staffContractId", "wageAmount", "effectiveFrom") values (gen_random_uuid()::text, '${contractId}', 1200, '2026-01-01');`);
  psql(`update "CompanyMembership" set "bankName"='テスト銀行', "branchName"='本店', "accountType"='普通', "accountNumber"='1234567', "accountHolderName"='イタク タロウ' where "userId"='${staffId}';`);
  const addShift = (date, minutes) => {
    const shiftId = psql(
      `insert into "Shift" (id, "companyId", "staffUserId", source, "taskName", date, "startTime", "endTime", "isAllDay", "isUndecided", status, "createdVia", "createdAt", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'INHOUSE', 'キャディ', '${date}', '08:00', '17:00', false, false, 'CONFIRMED', 'ASSIGN', now(), now()) returning id;`,
    );
    psql(
      `insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "approvalStatus", "computedMinutes", "submittedAt", "createdAt", "updatedAt") values (gen_random_uuid()::text, '${shiftId}', '${staffId}', 'WORKED', 'APPROVED', ${minutes}, now(), now(), now());`,
    );
    return shiftId;
  };
  // 勤務は先月だけ（2件）
  const shift05 = addShift(`${month}-05`, 60);
  const shift12 = addShift(`${month}-12`, 60);
  const d = new Date(Date.now() + 9 * 3600e3);
  const thisMonth = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  const [my, mm] = month.split("-").map(Number);

  // --- 会社が作る請求書：今月を開いても先月の分だけなら「◯月分にする」が出る ---
  const editor = await openCompanyInvoice(admin, thisMonth, staffId);
  const suggest = editor.getByTestId("staff-invoice-suggest-month");
  log("今月の勤務が無く先月の分だけなら「先月分にする」が出る", (await suggest.count()) === 1 && (await suggest.innerText()).includes(`${mm}月分にする`));
  await admin.getByTestId("company-invoice-request").click();
  const confirmText = await admin.locator(".fixed").filter({ hasText: "確認を依頼しますか" }).first().innerText();
  log("そのまま依頼しようとすると「前の月以前の勤務だけ」と確認に出る", confirmText.includes("前の月以前の勤務だけ"));
  await admin.getByRole("button", { name: "キャンセル" }).click();
  await admin.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/month-suggest-company.png", fullPage: true });
  await suggest.getByRole("link", { name: `${mm}月分にする` }).click();
  await admin.waitForURL(new RegExp(`month=${month}&contractorInvoice=${staffId}`));
  await editor.waitFor();
  log("押すと先月分の下書きになり、案内は消える（2件入る）", (await editor.getByTestId("staff-invoice-suggest-month").count()) === 0 && (await editor.getByTestId("staff-invoice-line-check").count()) === 2);
  log("ここまでは請求書は作られない", psql(`select count(*) from "StaffInvoice" where "staffUserId"='${staffId}';`) === "0");

  // --- 前の仕組み（スタッフが作って提出した）で、今月分として届いた請求書 ---
  const workLines = JSON.stringify([
    { shiftId: shift05, description: `${month}-05 勤務（キャディ）`, hours: 1, rate: 1200, amount: 1200 },
    { shiftId: shift12, description: `${month}-12 勤務（キャディ）`, hours: 1, rate: 1200, amount: 1200 },
  ]);
  const invoiceId = psql(
    `insert into "StaffInvoice" (id, "companyId", "staffUserId", "targetMonth", sequence, status, "workLines", expenses, "issuerName", "issuerAddress", "workSubtotal", "expensesTotal", total, "periodRangeLabel", "submittedAt", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', '${thisMonth}', 1, 'SUBMITTED', '${workLines}'::jsonb, '[]'::jsonb, '委託 太郎', '東京都千代田区1-1', 2400, 0, 2400, '${mm}/5〜（前月以前の分を含む）', now(), now()) returning id;`,
  );

  // 会社：対象月を変える
  admin.on("dialog", (dl) => dl.accept());
  await admin.goto(`http://localhost:3000/company/payroll?month=${thisMonth}`);
  await admin.getByTestId("received-staff-invoices").getByRole("button", { name: /委託太郎/ }).click();
  await admin.waitForURL(/staffInvoice=/);
  const view = admin.getByTestId("received-staff-invoice");
  await view.getByRole("button", { name: "対象月を変える" }).click();
  // 勤務より前の月にはできない
  const twoBefore = new Date(Date.UTC(my, mm - 2, 1));
  await view.getByLabel("請求書の対象月").fill(`${twoBefore.getUTCFullYear()}-${String(twoBefore.getUTCMonth() + 1).padStart(2, "0")}`);
  await view.getByRole("button", { name: "変える", exact: true }).click();
  await admin.getByText("より後の勤務が入っているので").waitFor();
  log("勤務より前の月には変えられない", psql(`select "targetMonth" from "StaffInvoice" where id='${invoiceId}';`) === thisMonth);
  await view.getByLabel("請求書の対象月").fill(month);
  await view.getByRole("button", { name: "変える", exact: true }).click();
  await admin.waitForURL(new RegExp(`month=${month}&staffInvoice=${invoiceId}`));
  await admin.getByText(`${my}年${mm}月分）`).waitFor();
  const moved = psql(`select "targetMonth"||'|'||status||'|'||coalesce("periodRangeLabel",'')||'|'||total from "StaffInvoice" where id='${invoiceId}';`).split("|");
  log("先月分に変わり、状態・金額はそのまま、対象期間の「前月以前」は消える", moved[0] === month && moved[1] === "SUBMITTED" && !moved[2].includes("前月以前") && moved[3] === "2400");
  log(
    "スタッフに「対象月が変わりました」と知らせる",
    psql(`select count(*) from "StaffNotice" where "staffUserId"='${staffId}' and message like '%対象月が変わりました%';`) === "1",
  );
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
console.log(process.exitCode ? "STAFF INVOICE MONTH SMOKE TEST FAILED" : "STAFF INVOICE MONTH SMOKE TEST PASSED");
