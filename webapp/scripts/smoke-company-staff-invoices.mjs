import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";

// 業務委託のスタッフの請求書（会社が下書きを作る → スタッフが確かめて発行する）：
// ・会社の給与/請求に「業務委託の請求書」の欄が出て、承認済みの勤務・キャンセル補償が自動で入る
// ・会社が✅を外す・その他の項目を足す・源泉徴収を決めて、スタッフに確認を依頼する（その時に1Tee）
// ・スタッフには「＋新しく作成」が無く、依頼された請求書が「確認してください」に出る（勤務・金額は直せない）
// ・スタッフの「直してほしい」→会社に理由が出る→会社が直してもう一度依頼（追加のTeeはかからない）
// ・スタッフが名前・住所・登録番号を確かめて「この内容で発行する」→会社の発行履歴に入る・支払明細には載らない
// ・まとめて確認を依頼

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
const suffix = Date.now();
const companyName = `請求書作成株式会社${suffix}`;
const month = prevMonth();

try {
  const companyId = await registerCompany(admin, companyName, `csinv-admin-${suffix}@example.com`);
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
  const shift12 = addShift("12", 270);
  addShift("20", 300, false); // 未承認は入らない
  // キャンセルになった勤務：会社がキャンセル補償3,000円に決めた
  const cancelShift = psql(
    `insert into "Shift" (id, "companyId", "staffUserId", source, "taskName", date, "startTime", "endTime", "isAllDay", "isUndecided", status, "createdVia", "createdAt", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'INHOUSE', 'キャディ', '${month}-15', '08:00', '17:00', false, false, 'CANCELLED', 'ASSIGN', now(), now()) returning id;`,
  );
  psql(`insert into "ShiftCancellation" (id, "shiftId", "cancelledByCompanyId", source, "feeAmount", "staffPayAmount") values (gen_random_uuid()::text, '${cancelShift}', '${companyId}', 'CLIENT_APP', 0, 3000);`);

  // --- スタッフ：自分では作れない ---
  await staff.goto(`http://localhost:3000/staff/invoices?month=${month}`);
  await staff.getByTestId("staff-invoice-drafts").waitFor();
  log("スタッフの請求書の画面に「＋新しく作成」が無い", (await staff.getByRole("button", { name: "＋新しく作成" }).count()) === 0);
  log("確認が必要な請求書が無い時はそう出る", (await staff.getByTestId("staff-invoice-drafts").innerText()).includes("確認が必要な請求書はありません"));

  // --- 会社：業務委託の請求書の欄から下書きを作る ---
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}`);
  const section = admin.getByTestId("company-staff-invoices");
  await section.waitFor();
  log("「業務委託の請求書」の欄に業務委託のスタッフが「未作成」で出る", /委託太郎[\s\S]*未作成/.test(await section.innerText()));
  await section.getByTestId("company-invoice-row").first().click();
  const editor = admin.getByTestId("staff-invoice-editor");
  await editor.waitFor();
  const t1 = await editor.innerText();
  log("承認済みの勤務2件とキャンセル補償が自動で入る", t1.includes("8時間 × 1,200円") && t1.includes("4.5時間 × 1,200円") && t1.includes("キャンセル補償"));
  log("合計（9,600＋5,400＋3,000＝18,000円）", (await admin.getByTestId("staff-invoice-total").innerText()) === "18,000円");
  log("会社の画面では名前・住所は直せない（スタッフが確認する時に直す）", await editor.getByLabel("住所").isDisabled());
  // 4.5時間の勤務の✅を外す・交通費を足す・源泉徴収する
  await editor.getByRole("checkbox", { name: /12の勤務をこの請求書に入れる/ }).uncheck();
  await editor.getByRole("button", { name: "＋その他の項目を足す" }).click();
  const itemForm = admin.getByTestId("staff-invoice-item-form");
  await itemForm.getByLabel("項目名").fill("交通費（電車）");
  await itemForm.getByLabel("数量").fill("2");
  await itemForm.getByLabel("単価（円）").fill("440");
  await itemForm.getByRole("button", { name: "追加する" }).click();
  await editor.getByLabel("源泉徴収する（報酬から引く）").check();
  // 報酬12,600円の源泉（10.21%）＝1,286円 → 12,600−1,286＋880＝12,194円
  log("✅を外す・その他の項目・源泉徴収が合計に入る（12,194円）", (await admin.getByTestId("staff-invoice-total").innerText()) === "12,194円");
  await editor.getByRole("button", { name: "下書きを保存" }).click();
  await admin.getByText("下書きを保存しました").waitFor();
  log("下書きを保存できる（スタッフには見えない状態）", psql(`select status||'|'||total from "StaffInvoice" where "staffUserId"='${staffId}';`) === "DRAFT|12194");
  log("源泉徴収はスタッフの設定として残る", psql(`select "contractorWithholding" from "CompanyMembership" where "userId"='${staffId}';`) === "t");
  await staff.goto(`http://localhost:3000/staff/invoices?month=${month}`);
  log("下書きの間はスタッフの一覧に出ない", (await staff.getByTestId("staff-invoice-drafts").innerText()).includes("確認が必要な請求書はありません"));

  // 確認を依頼（1Tee）
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}&contractorInvoice=${staffId}`);
  await editor.waitFor();
  log("保存した下書きは✅・その他の項目がそのまま", (await admin.getByTestId("staff-invoice-total").innerText()) === "12,194円");
  await admin.getByTestId("company-invoice-request").click();
  const dialogText = await admin.locator("[role=dialog], .fixed").filter({ hasText: "確認を依頼しますか" }).first().innerText();
  log("依頼する前に「1Teeを使います」と出る", dialogText.includes("1Teeを使います"));
  await admin.getByRole("button", { name: "確認を依頼する" }).click();
  await admin.getByTestId("company-invoice-requested").waitFor();
  const invoiceId = psql(`select id from "StaffInvoice" where "staffUserId"='${staffId}';`);
  log("依頼するとスタッフの確認待ちになる", psql(`select status from "StaffInvoice" where id='${invoiceId}';`) === "REQUESTED");
  log("依頼すると1Tee減る", psql(`select "teeBalance" from "Company" where id='${companyId}';`) === "4");
  log("スタッフにお知らせが届く", psql(`select count(*) from "StaffNotice" where "staffUserId"='${staffId}' and message like '%請求書の確認をお願いします%';`) === "1");
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}`);
  log("一覧に「スタッフの確認待ち」と出る", (await section.innerText()).includes("スタッフの確認待ち"));
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}&staff=${staffId}`);
  await admin.locator("main").waitFor();
  log(
    "依頼中の請求書に入れた勤務・キャンセル補償は、支払明細に載らない（外した4.5時間の勤務だけ残る）",
    psql(`select string_agg(l.kind||':'||l.amount, ',' order by l.amount) from "SalarySlipLine" l join "SalarySlip" s on s.id=l."salarySlipId" where s."staffUserId"='${staffId}';`) === "SHIFT:5400",
  );
  // 収支：確認待ちの請求書も、下書きの扱いで人件費に入る（報酬12,600＋交通費880＝13,480円）
  await admin.goto(`http://localhost:3000/company/finance?month=${month}`);
  await admin.locator("tbody tr").first().waitFor();
  const finRow = (await admin.locator("tbody tr").first().textContent()).replace(/\s+/g, "");
  log("収支：確認待ちの請求書の金額が人件費に入り、「未発行あり」と出る", finRow.includes("¥13,480") && finRow.includes("未発行あり"), finRow);
  // 支払明細の下書きは片付ける（発行履歴の確認を分かりやすくするため）
  psql(`delete from "SalarySlip" where "staffUserId"='${staffId}';`);

  // --- スタッフ：直してほしい ---
  await staff.goto(`http://localhost:3000/staff/invoices?month=${month}`);
  log("スタッフの一覧の「確認してください」に出る", /請求書作成株式会社[\s\S]*確認してください/.test(await staff.getByTestId("staff-invoice-drafts").innerText()));
  await staff.getByTestId("staff-invoice-drafts").getByRole("link").first().click();
  const sEditor = staff.getByTestId("staff-invoice-editor");
  await sEditor.waitFor();
  await staff.getByTestId("staff-invoice-review-help").waitFor();
  log("スタッフの画面に会社が作った金額が出る（12,194円）", (await staff.getByTestId("staff-invoice-total").innerText()) === "12,194円");
  log("スタッフは勤務の✅・その他の項目を直せない", (await sEditor.getByRole("checkbox").count()) === 0 && (await sEditor.getByRole("button", { name: "＋その他の項目を足す" }).count()) === 0);
  log("名前・住所は前の値（契約書）が入っていて直せる", (await sEditor.getByLabel("名前").inputValue()) === "委託 太郎" && !(await sEditor.getByLabel("住所").isDisabled()));
  await staff.getByRole("button", { name: "直してほしい" }).click();
  await staff.getByTestId("staff-invoice-fix-form").locator("textarea").fill("12日の勤務も入れてください");
  await staff.getByRole("button", { name: "会社に送る" }).click();
  await staff.getByText("会社に「直してほしい」と送りました").waitFor();
  log("「直してほしい」で会社の下書きに戻る", psql(`select status||'|'||"returnReason" from "StaffInvoice" where id='${invoiceId}';`) === "DRAFT|12日の勤務も入れてください");

  // --- 会社：理由を見て直し、もう一度依頼（追加のTeeはかからない） ---
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}`);
  log("一覧に「直してほしい」と出る", (await section.innerText()).includes("直してほしい"));
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}&contractorInvoice=${staffId}`);
  await admin.getByTestId("company-invoice-fix-requested").waitFor();
  log("会社の画面にスタッフの理由が出る", (await admin.getByTestId("company-invoice-fix-requested").innerText()).includes("12日の勤務も入れてください"));
  await editor.getByRole("checkbox", { name: /12の勤務をこの請求書に入れる/ }).check();
  await admin.getByTestId("company-invoice-request").click();
  const dialog2 = await admin.locator(".fixed").filter({ hasText: "確認を依頼しますか" }).first().innerText();
  log("2回目の依頼はTeeを使うと出ない", !dialog2.includes("Tee"));
  await admin.getByRole("button", { name: "確認を依頼する" }).click();
  await admin.getByTestId("company-invoice-requested").waitFor();
  // 報酬18,000円の源泉1,837円 → 18,000−1,837＋880＝17,043円
  log("直してもう一度依頼できる（17,043円）", psql(`select status||'|'||total from "StaffInvoice" where id='${invoiceId}';`) === "REQUESTED|17043");
  log("2回目の依頼ではTeeは減らない", psql(`select "teeBalance" from "Company" where id='${companyId}';`) === "4");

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
      "APPROVED|東京都千代田区2-2|T1234567890123|テスト銀行|17043",
  );
  log("登録番号を覚えておく", psql(`select "invoiceRegistrationNumber" from "User" where id='${staffId}';`) === "T1234567890123");
  await staff.goto(`http://localhost:3000/staff/invoices?month=${month}`);
  log("スタッフの一覧の「発行済み」に出る", /請求書作成株式会社[\s\S]*発行済み[\s\S]*17,043円/.test(await staff.getByTestId("staff-invoice-submitted").innerText()));
  const sPdf = await staff.request.get(`http://localhost:3000/api/staff-invoices/${invoiceId}/pdf`);
  log("スタッフはPDFを見られる", sPdf.status() === 200);

  // --- 会社：発行履歴に入る ---
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}`);
  const history = await admin.locator("section", { hasText: "発行履歴" }).last().innerText();
  log("発行した請求書は会社の「発行履歴」に入る", history.includes("委託太郎") && history.includes("17,043円"));
  log("一覧では「発行済み」になる", (await section.innerText()).includes("発行済み"));
  const cPdf = await admin.request.get(`http://localhost:3000/api/staff-invoices/${invoiceId}/pdf`);
  log("会社もPDFを見られる", cPdf.status() === 200);
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}&staff=${staffId}`);
  await admin.locator("main").waitFor();
  log(
    "発行した請求書の勤務・キャンセル補償は支払明細に載らない",
    psql(`select count(*) from "SalarySlipLine" l join "SalarySlip" s on s.id=l."salarySlipId" where s."staffUserId"='${staffId}';`) === "0",
  );

  // --- まとめて確認を依頼 ---
  // 2人目の業務委託のスタッフ（承認済みの勤務1件）
  const staff2 = psql(
    `with ins as (insert into "User" (id, email, name, "updatedAt") values (gen_random_uuid()::text, 'csinv-staff2-${suffix}@example.com', '委託次郎', now()) returning id) select id from ins;`,
  );
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role) values (gen_random_uuid()::text, '${staff2}', '${companyId}', 'STAFF');`);
  const c2 = psql(
    `insert into "StaffContract" (id, "templateId", "staffUserId", "wageAmountSnapshot", "contractStartDate", status, "consentedAt", "partyName", "partyAddress", "updatedAt") values (gen_random_uuid()::text, '${tpl}', '${staff2}', 1200, '2026-01-01', 'ACTIVE', now(), '委託 次郎', '大阪府', now()) returning id;`,
  );
  psql(`insert into "StaffContractWageVersion" (id, "staffContractId", "wageAmount", "effectiveFrom") values (gen_random_uuid()::text, '${c2}', 1200, '2026-01-01');`);
  const s2shift = psql(
    `insert into "Shift" (id, "companyId", "staffUserId", source, "taskName", date, "startTime", "endTime", "isAllDay", "isUndecided", status, "createdVia", "createdAt", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staff2}', 'INHOUSE', 'キャディ', '${month}-07', '08:00', '17:00', false, false, 'CONFIRMED', 'ASSIGN', now(), now()) returning id;`,
  );
  psql(
    `insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "approvalStatus", "computedMinutes", "submittedAt", "createdAt", "updatedAt") values (gen_random_uuid()::text, '${s2shift}', '${staff2}', 'WORKED', 'APPROVED', 480, now(), now(), now());`,
  );
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}`);
  await section.waitFor();
  await admin.getByTestId("company-invoice-request-all").click();
  await admin.getByRole("button", { name: "まとめて依頼する" }).click();
  await admin.getByText(/人に確認を依頼しました/).waitFor();
  log(
    "まとめて依頼すると、まだ作っていない人も自動の中身で依頼される（委託次郎 9,600円）",
    psql(`select status||'|'||total from "StaffInvoice" where "staffUserId"='${staff2}';`) === "REQUESTED|9600",
  );
  log("勤務が残っていない人（委託太郎）には2枚目を作らない", psql(`select count(*) from "StaffInvoice" where "staffUserId"='${staffId}';`) === "1");
  log("まとめて依頼した人にもお知らせが届く", psql(`select count(*) from "StaffNotice" where "staffUserId"='${staff2}' and message like '%請求書の確認をお願いします%';`) === "1");

  // --- 前の仕組みでスタッフが作りかけていた下書き：スタッフには出ず、会社の下書きとして開ける ---
  psql(
    `insert into "StaffInvoice" (id, "companyId", "staffUserId", "targetMonth", sequence, status, "issuerName", note, "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', '${month}', 2, 'DRAFT', '委託 太郎', 'スタッフが書いたメモ', now());`,
  );
  await staff.goto(`http://localhost:3000/staff/invoices?month=${month}`);
  log("作りかけの下書きはスタッフの一覧に出ない", (await staff.getByTestId("staff-invoice-drafts").innerText()).includes("確認が必要な請求書はありません"));
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}`);
  log("会社の一覧では「下書き」と出る", /委託太郎\s*下書き/.test(await section.innerText()));
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}&contractorInvoice=${staffId}`);
  await editor.waitFor();
  log("会社の下書きとして開ける（2枚目・メモもそのまま）", (await admin.locator("main").innerText()).includes("2枚目") && (await editor.locator("textarea").inputValue()) === "スタッフが書いたメモ");

  console.log(process.exitCode ? "COMPANY STAFF INVOICES SMOKE TEST HAD FAILURES" : "COMPANY STAFF INVOICES SMOKE TEST PASSED");
} catch (e) {
  console.error(e);
  await staff.screenshot({ path: "/tmp/csinv-staff-fail.png" }).catch(() => {});
  await admin.screenshot({ path: "/tmp/csinv-admin-fail.png" }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
}
