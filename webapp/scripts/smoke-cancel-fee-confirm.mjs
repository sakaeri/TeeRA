import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";

// キャンセル規定のキャンセル料を、確かめずに請求書に載せない：
// ・「勤務先キャンセル」の報告を承認すると、続けて「キャンセル規定では○円です。これで合っていますか？」が出る
// ・確かめるまでは請求書に入らず、「この金額でOK」で入る
// ・オーダーの取り消しなどで確認待ちになっているキャンセル料は、請求書の画面に出て、その場で確かめられる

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
const suffix = Date.now();

try {
  await admin.goto("http://localhost:3000/register");
  await admin.fill("#name", "キャンセル料担当");
  await admin.fill("#email", `cfc-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", `キャンセル料確認株式会社${suffix}`);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='キャンセル料確認株式会社${suffix}';`);
  psql(`update "Company" set "agencyEnabled"=true where id='${companyId}';`);

  const staffId = psql(`insert into "User" (id, email, name, "isProxy", "createdAt", "updatedAt") values (gen_random_uuid()::text, 'cfc-staff-${suffix}@example.com', 'キャンセルされスタッフ', true, now(), now()) returning id;`);
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role, "createdAt") values (gen_random_uuid()::text, '${staffId}', '${companyId}', 'STAFF', now());`);
  const relId = psql(
    `insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "proxyName", status, "createdAt") values (gen_random_uuid()::text, '${companyId}', '${companyId}', '規定ゴルフ倶楽部', 'ACTIVE', now()) returning id;`,
  );
  psql(
    `insert into "ClientCancelRule" (id, "companyId", "companyRelationshipId", "cancelPolicy", "cancelDeadlineDaysBefore", "cancelDeadlineTime", "cancelFeeAmount", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${relId}', 'FEE_AFTER_DEADLINE', 1, '17:00', 3000, now());`,
  );
  const day = (n) => psql(`select ((now() at time zone 'Asia/Tokyo')::date - ${n})::text;`);
  const dateA = day(1);
  const shiftA = psql(
    `insert into "Shift" (id, "companyId", "staffUserId", source, "companyRelationshipId", date, "startTime", "endTime", "taskName", status, "createdVia", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'CLIENT', '${relId}', '${dateA}', '07:00', '13:00', 'キャディ', 'CONFIRMED', 'ASSIGN', now()) returning id;`,
  );
  psql(
    `insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "approvalStatus", "computedMinutes", "submittedAt", "updatedAt") values (gen_random_uuid()::text, '${shiftA}', '${staffId}', 'CANCELLED_BY_EMPLOYER', 'PENDING', 0, now(), now());`,
  );

  // 業務報告の詳細から承認 → 続けて「これで合っていますか？」
  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=キャンセルされスタッフ");
  const panel = admin.locator("div.fixed.inset-0.z-30").last();
  await panel.getByText(dateA.slice(5)).first().click();
  const detail = admin.getByRole("dialog", { name: "業務報告の詳細" });
  await detail.getByRole("button", { name: "承認する" }).click();
  const feeModal = admin.getByTestId("transfer-fee-modal");
  await feeModal.waitFor({ timeout: 15000 });
  const question = await feeModal.getByTestId("fee-confirm-question").innerText();
  log("承認すると「キャンセル規定では 3,000円 です。これで合っていますか？」が出る", question.includes("3,000円") && question.includes("これで合っていますか"));
  log("確かめるまでは確認待ちのまま", psql(`select "feeReviewPending" from "ShiftCancellation" where "shiftId"='${shiftA}';`) === "t");

  // 確認前の請求書には入らない
  const month = dateA.slice(0, 7);
  const invoiceUrl = `http://localhost:3000/company/invoices?month=${month}&client=${relId}`;
  const pageB = await admin.context().newPage();
  await pageB.goto(invoiceUrl);
  await pageB.getByTestId("pending-cancellation-fees").waitFor({ timeout: 15000 });
  const invoiceId = psql(`select id from "Invoice" where "companyRelationshipId"='${relId}' limit 1;`);
  log("確かめる前は請求書にキャンセル料が入らず、「確認待ち」が出る", psql(`select count(*) from "InvoiceLine" where "invoiceId"='${invoiceId}' and "shiftId"='${shiftA}';`) === "0");

  // 「この金額でOK」
  await feeModal.getByRole("button", { name: "この金額でOK" }).click();
  await admin.waitForTimeout(1200);
  log("「この金額でOK」で確定する", psql(`select "feeReviewPending"||'|'||"feeAmount" from "ShiftCancellation" where "shiftId"='${shiftA}';`) === "false|3000");
  await pageB.reload();
  await pageB.waitForTimeout(1500);
  log("確かめた後は請求書にキャンセル料が入る", psql(`select amount from "InvoiceLine" where "invoiceId"='${invoiceId}' and "shiftId"='${shiftA}';`) === "3000");

  // オーダーの取り消しなどで確認待ちになっている分：請求書の画面で確かめる
  const dateB = day(2);
  const shiftB = psql(
    `insert into "Shift" (id, "companyId", "staffUserId", source, "companyRelationshipId", date, "startTime", "endTime", "taskName", status, "createdVia", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'CLIENT', '${relId}', '${dateB}', '07:00', '13:00', 'キャディ', 'CANCELLED', 'ASSIGN', now()) returning id;`,
  );
  psql(`insert into "ShiftCancellation" (id, "shiftId", "cancelledByCompanyId", source, "feeAmount", "feeReviewPending", "createdAt") values (gen_random_uuid()::text, '${shiftB}', '${companyId}', 'CLIENT_APP', 3000, true, now());`);
  if (dateB.slice(0, 7) === month) {
    await pageB.reload();
    const pending = pageB.getByTestId("pending-cancellation-fees");
    await pending.waitFor({ timeout: 15000 });
    log("確認待ちのキャンセル料は請求書に入らない", psql(`select count(*) from "InvoiceLine" where "invoiceId"='${invoiceId}' and "shiftId"='${shiftB}';`) === "0");
    await pending.getByRole("button", { name: "確認する" }).first().click();
    const modal2 = pageB.getByTestId("transfer-fee-modal");
    await modal2.waitFor();
    log("請求書の画面から確認できる（オーダーの取り消しの説明が出る）", (await modal2.innerText()).includes("オーダーを取り消しました"));
    await modal2.getByRole("button", { name: "この金額でOK" }).click();
    await pageB.waitForTimeout(2000);
    await pageB.reload();
    await pageB.waitForTimeout(1500);
    log("確かめると請求書に入る", psql(`select amount from "InvoiceLine" where "invoiceId"='${invoiceId}' and "shiftId"='${shiftB}';`) === "3000");
  } else {
    console.log("SKIP 月をまたぐ日なので、2件目の確認は省略");
  }

  console.log(process.exitCode ? "CANCEL FEE CONFIRM SMOKE TEST HAD FAILURES" : "CANCEL FEE CONFIRM SMOKE TEST PASSED");
} catch (err) {
  console.error("CANCEL FEE CONFIRM SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-cancel-fee-confirm-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
