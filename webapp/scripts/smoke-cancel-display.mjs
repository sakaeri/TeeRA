import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// キャンセルの見せ方：
// ・この月のキャンセルの金額欄に、キャンセル規定の金額が最初から入る（締切前のキャンセルはそう書く）
// ・✕で外すと「請求から外れた勤務・キャンセル」にだけ出て、「戻す」でまた出る
// ・請求書のキャンセル料の行・実績表に業務名を出さない（実績表は「キャンセル」）
// ・日給で請求する勤務は、実績表に時刻も実働も出さない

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
  await admin.fill("#email", `cd-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", `キャンセル表示株式会社${suffix}`);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='キャンセル表示株式会社${suffix}';`);
  psql(`update "Company" set "agencyEnabled"=true where id='${companyId}';`);

  const staffId = psql(`insert into "User" (id, email, name, "isProxy", "createdAt", "updatedAt") values (gen_random_uuid()::text, 'cd-staff-${suffix}@example.com', 'キャンセルスタッフ', true, now(), now()) returning id;`);
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role, "createdAt") values (gen_random_uuid()::text, '${staffId}', '${companyId}', 'STAFF', now());`);
  const tpl = psql(
    `insert into "ContractTemplate" (id, "companyId", title, "employmentType", "workplaceType", "jobDescription", "scheduleType", "wageType", "wageAmount", "contractPeriodType", "contractStartDate", status, "updatedAt") values (gen_random_uuid()::text, '${companyId}', 'アルバイト契約', 'PART_TIME', 'INHOUSE', 'キャディ', 'SHIFT', 'DAILY', 11000, 'INDEFINITE', '2026-01-01', 'LOCKED', now()) returning id;`,
  );
  const contractId = psql(
    `insert into "StaffContract" (id, "templateId", "staffUserId", "wageAmountSnapshot", "contractStartDate", status, "consentedAt", "updatedAt") values (gen_random_uuid()::text, '${tpl}', '${staffId}', 11000, '2026-01-01', 'ACTIVE', now(), now()) returning id;`,
  );
  psql(`insert into "StaffContractWageVersion" (id, "staffContractId", "wageAmount", "effectiveFrom") values (gen_random_uuid()::text, '${contractId}', 11000, '2026-01-01');`);
  const relId = psql(
    `insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "proxyName", status, "createdAt") values (gen_random_uuid()::text, '${companyId}', '${companyId}', '表示倶楽部${suffix}', 'ACTIVE', now()) returning id;`,
  );
  // 規定：30日前以降はキャンセル料3,000円
  psql(
    `insert into "ClientCancelRule" (id, "companyId", "companyRelationshipId", "cancelPolicy", "cancelDeadlineDaysBefore", "cancelDeadlineTime", "cancelFeeAmount", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${relId}', 'FEE_AFTER_DEADLINE', 30, '00:00', 3000, now());`,
  );
  const addShift = (date) =>
    psql(
      `insert into "Shift" (id, "companyId", "staffUserId", source, "companyRelationshipId", date, "startTime", "endTime", "taskName", status, "createdVia", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'CLIENT', '${relId}', '${date}', '07:00', '13:00', 'キャディ', 'CONFIRMED', 'ASSIGN', now()) returning id;`,
    );


  const tomorrow = psql(`select ((now() at time zone 'Asia/Tokyo')::date + 1)::text;`);
  const month = tomorrow.slice(0, 7);
  // 締切（30日前）より前、40日前に電話で受けたキャンセル（キャンセル料0円で記録された）
  const shiftC = addShift(tomorrow);
  psql(`update "Shift" set status='CANCELLED' where id='${shiftC}';`);
  psql(
    `insert into "ShiftCancellation" (id, "shiftId", "cancelledByCompanyId", source, "feeAmount", note, "createdAt") values (gen_random_uuid()::text, '${shiftC}', '${companyId}', 'CLIENT_REPORTED', 0, '早めの取消', '${tomorrow}'::date - 40);`,
  );

  await admin.goto(`http://localhost:3000/company/invoices?month=${month}&client=${relId}`);
  const list = admin.getByTestId("month-cancellations");
  await list.waitFor({ timeout: 15000 });
  const row = list.getByTestId("month-cancellation-row").first();
  const rowText = await row.innerText();
  log("金額欄にキャンセル規定の3,000円が最初から入る", (await row.getByTestId("month-cancellation-amount").inputValue()) === "3000");
  log("締切前のキャンセルだと書いてある", rowText.includes("締切前のキャンセル"));
  log("キャンセルの行に業務名（キャディ）は出ない", !rowText.includes("キャディ"));

  // ✕で外す
  await row.getByTestId("month-cancellation-skip").click();
  await admin.waitForTimeout(1500);
  await admin.reload();
  await admin.getByTestId("missing-shifts").waitFor({ timeout: 15000 });
  log("✕で外すと「この月のキャンセル」から消える", (await admin.getByTestId("month-cancellations").count()) === 0);
  const invoiceId = psql(`select id from "Invoice" where "companyRelationshipId"='${relId}' and "periodLabel"='${month}';`);
  log("請求書の明細には入らない", psql(`select count(*) from "InvoiceLine" where "invoiceId"='${invoiceId}' and "shiftId"='${shiftC}';`) === "0");
  const missing = admin.getByTestId("missing-shifts");
  await missing.getByRole("button", { name: /請求から外れた勤務・キャンセル/ }).click();
  const mrow = missing.getByTestId("missing-shift-row").filter({ hasText: "請求しないことにした" });
  log("「請求から外れた勤務・キャンセル」に「（キャンセル）請求しないことにした」で出る", (await mrow.count()) === 1 && (await mrow.innerText()).includes("（キャンセル）"));
  await mrow.getByRole("button", { name: "戻す" }).click();
  await admin.waitForTimeout(1500);
  await admin.reload();
  await admin.getByTestId("month-cancellations").waitFor({ timeout: 15000 });
  log("「戻す」で「この月のキャンセル」に戻る", (await admin.getByTestId("month-cancellation-row").count()) === 1);

  // 請求書に入れると、行は「キャンセル料」だけ（業務名なし）
  await admin.getByTestId("month-cancellation-row").first().getByRole("button", { name: "請求書に入れる" }).click();
  await admin.waitForTimeout(1500);
  await admin.reload();
  await admin.getByTestId("invoice-line-groups").waitFor({ timeout: 15000 });
  log(
    "請求書のキャンセル料の行に業務名が付かない",
    psql(`select description from "InvoiceLine" where "invoiceId"='${invoiceId}' and "shiftId"='${shiftC}';`) === `${tomorrow} キャンセル料`,
  );

  // 日給で請求する業務の勤務（昨日・承認済み）→ 実績表に時刻も実働も出さない
  const yesterday = psql(`select ((now() at time zone 'Asia/Tokyo')::date - 1)::text;`);
  const rateId = psql(`insert into "CompanyPlacementRate" (id, "companyId", "companyRelationshipId", "taskName") values (gen_random_uuid()::text, '${companyId}', '${relId}', 'キャディ') returning id;`);
  psql(`insert into "CompanyPlacementRateVersion" (id, "placementRateId", "wageType", amount, "effectiveFrom", "createdAt") values (gen_random_uuid()::text, '${rateId}', 'DAILY', 15000, '2020-01-01', now());`);
  const shiftD = addShift(yesterday);
  psql(
    `insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "approvalStatus", "clockIn", "clockOut", "computedMinutes", "submittedAt", "updatedAt") values (gen_random_uuid()::text, '${shiftD}', '${staffId}', 'WORKED', 'APPROVED', '${yesterday}T07:00:00+09:00', '${yesterday}T13:00:00+09:00', 360, now(), now());`,
  );
  const [y, m] = yesterday.split("-").map(Number);
  const res = await admin.request.get(`http://localhost:3000/api/calendar/pdf?y=${y}&m=${m}&kind=actual&rel=${relId}`);
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await res.body()) }).promise;
  let text = "";
  for (let i = 1; i <= doc.numPages; i++) text += (await (await doc.getPage(i)).getTextContent()).items.map((it) => it.str).join(" ") + "\n";
  text = text.replace(/\s+/g, " ");
  log("日給の勤務は実績表に時刻（07:00）を出さず「出勤」と出る", !text.includes("07:00") && text.includes("キャンセルスタッフ 出勤"));
  log("日給だけの月は、合計に実働を出さない", /出勤 ?\d+件/.test(text) && !text.includes("実働"));
  if (yesterday.slice(0, 7) === month) log("キャンセルの行は「キャンセル」とだけ出る", text.includes("キャンセル ") && !text.includes("取消（キャンセル料あり）"));

  console.log(process.exitCode ? "CANCEL DISPLAY SMOKE TEST HAD FAILURES" : "CANCEL DISPLAY SMOKE TEST PASSED");
} catch (err) {
  console.error("CANCEL DISPLAY SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-cancel-display-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
