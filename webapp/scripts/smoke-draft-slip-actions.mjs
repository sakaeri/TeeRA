import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 給料明細の一覧：
// ・一度も発行していない下書きは「✕」で消せる
// ・発行してから直している途中（修正中）は「修正をやめる」で、前に発行した内容に戻して発行済みにできる
// ・スタッフの請求書だけの月でも「一括PDFダウンロード」が出て、請求書がまとまったPDFを作れる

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
  await fillPersonName(admin, "明細担当");
  await admin.fill("#email", `dsa-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", `明細一覧株式会社${suffix}`);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='明細一覧株式会社${suffix}';`);

  // 仮アカウントのスタッフ3人（下書き・修正中・請求書）
  const addStaff = (name) => {
    const uid = psql(`insert into "User" (id, email, name, "isProxy", "createdAt", "updatedAt") values (gen_random_uuid()::text, 'dsa-' || gen_random_uuid()::text || '@example.com', '${name}', true, now(), now()) returning id;`);
    psql(`insert into "CompanyMembership" (id, "userId", "companyId", role, "createdAt") values (gen_random_uuid()::text, '${uid}', '${companyId}', 'STAFF', now());`);
    return uid;
  };
  const draftStaff = addStaff("下書きさん");
  const revStaff = addStaff("修正中さん");
  const invStaff = addStaff("請求書さん");
  const month = psql(`select to_char(now() at time zone 'Asia/Tokyo', 'YYYY-MM');`);

  // 一度も発行していない下書き
  const draftId = psql(`insert into "SalarySlip" (id, "companyId", "staffUserId", "targetMonth", status, "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${draftStaff}', '${month}', 'DRAFT', now()) returning id;`);
  // 発行してから下書きに戻したもの（前に発行した内容：手当て10,000円の行と備考）
  const revId = psql(`insert into "SalarySlip" (id, "companyId", "staffUserId", "targetMonth", status, note, "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${revStaff}', '${month}', 'DRAFT', '直している途中', now()) returning id;`);
  const snap = JSON.stringify({
    staffName: "修正中さん",
    targetMonth: month,
    issuedAt: new Date().toISOString(),
    note: "発行した時の備考",
    lines: [{ kind: "CUSTOM", shiftId: null, description: "発行した時の行", hours: 1, rate: 10000, amount: 10000 }],
    deductions: [],
    paidLeaveDaysUsed: 0,
    paidLeaveDailyRate: 0,
    paidLeaveConfigured: false,
    grossFromShifts: 10000,
    paidLeaveAmount: 0,
    gross: 10000,
    totalDeductions: 0,
    net: 10000,
  });
  psql(`insert into "SalarySlipIssue" (id, "salarySlipId", snapshot, "chargedTee", "issuedAt") values (gen_random_uuid()::text, '${revId}', '${snap}'::jsonb, false, now());`);
  // スタッフの請求書（承認済み）
  psql(
    `insert into "StaffInvoice" (id, "companyId", "staffUserId", "targetMonth", status, "workLines", "workSubtotal", total, "submittedAt", "openedAt", "chargeSettledAt", "issuerName", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${invStaff}', '${month}', 'APPROVED', '[]'::jsonb, 0, 5000, now(), now(), now(), '請求書さん', now());`,
  );

  await admin.goto(`http://localhost:3000/company/payroll?month=${month}`);
  const rows = admin.getByTestId("draft-slip-row");
  await rows.first().waitFor();
  log("一度も発行していない下書きに「✕」が出る", (await rows.filter({ hasText: "下書きさん" }).getByTestId("delete-draft").count()) === 1);
  log("修正中の下書きには「修正をやめる」と✕（明細ごと削除）が出る", (await rows.filter({ hasText: "修正中さん" }).getByTestId("cancel-revision").count()) === 1 && (await rows.filter({ hasText: "修正中さん" }).getByTestId("delete-draft").count()) === 1);

  // ✕で消す
  await rows.filter({ hasText: "下書きさん" }).getByTestId("delete-draft").click();
  await admin.waitForTimeout(1200);
  log("✕で下書きを消せる", psql(`select count(*) from "SalarySlip" where id='${draftId}';`) === "0");

  // 修正をやめる
  await rows.filter({ hasText: "修正中さん" }).getByTestId("cancel-revision").click();
  await admin.waitForTimeout(1200);
  log(
    "修正をやめると、前に発行した内容に戻って発行済みになる",
    psql(`select status||'|'||note from "SalarySlip" where id='${revId}';`) === "ISSUED|発行した時の備考" &&
      psql(`select string_agg(description||':'||amount, ',') from "SalarySlipLine" where "salarySlipId"='${revId}';`) === "発行した時の行:10000",
  );

  // 一括PDF：給料明細（修正中さん・発行済みに戻った）とスタッフの請求書
  await admin.reload();
  log("「一括PDFダウンロード」が出る", (await admin.getByText("一括PDFダウンロード").count()) === 1);
  const pdf = await admin.request.get(`http://localhost:3000/api/salary-slips/bulk-pdf?month=${month}`);
  log("給料明細とスタッフの請求書をまとめたPDFを作れる", pdf.ok() && (pdf.headers()["content-type"] ?? "").includes("pdf"));

  // スタッフの請求書だけの月でもボタンが出る
  psql(`update "SalarySlip" set status='DRAFT' where id='${revId}';`);
  psql(`delete from "SalarySlip" where id='${revId}';`);
  await admin.reload();
  await admin.getByText("発行履歴").waitFor();
  log("スタッフの請求書だけの月でも「一括PDFダウンロード」が出る", (await admin.getByText("一括PDFダウンロード").count()) === 1);
  const pdf2 = await admin.request.get(`http://localhost:3000/api/salary-slips/bulk-pdf?month=${month}`);
  log("スタッフの請求書だけでも一括PDFを作れる", pdf2.ok() && (pdf2.headers()["content-type"] ?? "").includes("pdf"));

  console.log(process.exitCode ? "DRAFT SLIP ACTIONS SMOKE TEST HAD FAILURES" : "DRAFT SLIP ACTIONS SMOKE TEST PASSED");
} catch (err) {
  console.error("DRAFT SLIP ACTIONS SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-draft-slip-actions-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
