import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";

// スタッフの請求書の「その他の項目」で「請求から引く」（家賃控除など）：
// ・引く項目はマイナスで入り、合計から引かれる（消費税・源泉はかけない）
// ・請求金額がマイナスになると提出できない
// ・会社の画面でも「請求から引く」と分かる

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
  await staff.fill("#name", "委託太郎");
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

  // --- スタッフ：請求書を作って提出 ---
  // 一覧（会社画面の給料明細と同じ並び）から「＋新しく作成」で会社を選んで開く
  await staff.goto(`http://localhost:3000/staff/invoices?month=${month}`);
  await staff.getByTestId("staff-invoice-drafts").waitFor();
  await staff.getByRole("button", { name: "＋新しく作成" }).click();
  await staff.getByRole("button", { name: companyName }).click();
  await staff.getByRole("button", { name: "作成へ進む" }).click();
  const editor = staff.getByTestId("staff-invoice-editor");
  await editor.waitFor();
  log("勤務の分は15,000円", (await staff.getByTestId("staff-invoice-total").innerText()) === "15,000円");
  const addItem = async (minus, label, price, qty) => {
    await staff.getByRole("button", { name: "＋その他の項目を足す" }).click();
    const form = staff.getByTestId("staff-invoice-item-form");
    if (minus) await form.getByRole("radio", { name: "請求から引く" }).click();
    await form.getByLabel("項目名").fill(label);
    if (qty) await form.getByLabel("数量").fill(qty);
    await form.getByLabel(minus ? "引く金額（円）" : "単価（円）").fill(price);
    return form;
  };
  // 引きすぎると提出できない
  let form = await addItem(true, "家賃控除（12月分）", "20000");
  log("引く項目は数量の欄が出ず、金額がマイナスで出る", !(await form.getByLabel("数量").isVisible()) && (await form.innerText()).includes("-20,000円"));
  await staff.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/sinv-minus-form.png" });
  await form.getByRole("button", { name: "追加する" }).click();
  log("引くと合計が減る（15,000−20,000）", (await staff.getByTestId("staff-invoice-total").innerText()) === "-5,000円");
  staff.on("dialog", (d) => d.accept());
  await staff.getByRole("button", { name: "提出する", exact: true }).click();
  await staff.getByText("請求金額がマイナスになっています").waitFor();
  log("請求金額がマイナスだと提出できない", psql(`select count(*) from "StaffInvoice" where "staffUserId"='${staffId}' and status='SUBMITTED';`) === "0");
  form = await addItem(false, "SNS投稿", "25000", "1");
  await form.getByRole("button", { name: "追加する" }).click();
  log("足す項目と引く項目が両方入る（15,000＋25,000−20,000）", (await staff.getByTestId("staff-invoice-total").innerText()) === "20,000円");
  await staff.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/sinv-minus-editor.png", fullPage: true });
  await staff.getByRole("button", { name: "提出する", exact: true }).click();
  await staff.getByText("請求書を提出しました").waitFor();
  const inv = psql(`select id||'|'||total||'|'||"expensesTotal" from "StaffInvoice" where "staffUserId"='${staffId}';`).split("|");
  log("提出すると合計20,000円・その他の項目5,000円で保存される", inv[1] === "20000" && inv[2] === "5000");
  // 会社の画面
  admin.on("dialog", (d) => d.accept());
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}`);
  await admin.getByTestId("received-staff-invoices").getByRole("button", { name: /委託太郎/ }).click();
  const detail = admin.getByTestId("received-staff-invoice");
  await detail.waitFor();
  const detailText = await detail.innerText();
  log("会社の画面に「家賃控除（請求から引く）-20,000円」と出る", detailText.includes("家賃控除（12月分）") && detailText.includes("（請求から引く）") && detailText.includes("-20,000円"));
  const pdf = await admin.request.get(`http://localhost:3000/api/staff-invoices/${inv[0]}/pdf`);
  log("PDFも作れる", pdf.status() === 200);
  console.log(process.exitCode ? "STAFF INVOICE DEDUCTION SMOKE TEST FAILED" : "STAFF INVOICE DEDUCTION SMOKE TEST PASSED");
} catch (e) {
  console.error("STAFF INVOICE DEDUCTION SMOKE TEST FAILED", e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
