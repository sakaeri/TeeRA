import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { expandSalaryGroups } from "./_lib/salarySlip.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

function log(label, ok) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}`);
  if (!ok) process.exitCode = 1;
}
function psql(sql) {
  return execSync(
    `PGPASSWORD=postgres psql -h localhost -U postgres -d teera -t -A -c "${sql.replace(/"/g, '\\"')}"`,
  )
    .toString()
    .trim();
}

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const adminCtx = await browser.newContext();
const admin = await adminCtx.newPage();
// 単価が未確認の勤務先×業務内容があると、発行の前に「基本給で発行しますか？」が出る（このテストでは発行してよい）
admin.on("dialog", (d) => d.accept().catch(() => {}));
const staffCtx = await browser.newContext();
const staff = await staffCtx.newPage();

const adminEmail = `pr-admin-${Date.now()}@example.com`;
const staffEmail = `pr-staff-${Date.now()}@example.com`;
const today = new Date().toISOString().slice(0, 10);
const thisMonth = today.slice(0, 7);

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "給与管理者");
  await admin.fill("#email", adminEmail);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", "給与テスト株式会社");
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");

  const companyId = psql(`select id from "Company" where name='給与テスト株式会社' order by "createdAt" desc limit 1;`);
  psql(
    `update "Company" set "teeBalance" = 10 where id = '${companyId}';` +
      `insert into "TeeLedgerEntry" (id, "companyId", type, amount, "balanceAfter", "createdAt") values (gen_random_uuid()::text, '${companyId}', 'ADJUSTMENT', 10, 10, now());`,
  );

  await admin.click("text=スタッフ名簿");
  await admin.click("text=＋スタッフを追加");
  await admin.click("text=招待URLを送る");
  await admin.getByRole("button", { name: "招待URLを発行する" }).click();
  await admin.waitForSelector('input[readonly]');
  const inviteUrl = await admin.locator('input[readonly]').inputValue();

  await staff.goto(inviteUrl);
  await staff.click("text=アカウントを作成して参加する");
  await fillPersonName(staff, "給与スタッフ");
  await staff.fill("#email", staffEmail);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(400);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(new RegExp("/invite/"));
  await staff.click("text=参加する");
  await staff.waitForURL("http://localhost:3000/staff");

  // contract with wage rate 1300/hr
  await admin.goto("http://localhost:3000/company/settings?tab=contracts");
  await admin.getByRole("button", { name: "＋テンプレートを作成" }).click();
  await admin.getByText("業務内容", { exact: true }).locator("xpath=..").locator("input").fill("レジ業務");
  await admin.getByText("賃金", { exact: true }).locator("xpath=..").locator("input[type=number]").fill("1300");
  await admin.getByRole("button", { name: "テンプレートを生成" }).click();
  await admin.waitForTimeout(600);

  // スタッフの自由選択は廃止済み（契約書は管理者が用意し本人が同意する形）
  // なので、このテストの本題（給与計算）とは無関係な契約締結手順はUIを
  // 通さず直接ACTIVEな契約として投入する。
  const payrollStaffUserId = psql(`select id from "User" where email='${staffEmail}';`);
  const templateId = psql(`select id from "ContractTemplate" where "companyId"='${companyId}' order by "createdAt" desc limit 1;`);
  const wageAmount = psql(`select "wageAmount" from "ContractTemplate" where id='${templateId}';`);
  // 契約開始日はテンプレートの日付（todayJst()由来）に合わせず確実に過去日に
  // する — JSTとUTCの「今日」がずれる時間帯にシフト日付が契約開始日より
  // 前と誤判定されるのを避けるため。
  const staffContractId = psql(
    `with ins as (insert into "StaffContract" (id, "templateId", "staffUserId", "wageAmountSnapshot", "contractStartDate", status, "consentedAt", "createdAt", "updatedAt") ` +
      `values (gen_random_uuid()::text, '${templateId}', '${payrollStaffUserId}', ${wageAmount}, current_date - interval '7 day', 'ACTIVE', now(), now(), now()) returning id) select id from ins;`,
  );
  psql(
    `insert into "StaffContractWageVersion" (id, "staffContractId", "wageAmount", "effectiveFrom", "createdAt") ` +
      `values (gen_random_uuid()::text, '${staffContractId}', ${wageAmount}, current_date - interval '7 day', now());`,
  );
  psql(`update "ContractTemplate" set status='LOCKED' where id='${templateId}';`);

  // shift today, clock in/out, submit, approve
  await admin.goto("http://localhost:3000/company/calendar");
  await admin.locator("button", { hasText: "＋" }).last().click();
  await admin.getByText("シフトを作成").click();
  const assignModal1 = admin.locator("div.fixed.inset-0.z-20").last();
  await assignModal1.getByRole("button", { name: "社内（自社スタッフとして勤務）" }).click();
  await assignModal1.getByRole("button", { name: "＋ 新しい業務内容を追加する" }).click();
  await assignModal1.locator('input[placeholder*="業務内容"]').fill("通常業務");
  await assignModal1.getByRole("button", { name: "この業務内容を追加して次へ" }).click();
  await admin.waitForTimeout(300);
  await assignModal1.getByRole("button", { name: "給与スタッフ" }).click();
  await assignModal1.getByRole("button", { name: "次へ" }).click();
  await admin.waitForTimeout(300);
  await assignModal1.getByRole("button", { name: /件のシフトを作成/ }).click();
  await admin.waitForTimeout(800);

  await staff.goto("http://localhost:3000/staff/timecard");
  await staff.getByRole("button", { name: "勤務開始" }).click();
  await staff.waitForTimeout(500);
  // backdate clockIn by 8h so the test doesn't depend on real elapsed time
  const shiftIdForToday = psql(
    `select id from "Shift" where "staffUserId"='${psql(`select id from "User" where email='${staffEmail}';`)}' order by "createdAt" desc limit 1;`,
  );
  psql(`update "WorkReport" set "clockIn" = now() - interval '8 hours' where "shiftId"='${shiftIdForToday}';`);
  // 「勤務終了」を押すと、退勤と同時に業務報告が提出される
  await staff.getByRole("button", { name: "勤務終了" }).click();
  await staff.getByText("業務報告を提出しました").first().waitFor({ timeout: 15000 });
  await staff.waitForTimeout(600);

  await admin.goto("http://localhost:3000/company/settings?tab=workreports");
  await admin.getByRole("button", { name: "承認する" }).click();
  await admin.waitForTimeout(600);

  // payroll: open, check auto line + rate 1300, add deduction, finalize, issue
  await admin.goto(`http://localhost:3000/company/payroll?month=${thisMonth}`);
  await expandSalaryGroups(admin);
  const staffUserId = psql(`select id from "User" where email='${staffEmail}';`);
  await admin.goto(`http://localhost:3000/company/payroll?month=${thisMonth}&staff=${staffUserId}`);
  await expandSalaryGroups(admin);
  let body = await admin.textContent("body");
  const rateInputValue = await admin.locator("table input[type=number]").nth(1).inputValue();
  log("auto-generated shift line with rate 1300", rateInputValue === "1300");

  // set a deduction amount
  const firstDeductionInput = admin.locator("input[type=number]").first();
  // deductions inputs come after line hour/rate inputs; instead target by section
  const socialInsuranceInput = admin
    .locator("section", { hasText: "控除" })
    .locator("input[type=number]")
    .first();
  await socialInsuranceInput.fill("500");
  await socialInsuranceInput.blur();
  await admin.waitForTimeout(600);

  body = await admin.textContent("body");
  log("net pay reflects deduction", /差引支給額 [\d,]+円/.test(body));

  // 業務内容の追加ボタンは「＋別の業務を追加」ではなく「＋追加」に短縮された
  log(
    "業務内容の追加ボタンが「＋追加」に短縮されている",
    await admin.locator("section", { hasText: "勤務内訳" }).getByRole("button", { name: "＋追加", exact: true }).isVisible(),
  );

  // 勤務内訳の行・控除は、数量を空欄のまま追加できる（空欄は数量1・金額のみ）
  await admin.locator("section", { hasText: "勤務内訳" }).getByRole("button", { name: "＋追加", exact: true }).click();
  const addLineModal = admin.locator("div.fixed.inset-0", { hasText: "勤務内訳に行を追加" });
  await addLineModal.getByLabel("内容").fill("年末調整還付金");
  await addLineModal.getByTestId("add-line-quantity").fill("");
  await addLineModal.getByLabel("単価").fill("33424");
  log("勤務内訳：数量が空欄でも「追加する」が押せる", await addLineModal.getByRole("button", { name: "追加する" }).isEnabled());
  await admin.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/add-line-no-qty.png` : "/tmp/add-line-no-qty.png" });
  await addLineModal.getByRole("button", { name: "追加する" }).click();
  await addLineModal.waitFor({ state: "detached" });
  await admin.waitForTimeout(500);
  log(
    "勤務内訳：数量空欄の行は数量1・単価そのままの金額で入る",
    psql(`select hours || '/' || rate || '/' || amount from "SalarySlipLine" where description='年末調整還付金' order by id desc limit 1;`) === "1/33424/33424",
  );
  const deductionSection = admin.locator("section", { has: admin.getByRole("heading", { name: "控除", exact: true }) });
  await deductionSection.getByRole("button", { name: "＋追加" }).click();
  const addDeductionModal = admin.locator("div.fixed.inset-0", { hasText: "控除項目を追加" });
  await addDeductionModal.getByLabel("項目名").fill("寮費");
  await addDeductionModal.getByTestId("add-deduction-quantity").fill("");
  await addDeductionModal.getByLabel("単価").fill("15000");
  log("控除：数量が空欄でも「追加する」が押せる", await addDeductionModal.getByRole("button", { name: "追加する" }).isEnabled());
  await addDeductionModal.getByRole("button", { name: "追加する" }).click();
  await addDeductionModal.waitFor({ state: "detached" });
  await admin.waitForTimeout(800);
  const dormDeduction = psql(
    `select d from "SalarySlip" s, jsonb_array_elements(s.deductions::jsonb) d where d->>'label'='寮費' limit 1;`,
  );
  log("控除：数量空欄なら金額だけの項目として入る（数量×単価の形にしない）", dormDeduction.includes('"amount": 15000') && !dormDeduction.includes("quantity"));
  await admin.reload();
  await expandSalaryGroups(admin, { timeout: 5000 });

  // 有給休暇: 年間付与日数の編集欄は廃止され、残日数・次回付与予定日の
  // 読み取り専用表示（スタッフ詳細で管理）に変わった
  const paidLeaveSection = admin.locator("section", { hasText: "有給休暇" });
  log("有給休暇セクションに残日数の表示がある（編集欄ではない）", /残日数: \d+日/.test(await paidLeaveSection.textContent()));
  const paidLeaveDaysUsedInput = paidLeaveSection.locator("input[type=number]").first();
  await paidLeaveDaysUsedInput.fill("1");
  await paidLeaveSection.getByRole("button", { name: "保存" }).click();
  await admin.waitForTimeout(500);
  await admin.reload();
  await expandSalaryGroups(admin, { timeout: 5000 });
  const daysUsedAfterReload = await paidLeaveSection.locator("input[type=number]").first().inputValue();
  log("使用日数の変更が保存される", daysUsedAfterReload === "1");

  // スタッフ詳細の「計算する」ボタンは、既に給与明細（下書きでも）があれば
  // 金額表示に変わる（今までは常に「計算する」のままで金額が出なかった）
  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=給与スタッフ");
  await admin.waitForTimeout(400);
  const payrollButtonLabel = await admin
    .locator("div.fixed.inset-0.z-30")
    .last()
    .getByRole("button", { name: /^給料明細/ })
    .textContent();
  log("スタッフ詳細の「計算する」が金額表示に変わる", /[\d,]+円$/.test(payrollButtonLabel ?? ""));
  await admin.click("text=← 閉じる");
  await admin.waitForTimeout(200);

  await admin.goto(`http://localhost:3000/company/payroll?month=${thisMonth}&staff=${staffUserId}`);
  await expandSalaryGroups(admin);
  await admin.getByRole("button", { name: "PDFで明細を発行する", exact: true }).click();
  await admin.getByRole("button", { name: "発行する", exact: true }).click();
  await admin.waitForTimeout(1000);

  const balanceAfterIssue = Number(psql(`select "teeBalance" from "Company" where id='${companyId}';`));
  log("balance charged 1 Tee on first issue (10 -> 9)", balanceAfterIssue === 9);

  body = await admin.textContent("body");
  log("status shows 発行済み", body.includes("発行済み"));

  // 発行済み・未編集の状態では「再発行する」ボタンは置かない（下の発行
  // 履歴から既存PDFを直接開けるため、同内容を増やすだけの重複ボタンに
  // なってしまう）。再発行したい場合は「内容を修正する」を経由する。
  log(
    "発行済み・未編集では再発行ボタンは出ない（発行履歴から開く導線のみ）",
    !(await admin.getByRole("button", { name: "PDFで明細を再発行する（同月内は無料）" }).isVisible()),
  );

  // 発行済みでも「内容を修正する」で下書きに戻して編集でき、同月内の
  // 再発行は修正後も引き続き無料（⑤: 給料明細に確定/発行後の修正手段が
  // 無かった問題への対応）
  await admin.getByRole("button", { name: "内容を修正する" }).click();
  await admin.waitForTimeout(600);
  body = await admin.textContent("body");
  log("「内容を修正する」で直せるようになり、「修正をやめる」が出る", body.includes("修正中") && (await admin.getByTestId("slip-cancel-revision").isVisible()));
  if (process.env.SHOT) { await admin.setViewportSize({ width: 390, height: 844 }); await admin.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await admin.screenshot({ path: `${process.env.SHOT}/pay-revise.png` }); await admin.setViewportSize({ width: 1280, height: 720 }); }

  const socialInsuranceInputAfterReopen = admin
    .locator("section", { hasText: "控除" })
    .locator("input[type=number]")
    .first();
  await socialInsuranceInputAfterReopen.fill("800");
  await socialInsuranceInputAfterReopen.blur();
  await admin.waitForTimeout(500);
  body = await admin.textContent("body");
  log("下書きに戻すと控除額を編集し直せる", /差引支給額 [\d,]+円/.test(body));

  await admin.getByRole("button", { name: "PDFで明細を発行する", exact: true }).click();
  await admin.waitForTimeout(1000);
  const balanceAfterReopenReissue = Number(psql(`select "teeBalance" from "Company" where id='${companyId}';`));
  log("修正して再発行しても同月内は引き続き無料（still 9）", balanceAfterReopenReissue === 9);

  // 発行履歴：最新の1件だけ出し、過去の発行はたたんで削除できる（記録は残す）
  await admin.reload();
  await expandSalaryGroups(admin, { timeout: 5000 });
  const history = admin.getByTestId("slip-issue-history");
  await history.waitFor();
  log("発行履歴は最新の1件と「過去の発行（1件）」", (await history.innerText()).includes("過去の発行（1件）"));
  await history.getByRole("button", { name: /過去の発行/ }).click();
  await history.getByRole("button", { name: "削除" }).click();
  await admin.waitForTimeout(1000);
  const issueRows = psql(
    `select count(*)||'|'||count("hiddenAt") from "SalarySlipIssue" i join "SalarySlip" s on s.id=i."salarySlipId" where s."companyId"='${companyId}';`,
  );
  log("過去の発行を削除すると見えなくなる（記録は残る：2件中1件が非表示）", issueRows === "2|1");
  log("削除すると「過去の発行」も消える", !(await history.innerText()).includes("過去の発行"));

  // fetch the PDF
  const pdfLink = await admin.locator('a[href*="/api/salary-slips/"]').first().getAttribute("href");
  const pdfResp = await admin.request.get(`http://localhost:3000${pdfLink}`);
  const pdfBuffer = await pdfResp.body();
  log("PDF response content-type", pdfResp.headers()["content-type"] === "application/pdf");
  log("PDF is non-trivial size (>1000 bytes)", pdfBuffer.length > 1000);
  log("PDF starts with %PDF magic bytes", pdfBuffer.slice(0, 4).toString() === "%PDF");

  console.log(process.exitCode ? "PAYROLL SMOKE TEST HAD FAILURES" : "PAYROLL SMOKE TEST PASSED");
} catch (err) {
  console.error("PAYROLL SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-payroll-admin-failure.png" });
  await staff.screenshot({ path: "/tmp/smoke-payroll-staff-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
