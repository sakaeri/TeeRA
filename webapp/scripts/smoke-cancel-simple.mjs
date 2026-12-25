import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// キャンセルはシンプルに：
// ・キャンセルした時はメモを残すだけ（キャンセル料は自動で請求書に入らない・承認しても確認の画面は出ない）
// ・依頼主への請求書の「この月のキャンセル」で、メモと規定の目安を見て、金額を入れて「請求書に入れる」と入る。×で消すと戻る
// ・給料明細の「この月のキャンセル」で、金額を入れて「明細に入れる」とキャンセル補償の行が入る。×で消すと戻る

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

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const admin = await (await browser.newContext()).newPage();
admin.on("dialog", (d) => d.accept());
const suffix = Date.now();

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "キャンセル担当");
  await admin.fill("#email", `cs-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", `キャンセル簡単株式会社${suffix}`);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='キャンセル簡単株式会社${suffix}';`);
  psql(`update "Company" set "agencyEnabled"=true where id='${companyId}';`);

  const staffId = psql(`insert into "User" (id, email, name, "isProxy", "createdAt", "updatedAt") values (gen_random_uuid()::text, 'cs-staff-${suffix}@example.com', 'キャンセルスタッフ', true, now(), now()) returning id;`);
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role, "createdAt") values (gen_random_uuid()::text, '${staffId}', '${companyId}', 'STAFF', now());`);
  const tpl = psql(
    `insert into "ContractTemplate" (id, "companyId", title, "employmentType", "workplaceType", "jobDescription", "scheduleType", "wageType", "wageAmount", "contractPeriodType", "contractStartDate", status, "updatedAt") values (gen_random_uuid()::text, '${companyId}', 'アルバイト契約', 'PART_TIME', 'INHOUSE', 'キャディ', 'SHIFT', 'DAILY', 11000, 'INDEFINITE', '2026-01-01', 'LOCKED', now()) returning id;`,
  );
  const contractId = psql(
    `insert into "StaffContract" (id, "templateId", "staffUserId", "wageAmountSnapshot", "contractStartDate", status, "consentedAt", "updatedAt") values (gen_random_uuid()::text, '${tpl}', '${staffId}', 11000, '2026-01-01', 'ACTIVE', now(), now()) returning id;`,
  );
  psql(`insert into "StaffContractWageVersion" (id, "staffContractId", "wageAmount", "effectiveFrom") values (gen_random_uuid()::text, '${contractId}', 11000, '2026-01-01');`);
  const relId = psql(
    `insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "proxyName", status, "createdAt") values (gen_random_uuid()::text, '${companyId}', '${companyId}', 'キャンセル倶楽部${suffix}', 'ACTIVE', now()) returning id;`,
  );
  // 規定：30日前以降はキャンセル料3,000円
  psql(
    `insert into "ClientCancelRule" (id, "companyId", "companyRelationshipId", "cancelPolicy", "cancelDeadlineDaysBefore", "cancelDeadlineTime", "cancelFeeAmount", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${relId}', 'FEE_AFTER_DEADLINE', 30, '00:00', 3000, now());`,
  );
  const addShift = (date) =>
    psql(
      `insert into "Shift" (id, "companyId", "staffUserId", source, "companyRelationshipId", date, "startTime", "endTime", "taskName", status, "createdVia", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'CLIENT', '${relId}', '${date}', '07:00', '13:00', 'キャディ', 'CONFIRMED', 'ASSIGN', now()) returning id;`,
    );

  // --- A：カレンダーで「依頼主都合」で解除し、メモを残す ---
  const tomorrow = psql(`select ((now() at time zone 'Asia/Tokyo')::date + 1)::text;`);
  const shiftA = addShift(tomorrow);
  await admin.goto(`http://localhost:3000/company/calendar?date=${tomorrow}`);
  await admin.getByRole("button", { name: "シフトを解除" }).first().click();
  const cancelModal = admin.locator("div.fixed.inset-0", { hasText: "シフトを解除しますか？" }).last();
  await cancelModal.getByLabel("依頼主都合（電話などで取り消しを受けた）").check();
  log("解除の画面にキャンセル料の入力欄は無く、規定の目安だけ出る", (await cancelModal.locator('input[type="number"]').count()) === 0 && (await cancelModal.getByTestId("cancel-fee-hint").innerText()).includes("3,000円"));
  await cancelModal.getByRole("radio", { name: /休みにする|そのまま休み/ }).first().check().catch(() => {});
  await cancelModal.getByTestId("cancel-shift-note").fill("前日に電話で取消");
  await cancelModal.getByTestId("cancel-shift-confirm").click();
  await admin.getByTestId("cancel-shift-note").waitFor({ state: "detached", timeout: 15000 });
  log(
    "メモと目安のキャンセル料が記録され、請求書にはまだ入っていない",
    psql(`select "feeAmount"||'|'||"feeReviewPending"||'|'||note from "ShiftCancellation" where "shiftId"='${shiftA}';`) === "3000|true|前日に電話で取消",
  );

  // --- B：スタッフの「勤務先キャンセル」の報告を承認しても、確認の画面は出ない ---
  const yesterday = psql(`select ((now() at time zone 'Asia/Tokyo')::date - 1)::text;`);
  const shiftB = addShift(yesterday);
  psql(
    `insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "approvalStatus", "computedMinutes", "submittedAt", "updatedAt") values (gen_random_uuid()::text, '${shiftB}', '${staffId}', 'CANCELLED_BY_EMPLOYER', 'PENDING', 0, now(), now());`,
  );
  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=キャンセルスタッフ");
  const panel = admin.locator("div.fixed.inset-0.z-30").last();
  await panel.getByText(yesterday.slice(5)).first().click();
  const detail = admin.getByRole("dialog", { name: "業務報告の詳細" });
  await detail.getByRole("button", { name: "承認する" }).click();
  await admin.waitForTimeout(1500);
  log("承認しても「キャンセル料の確認」は出ない", (await admin.getByRole("dialog", { name: "キャンセル料の確認" }).count()) === 0);
  log("承認すると目安のキャンセル料つきで記録され、請求書にはまだ入らない", psql(`select "feeAmount"||'|'||"feeReviewPending" from "ShiftCancellation" where "shiftId"='${shiftB}';`) === "3000|true");

  // --- 依頼主への請求書：「この月のキャンセル」から入れる ---
  const monthA = tomorrow.slice(0, 7);
  await admin.goto(`http://localhost:3000/company/invoices?month=${monthA}&client=${relId}`);
  const list = admin.getByTestId("month-cancellations");
  await list.waitFor({ timeout: 15000 });
  const invoiceId = psql(`select id from "Invoice" where "companyRelationshipId"='${relId}' and "periodLabel"='${monthA}';`);
  const lineCount = () => psql(`select count(*) from "InvoiceLine" where "invoiceId"='${invoiceId}' and "shiftId"='${shiftA}';`);
  const rowA = list.getByTestId("month-cancellation-row").filter({ hasText: "キャンセルスタッフ" }).first();
  log("請求書の画面に、メモと規定の目安つきでキャンセルが出る（まだ請求書には入らない）", (await rowA.innerText()).includes("規定のキャンセル料：3,000円") && (await rowA.getByRole("textbox", { name: "キャンセルのメモ" }).inputValue()) === "前日に電話で取消" && lineCount() === "0");
  log("金額欄に規定の目安が入っている", (await rowA.getByTestId("month-cancellation-amount").inputValue()) === "3000");
  await rowA.getByTestId("month-cancellation-amount").fill("2500");
  await rowA.getByRole("button", { name: "請求書に入れる" }).click();
  await admin.waitForTimeout(1500);
  await admin.reload();
  await admin.getByTestId("invoice-line-groups").waitFor();
  log("「請求書に入れる」で、入れた金額のキャンセル料の行が入る", psql(`select amount from "InvoiceLine" where "invoiceId"='${invoiceId}' and "shiftId"='${shiftA}';`) === "2500");
  log("入れたキャンセルは一覧から消える", (await admin.getByTestId("month-cancellations").count()) === 0);
  // ×で消すと戻る
  const cancelGroup = admin.getByTestId("invoice-line-group").filter({ hasText: "キャンセル料" });
  const openBtn = cancelGroup.getByRole("button", { name: "▼1件ずつ" });
  if (await openBtn.count()) await openBtn.click();
  await cancelGroup.getByRole("button", { name: "✕", exact: true }).first().click();
  await admin.waitForTimeout(1500);
  await admin.reload();
  await admin.getByTestId("month-cancellations").waitFor({ timeout: 15000 });
  log("請求書の行を×で消すと、「この月のキャンセル」に戻る", lineCount() === "0" && psql(`select "feeReviewPending" from "ShiftCancellation" where "shiftId"='${shiftA}';`) === "t");

  // --- 給料明細：「この月のキャンセル」から入れる ---
  await admin.goto(`http://localhost:3000/company/payroll?month=${monthA}&staff=${staffId}`);
  const plist = admin.getByTestId("month-cancellations");
  await plist.waitFor({ timeout: 15000 });
  const prow = plist.getByTestId("month-cancellation-row").first();
  log("給料明細の画面にもキャンセルとメモが出る（金額は空）", (await prow.getByRole("textbox", { name: "キャンセルのメモ" }).inputValue()) === "前日に電話で取消" && (await prow.getByTestId("month-cancellation-amount").inputValue()) === "");
  await prow.getByTestId("month-cancellation-amount").fill("2000");
  await prow.getByRole("button", { name: "明細に入れる" }).click();
  await admin.locator("tr[data-kind=CANCEL_PAY]").first().waitFor({ timeout: 15000 });
  const payLines = () =>
    psql(`select coalesce(string_agg(l.amount::text, ','), '') from "SalarySlipLine" l join "SalarySlip" s on s.id=l."salarySlipId" where s."staffUserId"='${staffId}' and s."targetMonth"='${monthA}' and l.kind='CANCEL_PAY';`);
  log("「明細に入れる」で、キャンセル補償2,000円の行が入る", payLines() === "2000");
  await admin.locator("tr[data-kind=CANCEL_PAY]").first().getByRole("button", { name: "✕" }).click();
  await admin.waitForTimeout(1500);
  await admin.reload();
  await admin.getByTestId("month-cancellations").waitFor({ timeout: 15000 });
  log("キャンセル補償の行を×で消すと、「この月のキャンセル」に戻る", payLines() === "" && psql(`select coalesce("staffPayAmount"::text,'-') from "ShiftCancellation" where "shiftId"='${shiftA}';`) === "-");

  console.log(process.exitCode ? "CANCEL SIMPLE SMOKE TEST HAD FAILURES" : "CANCEL SIMPLE SMOKE TEST PASSED");
} catch (err) {
  console.error("CANCEL SIMPLE SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-cancel-simple-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
