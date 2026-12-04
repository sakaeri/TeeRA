import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";

// スタッフの請求書の対象月：
// ・選んだ月の勤務が無く、前の月の分だけなら「◯月分にする」を出す（押すとその月の請求書へ）
// ・そのまま出そうとすると確認が出る
// ・会社は届いた請求書の対象月を変えられる（金額はそのまま・本人に知らせる・後の月の勤務が入っていれば変えられない）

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
  // 勤務は先月だけ（2件）。今月の請求書として作ってしまう
  addShift(`${month}-05`, 60);
  addShift(`${month}-12`, 60);
  const d = new Date(Date.now() + 9 * 3600e3);
  const thisMonth = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  const [my, mm] = month.split("-").map(Number);
  const editor = staff.getByTestId("staff-invoice-editor");
  await staff.goto(`http://localhost:3000/staff/invoices?month=${thisMonth}&newFor=${companyId}`);
  await editor.waitFor();
  const suggest = editor.getByTestId("staff-invoice-suggest-month");
  log("今月の勤務が無く先月の分だけなら「先月分にする」が出る", (await suggest.count()) === 1 && (await suggest.innerText()).includes(`${mm}月分にする`));
  await suggest.getByRole("link", { name: `${mm}月分にする` }).click();
  await staff.waitForURL(new RegExp(`month=${month}`));
  await editor.waitFor();
  log("押すと先月分の請求書になり、案内は消える", (await editor.getByTestId("staff-invoice-suggest-month").count()) === 0 && (await editor.locator("li").count()) >= 2);

  // 今月分のまま出そうとすると確認が出る（1回目はやめる、2回目はそのまま出す＝間違えた場合）
  await staff.goto(`http://localhost:3000/staff/invoices?month=${thisMonth}&newFor=${companyId}`);
  await editor.waitFor();
  const dialogs = [];
  staff.once("dialog", (dl) => {
    dialogs.push(dl.message());
    dl.dismiss();
  });
  await editor.getByRole("button", { name: /提出/ }).last().click();
  await staff.waitForTimeout(300);
  log("今月分のまま出そうとすると「今月の勤務はありません」と確認が出る", dialogs[0]?.includes("の勤務はありません") && dialogs[0]?.includes(`${mm}月分`));
  log("確認でやめると提出されない", psql(`select count(*) from "StaffInvoice" where "staffUserId"='${staffId}' and status='SUBMITTED';`) === "0");
  staff.on("dialog", (dl) => dl.accept());
  await editor.getByRole("button", { name: /提出/ }).last().click();
  await staff.getByText("請求書を提出しました").waitFor();
  const invoiceId = psql(`select id from "StaffInvoice" where "staffUserId"='${staffId}' and "targetMonth"='${thisMonth}';`);
  log("そのまま出すと今月分（前月以前の分を含む）で届く", psql(`select "periodRangeLabel" from "StaffInvoice" where id='${invoiceId}';`).includes("前月以前の分を含む"));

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
