import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { openSlip, requestSlipToStaff } from "./_lib/companyStaffInvoice.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 業務委託のスタッフの請求書（会社が支払明細を作る → スタッフに確認を依頼 → スタッフが発行する）：
// ・給与/請求には「下書き中」「発行履歴」だけ（「業務委託の請求書」の欄は無い）
// ・業務委託の人の支払明細：数量を直せる・設定の「業務委託の請求書で選ぶ」項目を＋追加で選べる・見本のPDF（請求書の形）が見られる
// ・「PDFで明細を発行する」は無く「スタッフに確認を依頼」（その時に1Tee）。依頼中は支払明細を直せない
// ・依頼を取り消して直し、もう一度依頼（追加のTeeはかからない）
// ・スタッフの「直してほしい」→会社に理由が出る→直してもう一度依頼
// ・スタッフが名前・住所・登録番号を確かめて「この内容で発行する」→会社の発行履歴に入る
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
// 画面の保存が終わるまで待つ（DBの値が期待どおりになるまで）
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
const suffix = Date.now();
const companyName = `請求書作成株式会社${suffix}`;
const month = prevMonth();

try {
  const companyId = await registerCompany(admin, companyName, `csinv-admin-${suffix}@example.com`);
  psql(`update "Company" set "teeBalance"=5 where id='${companyId}';`); // 無料プラン（無料枠0）＋5Tee

  // スタッフを招待して登録
  await admin.goto("http://localhost:3000/company/roster");
  await admin.getByText("＋スタッフを追加").first().click();
  await admin.click("text=招待URLを送る");
  await admin.getByRole("button", { name: "招待URLを発行する" }).click();
  await admin.waitForSelector("input[readonly]");
  const inviteUrl = await admin.locator("input[readonly]").inputValue();
  await staff.goto(inviteUrl);
  await staff.click("text=アカウントを作成して参加する");
  await fillPersonName(staff, "委託太郎");
  await staff.fill("#email", `csinv-staff-${suffix}@example.com`);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(400);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(new RegExp("/invite/"));
  await staff.click("text=参加する");
  await staff.waitForURL("http://localhost:3000/staff");
  const staffId = psql(`select id from "User" where email='csinv-staff-${suffix}@example.com';`);

  // 業務委託ではない間は、メニューに請求書が出ない
  await staff.goto("http://localhost:3000/staff/contracts");
  log("業務委託の契約が無い人には「請求書」が出ない", (await staff.locator('a[href="/staff/invoices"]').count()) === 0);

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
  addShift("05", 480);
  addShift("12", 270);
  addShift("20", 300, false); // 未承認は入らない
  // キャンセルになった勤務：会社がキャンセル補償3,000円に決めた
  const cancelShift = psql(
    `insert into "Shift" (id, "companyId", "staffUserId", source, "taskName", date, "startTime", "endTime", "isAllDay", "isUndecided", status, "createdVia", "createdAt", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'INHOUSE', 'キャディ', '${month}-15', '08:00', '17:00', false, false, 'CANCELLED', 'ASSIGN', now(), now()) returning id;`,
  );
  psql(`insert into "ShiftCancellation" (id, "shiftId", "cancelledByCompanyId", source, "feeAmount", "staffPayAmount") values (gen_random_uuid()::text, '${cancelShift}', '${companyId}', 'CLIENT_APP', 0, 3000);`);

  // 会社が決めた項目（設定＞手当の「業務委託の請求書で選ぶ」）：SNS投稿 1つ5,000円
  psql(
    `insert into "Allowance" (id, "companyId", name, usage, "amountType", "staffAmount", "isDeduction", "billToClient", "staffCanReport") values (gen_random_uuid()::text, '${companyId}', 'SNS投稿', 'INVOICE', 'FIXED', 5000, false, false, false);`,
  );

  // --- スタッフ：自分では作れない ---
  await staff.goto(`http://localhost:3000/staff/invoices?month=${month}`);
  await staff.getByTestId("staff-invoice-drafts").waitFor();
  log("スタッフの請求書の画面に「＋新しく作成」が無い", (await staff.getByRole("button", { name: "＋新しく作成" }).count()) === 0);
  log("確認が必要な請求書が無い時はそう出る", (await staff.getByTestId("staff-invoice-drafts").innerText()).includes("確認が必要な請求書はありません"));

  // --- 会社：支払明細を開く ---
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}`);
  await admin.locator("main").waitFor();
  log("「業務委託の請求書」の欄は無い", (await admin.getByTestId("company-staff-invoices").count()) === 0 && !(await admin.locator("main").innerText()).includes("業務委託の請求書"));
  await openSlip(admin, month, staffId);
  const main = admin.locator("main");
  log("「PDFで明細を発行する」は無く「スタッフに確認を依頼」が出る", (await admin.getByRole("button", { name: "PDFで明細を発行する", exact: true }).count()) === 0 && (await admin.getByTestId("slip-request").isVisible()));
  log("見本のPDF（請求書の形）が見られる", await main.getByText("見本のPDFを見る（請求書の形）").isVisible());
  const slipId = psql(`select id from "SalarySlip" where "staffUserId"='${staffId}';`);
  log(
    "承認済みの勤務2件とキャンセル補償が自動で入る",
    psql(`select string_agg(kind||':'||amount, ',' order by amount) from "SalarySlipLine" where "salarySlipId"='${slipId}';`) === "CANCEL_PAY:3000,SHIFT:5400,SHIFT:9600",
  );
  // 1件ずつにして、4.5時間の勤務を4時間に直す
  await main.getByRole("radio", { name: "1件ずつ" }).click();
  await waitDb(`select "groupShiftLines" from "SalarySlip" where id='${slipId}';`, "f");
  await admin.reload();
  const hoursInput = main.locator('tr:has(input[value="4.5"]) input[type=number]').first();
  await hoursInput.fill("4");
  await hoursInput.blur();
  log("勤務の数量を直せる（4.5→4時間 4,800円）", await waitDb(`select string_agg(amount::text, ',' order by amount) from "SalarySlipLine" where "salarySlipId"='${slipId}' and kind='SHIFT';`, "4800,9600"));
  // ＋追加で、設定の項目（SNS投稿）を選ぶ
  await admin.reload();
  await main.locator("section").filter({ has: admin.getByRole("heading", { name: "勤務内訳", exact: true }) }).getByRole("button", { name: "＋追加", exact: true }).click();
  await admin.getByTestId("item-presets").getByRole("button", { name: /SNS投稿/ }).click();
  await admin.getByRole("button", { name: "追加する" }).click();
  log("設定の項目を選んで足せる（SNS投稿 1×5,000円）", await waitDb(`select count(*) from "SalarySlipLine" where "salarySlipId"='${slipId}' and description='SNS投稿' and amount=5000;`, "1"));
  // 控除に源泉所得税 1,000円
  await admin.reload();
  await main.locator("section").filter({ has: admin.getByRole("heading", { name: "控除", exact: true }) }).getByRole("button", { name: "＋追加", exact: true }).click();
  await admin.getByLabel("項目名").fill("源泉所得税");
  await admin.getByLabel("単価").fill("1000");
  await admin.getByRole("button", { name: "追加する" }).click();
  await waitDb(`select deductions::text like '%源泉所得税%' from "SalarySlip" where id='${slipId}';`, "t");
  const sample = await admin.request.get(`http://localhost:3000/api/salary-slips/${slipId}/pdf`);
  log("見本のPDFが開ける", sample.status() === 200 && (sample.headers()["content-type"] ?? "").includes("pdf"));

  // 確認を依頼（1Tee）
  await admin.reload();
  await admin.getByTestId("slip-request").click();
  const dialogText = await admin.locator(".fixed").filter({ hasText: "確認を依頼しますか" }).first().innerText();
  log("依頼する前に「1Teeを使います」と出る", dialogText.includes("1Teeを使います"));
  await admin.getByRole("button", { name: "確認を依頼する" }).click();
  await admin.getByTestId("slip-request-pending").waitFor();
  const invoiceId = psql(`select id from "StaffInvoice" where "staffUserId"='${staffId}';`);
  // 9,600＋4,800＋3,000＋5,000＝22,400円から源泉所得税1,000円を引いて21,400円
  log("依頼すると支払明細の内容で請求書（確認待ち）ができる（21,400円）", psql(`select status||'|'||total||'|'||"sourceSalarySlipId" from "StaffInvoice" where id='${invoiceId}';`) === `REQUESTED|21400|${slipId}`);
  log("支払明細は「スタッフの確認待ち」になる", psql(`select status from "SalarySlip" where id='${slipId}';`) === "REQUESTED");
  log("依頼すると1Tee減る", psql(`select "teeBalance" from "Company" where id='${companyId}';`) === "4");
  log("スタッフにお知らせが届く", psql(`select count(*) from "StaffNotice" where "staffUserId"='${staffId}' and message like '%請求書の確認をお願いします%';`) === "1");
  log("依頼中は数量を直せない", (await main.locator('tr input[type=number]').count()) === 0);
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}`);
  log("下書き中に「スタッフの確認待ち」と出る", /委託太郎[\s\S]*スタッフの確認待ち/.test(await admin.locator("main").innerText()));

  // 依頼を取り消して直し、もう一度依頼（Teeはかからない）
  await openSlip(admin, month, staffId);
  await admin.getByTestId("slip-request-cancel").click();
  await admin.getByTestId("slip-request").waitFor();
  log("依頼を取り消すと下書きに戻る", psql(`select s.status||'|'||i.status from "SalarySlip" s join "StaffInvoice" i on i."sourceSalarySlipId"=s.id where s.id='${slipId}';`) === "DRAFT|DRAFT");
  await admin.getByTestId("slip-request").click();
  const dialog2 = await admin.locator(".fixed").filter({ hasText: "確認を依頼しますか" }).first().innerText();
  log("2回目の依頼はTeeを使うと出ない", !dialog2.includes("Tee"));
  await admin.getByRole("button", { name: "確認を依頼する" }).click();
  await admin.getByTestId("slip-request-pending").waitFor();
  log("2回目の依頼ではTeeは減らない", psql(`select "teeBalance" from "Company" where id='${companyId}';`) === "4");

  // --- スタッフ：直してほしい ---
  await staff.goto(`http://localhost:3000/staff/invoices?month=${month}`);
  log("スタッフの一覧の「確認してください」に出る", /請求書作成株式会社[\s\S]*確認してください/.test(await staff.getByTestId("staff-invoice-drafts").innerText()));
  await staff.getByTestId("staff-invoice-drafts").getByRole("link").first().click();
  const sEditor = staff.getByTestId("staff-invoice-editor");
  await sEditor.waitFor();
  await staff.getByTestId("staff-invoice-review-help").waitFor();
  log("スタッフの画面に会社が作った金額が出る（21,400円）", (await staff.getByTestId("staff-invoice-total").innerText()) === "21,400円");
  const sText = await sEditor.innerText();
  log("スタッフの画面に設定の項目・源泉所得税が出る", sText.includes("SNS投稿") && sText.includes("源泉所得税"));
  log("名前・住所は前の値（契約書）が入っていて直せる", (await sEditor.getByLabel("名前").inputValue()) === "委託 太郎" && !(await sEditor.getByLabel("住所").isDisabled()));
  await staff.getByRole("button", { name: "直してほしい" }).click();
  await staff.getByTestId("staff-invoice-fix-form").locator("textarea").fill("SNS投稿は2つです");
  await staff.getByRole("button", { name: "会社に送る" }).click();
  await staff.getByText("会社に「直してほしい」と送りました").waitFor();
  log("「直してほしい」で支払明細が下書きに戻る", psql(`select s.status||'|'||i."returnReason" from "SalarySlip" s join "StaffInvoice" i on i."sourceSalarySlipId"=s.id where s.id='${slipId}';`) === "DRAFT|SNS投稿は2つです");

  // --- 会社：理由を見て直し、もう一度依頼 ---
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}`);
  log("下書き中に「直してほしい」と出る", /委託太郎[\s\S]*直してほしい/.test(await admin.locator("main").innerText()));
  await openSlip(admin, month, staffId);
  log("支払明細の画面にスタッフの理由が出る", (await admin.getByTestId("slip-request-fix").innerText()).includes("SNS投稿は2つです"));
  const snsQty = main.locator('tr:has-text("SNS投稿") input[type=number]').first();
  await snsQty.fill("2");
  await snsQty.blur();
  await waitDb(`select amount from "SalarySlipLine" where "salarySlipId"='${slipId}' and description='SNS投稿';`, "10000");
  await admin.reload();
  await requestSlipToStaff(admin);
  log("直してもう一度依頼できる（26,400円）", psql(`select status||'|'||total from "StaffInvoice" where id='${invoiceId}';`) === "REQUESTED|26400");
  log("同じ請求書のまま（2枚目を作らない）", psql(`select count(*) from "StaffInvoice" where "staffUserId"='${staffId}';`) === "1");

  // --- スタッフ：確かめて発行 ---
  await staff.goto(`http://localhost:3000/staff/invoices?month=${month}&company=${companyId}`);
  await sEditor.waitFor();
  await sEditor.getByLabel("住所").fill("");
  await staff.getByTestId("staff-invoice-issue").click();
  await staff.getByRole("button", { name: "発行する", exact: true }).click();
  await staff.getByText("住所を入力してください").waitFor();
  log("住所が空だと発行できない", psql(`select status from "StaffInvoice" where id='${invoiceId}';`) === "REQUESTED");
  await sEditor.getByLabel("住所").fill("東京都千代田区2-2");
  await sEditor.locator('input[placeholder="無ければ空欄のまま"]').fill("T1234567890123");
  await staff.getByTestId("staff-invoice-issue").click();
  await staff.getByRole("button", { name: "発行する", exact: true }).click();
  await staff.getByText("請求書を発行しました").waitFor();
  log(
    "発行すると請求書になる（名前・住所・登録番号・振込先が入る）",
    psql(`select status||'|'||"issuerAddress"||'|'||"registrationNumber"||'|'||"bankName"||'|'||total from "StaffInvoice" where id='${invoiceId}';`) ===
      "APPROVED|東京都千代田区2-2|T1234567890123|テスト銀行|26400",
  );
  log("支払明細は「請求書を発行済み」になる", psql(`select status from "SalarySlip" where id='${slipId}';`) === "INVOICED");
  log("登録番号を覚えておく", psql(`select "invoiceRegistrationNumber" from "User" where id='${staffId}';`) === "T1234567890123");
  await staff.goto(`http://localhost:3000/staff/invoices?month=${month}`);
  log("スタッフの一覧の「発行済み」に出る", /請求書作成株式会社[\s\S]*発行済み[\s\S]*26,400円/.test(await staff.getByTestId("staff-invoice-submitted").innerText()));
  const sPdf = await staff.request.get(`http://localhost:3000/api/staff-invoices/${invoiceId}/pdf`);
  log("スタッフはPDFを見られる", sPdf.status() === 200);

  // --- 会社：発行履歴に入る ---
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}`);
  const history = await admin.locator("section", { hasText: "発行履歴" }).last().innerText();
  log("発行した請求書は会社の「発行履歴」に入る", history.includes("委託太郎") && history.includes("26,400円"));
  log("下書き中には残らない", (await admin.getByTestId("draft-slip-row").count()) === 0);
  const cPdf = await admin.request.get(`http://localhost:3000/api/staff-invoices/${invoiceId}/pdf`);
  log("会社もPDFを見られる", cPdf.status() === 200);
  await openSlip(admin, month, staffId);
  // 給料明細と同じ位置・同じボタン：「内容を修正する」は金額の枠の中、PDFはその下の「発行履歴」
  const revise = admin.locator("section", { hasText: "差引支給額" }).getByRole("button", { name: "内容を修正する" });
  const cancelRevise = admin.getByTestId("slip-cancel-revision");
  const issuedPdf = admin.getByTestId("slip-issue-history").getByRole("link", { name: /PDF（\d+\/\d+発行）/ });
  log("支払明細の画面の「発行履歴」に、請求書のPDFが出る", await revise.isVisible() && (await issuedPdf.getAttribute("href")) === `/api/staff-invoices/${invoiceId}/pdf?issueId=${invoiceId}`);
  if (process.env.SHOT) { await admin.setViewportSize({ width: 390, height: 844 }); await revise.scrollIntoViewIfNeeded(); await admin.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await admin.screenshot({ path: `${process.env.SHOT}/issued.png` }); await admin.setViewportSize({ width: 1280, height: 720 }); }

  // --- 発行した後に直す ---
  const state = () => psql(`select s.status||'|'||i.status||'|'||i.total||'|'||(i."lastIssued" is not null) from "SalarySlip" s join "StaffInvoice" i on i."sourceSalarySlipId"=s.id where s.id='${slipId}';`);
  const lineSum = () => psql(`select string_agg(kind||':'||amount, ',' order by kind, amount) from "SalarySlipLine" where "salarySlipId"='${slipId}';`);
  const issuedLines = lineSum();
  psql(`update "StaffInvoice" set "paidAt"=now(), "paidAmount"=26400 where id='${invoiceId}';`);
  // 発行した後に時給が上がっても、発行した行の金額は勝手に変わらない
  psql(`update "StaffContractWageVersion" set "wageAmount"=1500 where "staffContractId"='${contractId}';`);
  await revise.click();
  await cancelRevise.waitFor();
  log("「内容を修正する」で支払明細の下書きに戻る", state() === "DRAFT|DRAFT|26400|true");
  log("発行した行の金額はそのまま", lineSum() === issuedLines);
  log("直している間も、発行履歴から前のPDFを開ける", await issuedPdf.isVisible());
  if (process.env.SHOT) { await admin.setViewportSize({ width: 390, height: 844 }); await admin.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await admin.screenshot({ path: `${process.env.SHOT}/revise-bottom.png` }); await admin.setViewportSize({ width: 1280, height: 720 }); }
  // 変わった計算を「9,600円 → 12,000円」と出し、押したものだけ直す（12日は手で4時間に直した行）
  const recalcRows = admin.getByTestId("slip-recalc-row");
  const recalcText = (await recalcRows.allInnerTexts()).join("\n");
  log("変わった計算が出る（9,600円 → 12,000円、8 × 1,200円 → 8 × 1,500円）", recalcText.includes("9,600円 → 12,000円") && recalcText.includes("8 × 1,200円 → 8 × 1,500円"));
  log("手で直した行には印が出て、まとめて直す対象にならない", recalcText.includes("4,800円 → 6,750円") && recalcText.includes("手で直した行") && (await admin.getByRole("button", { name: "まとめて直す" }).count()) === 0);
  if (process.env.SHOT) { await admin.setViewportSize({ width: 390, height: 844 }); await admin.screenshot({ path: `${process.env.SHOT}-revising.png` }); await admin.setViewportSize({ width: 1280, height: 720 }); }
  await staff.goto(`http://localhost:3000/staff/invoices?month=${month}`);
  const revRow = staff.getByTestId("staff-invoice-revising");
  log("スタッフには「会社が修正中」と前の金額が出る", /会社が修正中[\s\S]*26,400円/.test(await revRow.innerText()));
  log("直している間も、前に発行したPDFを見られる", (await staff.request.get(`http://localhost:3000/api/staff-invoices/${invoiceId}/pdf`)).status() === 200);

  await recalcRows.filter({ hasText: "12,000円" }).getByRole("button", { name: "直す" }).click();
  log("「直す」を押した勤務だけが今の計算になる", await waitDb(`select string_agg(amount::text, ',' order by amount) from "SalarySlipLine" where "salarySlipId"='${slipId}' and kind='SHIFT';`, "4800,12000"));
  await recalcRows.filter({ hasText: "12,000円" }).waitFor({ state: "detached" });

  // 金額は同じで業務内容だけ変えた勤務も出る
  psql(`update "Shift" set "taskName"='作業' where "staffUserId"='${staffId}' and date='${month}-05';`);
  await admin.reload();
  const renamed = recalcRows.filter({ hasText: "キャディ → 作業" });
  await renamed.waitFor({ timeout: 20000 });
  if (process.env.SHOT) { await admin.setViewportSize({ width: 390, height: 844 }); await admin.screenshot({ path: `${process.env.SHOT}/renamed.png` }); await admin.setViewportSize({ width: 1280, height: 720 }); }
  log("業務内容だけ変わった勤務も出る（金額は矢印なし）", /12,000円/.test(await renamed.innerText()) && !(await renamed.innerText()).includes("12,000円 →"));
  await renamed.getByRole("button", { name: "直す" }).click();
  log("「直す」で明細の業務内容が変わる", await waitDb(`select count(*) from "SalarySlipLine" where "salarySlipId"='${slipId}' and kind='SHIFT' and amount=12000 and description like '%作業%';`, "1"));
  await renamed.waitFor({ state: "detached" });

  // 一覧の「修正をやめる」で元に戻る（削除はできない）
  const qty = () => main.locator('tr:has-text("SNS投稿") input[type=number]').first();
  await qty().fill("5");
  await qty().blur();
  await waitDb(`select amount from "SalarySlipLine" where "salarySlipId"='${slipId}' and description='SNS投稿';`, "25000");
  admin.on("dialog", (d) => d.accept());
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}`);
  log("下書き中に「修正中」と出て、削除はできない", (await admin.getByTestId("draft-slip-row").innerText()).includes("修正中") && (await admin.getByTestId("delete-draft").count()) === 0);
  await admin.getByTestId("cancel-revision").click();
  await waitDb(`select status from "SalarySlip" where id='${slipId}';`, "INVOICED");
  log("修正をやめると、前に発行した内容に戻る", state() === "INVOICED|APPROVED|26400|false" && lineSum() === issuedLines);

  // もう一度直して依頼 → スタッフが発行し直す。後から承認した勤務も入る
  psql(`update "WorkReport" set "approvalStatus"='APPROVED' where "approvalStatus"='PENDING' and "staffUserId"='${staffId}';`);
  await openSlip(admin, month, staffId);
  await revise.click();
  await cancelRevise.waitFor();
  // 5時間×1,500円＝7,500円が足される
  log("後から承認した勤務だけが足される", await waitDb(`select count(*)||'|'||max(amount) filter (where amount=7500) from "SalarySlipLine" where "salarySlipId"='${slipId}' and kind='SHIFT';`, "3|7500"));
  await qty().fill("1");
  await qty().blur();
  await waitDb(`select amount from "SalarySlipLine" where "salarySlipId"='${slipId}' and description='SNS投稿';`, "5000");
  await admin.reload();
  await requestSlipToStaff(admin);
  // 26,400 − 5,000 ＋ 7,500 ＝ 28,900円
  log("直して確認を依頼できる（28,900円）", state() === "REQUESTED|REQUESTED|28900|true");
  {
    const list = await admin.context().newPage();
    await list.goto(`http://localhost:3000/company/payroll?month=${psql(`select "targetMonth" from "StaffInvoice" where id='${invoiceId}';`)}`);
    await list.getByText("スタッフの確認待ち").first().waitFor({ timeout: 20000 });
    log("直して依頼した請求書は「スタッフから届いた請求書」に出ない", !(await list.locator("main").innerText()).includes("スタッフから届いた請求書"));
    await list.close();
  }
  log("直して依頼してもTeeは減らない", psql(`select "teeBalance" from "Company" where id='${companyId}';`) === "4");
  log("スタッフに「直しました」と届く", psql(`select count(*) from "StaffNotice" where "staffUserId"='${staffId}' and message like '%請求書を直しました%';`) === "1");
  await staff.goto(`http://localhost:3000/staff/invoices?month=${month}&company=${companyId}`);
  await staff.getByTestId("staff-invoice-revised").waitFor();
  log("スタッフに何が変わったかが出る", (await staff.getByTestId("staff-invoice-revised").innerText()).includes("26,400円 → 28,900円"));
  if (process.env.SHOT) await staff.screenshot({ path: `${process.env.SHOT}-staff.png` });
  // 依頼を取り消して修正をやめても、最初に発行した内容に戻せる
  await admin.getByTestId("slip-request-cancel").click();
  await cancelRevise.click();
  await revise.waitFor();
  log("依頼した後でも、取り消して元に戻せる", state() === "INVOICED|APPROVED|26400|false" && lineSum() === issuedLines);
  await revise.click();
  await cancelRevise.waitFor();
  await requestSlipToStaff(admin);
  await staff.reload();
  await staff.getByTestId("staff-invoice-issue").click();
  await staff.getByRole("button", { name: "発行する", exact: true }).click();
  await staff.getByText("請求書を発行しました").waitFor();
  // 26,400 ＋ 7,500 ＝ 33,900円
  log("スタッフが発行し直すと確定する", state() === "INVOICED|APPROVED|33900|false");
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}`);
  log("振込済みのままで、差額が出る", /7,500円/.test(await admin.getByTestId("issued-row").innerText()) && psql(`select "paidAmount" from "StaffInvoice" where id='${invoiceId}';`) === "26400");

  console.log(process.exitCode ? "COMPANY STAFF INVOICES SMOKE TEST HAD FAILURES" : "COMPANY STAFF INVOICES SMOKE TEST PASSED");
} catch (e) {
  console.error(e);
  await staff.screenshot({ path: "/tmp/csinv-staff-fail.png" }).catch(() => {});
  await admin.screenshot({ path: "/tmp/csinv-admin-fail.png" }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
}
