import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";

// キャンセルになった勤務のスタッフへの支払い（キャンセル補償）：
// ・依頼主のキャンセル規定に「スタッフへの支払い」（払わない／同じ額／決まった金額／◯%）を設定できる
// ・キャンセル料の確認の画面に、規定から出るスタッフへの額が出て、直せる
// ・確認の画面を通らないキャンセル料（カレンダーで記録したもの等）は規定どおり
// ・キャンセル料0円でも、確認の画面で額を入れればスタッフに払える
// ・給料明細に「キャンセル補償」の行で入り、×で外して「明細に戻す」で戻せる。PDFにも載る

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

const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const admin = await (await browser.newContext()).newPage();
admin.on("dialog", (d) => d.accept());
const suffix = Date.now();

try {
  await admin.goto("http://localhost:3000/register");
  await admin.fill("#name", "補償担当");
  await admin.fill("#email", `csp-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", `キャンセル補償株式会社${suffix}`);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='キャンセル補償株式会社${suffix}';`);
  psql(`update "Company" set "agencyEnabled"=true where id='${companyId}';`);

  const staffId = psql(`insert into "User" (id, email, name, "isProxy", "createdAt", "updatedAt") values (gen_random_uuid()::text, 'csp-staff-${suffix}@example.com', '補償スタッフ', true, now(), now()) returning id;`);
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role, "createdAt") values (gen_random_uuid()::text, '${staffId}', '${companyId}', 'STAFF', now());`);
  const tpl = psql(
    `insert into "ContractTemplate" (id, "companyId", title, "employmentType", "workplaceType", "jobDescription", "scheduleType", "wageType", "wageAmount", "contractPeriodType", "contractStartDate", status, "updatedAt") values (gen_random_uuid()::text, '${companyId}', 'アルバイト契約', 'PART_TIME', 'INHOUSE', 'キャディ', 'SHIFT', 'DAILY', 11000, 'INDEFINITE', '2026-01-01', 'LOCKED', now()) returning id;`,
  );
  const contractId = psql(
    `insert into "StaffContract" (id, "templateId", "staffUserId", "wageAmountSnapshot", "contractStartDate", status, "consentedAt", "updatedAt") values (gen_random_uuid()::text, '${tpl}', '${staffId}', 11000, '2026-01-01', 'ACTIVE', now(), now()) returning id;`,
  );
  psql(`insert into "StaffContractWageVersion" (id, "staffContractId", "wageAmount", "effectiveFrom") values (gen_random_uuid()::text, '${contractId}', 11000, '2026-01-01');`);
  const relId = psql(
    `insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "proxyName", status, "createdAt") values (gen_random_uuid()::text, '${companyId}', '${companyId}', '補償ゴルフ倶楽部${suffix}', 'ACTIVE', now()) returning id;`,
  );
  psql(`insert into "StaffPlacement" (id, "staffUserId", "companyRelationshipId", active, "createdAt") values (gen_random_uuid()::text, '${staffId}', '${relId}', true, now());`);

  // --- 依頼主のキャンセル規定：前日17:00以降はキャンセル料3,000円、スタッフにはその50% ---
  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=依頼主一覧");
  await admin.waitForTimeout(300);
  await admin.click(`text=補償ゴルフ倶楽部${suffix}`);
  const clientPanel = admin.locator("div.fixed.inset-0.z-30").last();
  await clientPanel.getByRole("button", { name: "単価", exact: true }).click();
  await clientPanel.getByRole("button", { name: "共通の規定を設定" }).click();
  const ruleModal = admin.locator("div.fixed.inset-0.z-40").last();
  await ruleModal.locator("select").first().selectOption("FEE_AFTER_DEADLINE");
  await ruleModal.locator('input[type="time"]').fill("17:00");
  await ruleModal.locator('input[type="number"]').nth(1).fill("3000");
  const payBox = ruleModal.getByTestId("cancel-staff-pay");
  await payBox.getByLabel("スタッフへの支払い").selectOption("PERCENT");
  await payBox.getByLabel("スタッフに払う割合").fill("50");
  await ruleModal.getByRole("button", { name: "保存" }).click();
  await admin.waitForTimeout(800);
  log(
    "キャンセル規定に「スタッフにキャンセル料の50%」を保存できる",
    psql(`select "cancelFeeAmount"||'|'||"cancelStaffPayMode"||'|'||"cancelStaffPayValue" from "ClientCancelRule" where "companyRelationshipId"='${relId}';`) === "3000|PERCENT|50",
  );
  log("規定の説明にスタッフへの支払いが出る", (await clientPanel.innerText()).includes("スタッフにキャンセル料の50%を払う"));

  const day = (n) => psql(`select ((now() at time zone 'Asia/Tokyo')::date - ${n})::text;`);
  const addShift = (date, status) =>
    psql(
      `insert into "Shift" (id, "companyId", "staffUserId", source, "companyRelationshipId", date, "startTime", "endTime", "taskName", status, "createdVia", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'CLIENT', '${relId}', '${date}', '07:00', '13:00', 'キャディ', '${status}', 'ASSIGN', now()) returning id;`,
    );
  const addCancelReport = (shiftId) =>
    psql(
      `insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "approvalStatus", "computedMinutes", "submittedAt", "updatedAt") values (gen_random_uuid()::text, '${shiftId}', '${staffId}', 'CANCELLED_BY_EMPLOYER', 'PENDING', 0, now(), now());`,
    );
  const dateA = day(1);
  const dateB = day(2);
  const dateC = day(3);
  const month = dateA.slice(0, 7);
  const shiftA = addShift(dateA, "CONFIRMED");
  addCancelReport(shiftA);
  const shiftC = addShift(dateC, "CONFIRMED");
  addCancelReport(shiftC);
  // B：カレンダーで依頼主都合として記録したキャンセル（確認の画面は通らない）
  const shiftB = addShift(dateB, "CANCELLED");
  psql(`insert into "ShiftCancellation" (id, "shiftId", "cancelledByCompanyId", source, "feeAmount", "createdAt") values (gen_random_uuid()::text, '${shiftB}', '${companyId}', 'CLIENT_REPORTED', 3000, now());`);

  // --- A：承認 → 確認の画面にスタッフへの額（1,500円）が出る →「この金額でOK」 ---
  const approve = async (date) => {
    await admin.goto("http://localhost:3000/company/roster");
    await admin.click("text=補償スタッフ");
    const panel = admin.locator("div.fixed.inset-0.z-30").last();
    await panel.getByText(date.slice(5)).first().click();
    const detail = admin.getByRole("dialog", { name: "業務報告の詳細" });
    await detail.getByRole("button", { name: "承認する" }).click();
    const modal = admin.getByTestId("transfer-fee-modal");
    await modal.waitFor({ timeout: 15000 });
    return modal;
  };
  let modal = await approve(dateA);
  const payInput = modal.getByTestId("staff-pay-input");
  log("確認の画面に、規定から出るスタッフへの額（1,500円）が出る", (await payInput.inputValue()) === "1500" && (await modal.innerText()).includes("補償スタッフさんへのキャンセル補償"));
  await modal.getByTestId("transfer-fee-input").fill("4000");
  log("キャンセル料を変えると、スタッフへの額も規定どおり変わる（4,000円の50%）", (await payInput.inputValue()) === "2000");
  await modal.getByTestId("transfer-fee-input").fill("3000");
  await modal.getByRole("button", { name: "この金額でOK" }).click();
  await admin.waitForTimeout(1200);
  log("「この金額でOK」で、キャンセル料とスタッフへの額が決まる", psql(`select "feeAmount"||'|'||"staffPayAmount" from "ShiftCancellation" where "shiftId"='${shiftA}';`) === "3000|1500");

  // --- C：キャンセル料なし、でもスタッフには2,000円払う ---
  modal = await approve(dateC);
  await modal.getByTestId("staff-pay-input").fill("2000");
  await modal.getByRole("button", { name: "キャンセル料なし" }).click();
  await admin.waitForTimeout(1200);
  log("キャンセル料0円でも、スタッフへの額を入れて記録できる", psql(`select "feeAmount"||'|'||"staffPayAmount" from "ShiftCancellation" where "shiftId"='${shiftC}';`) === "0|2000");

  // --- 給料明細 ---
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}&staff=${staffId}`);
  await admin.locator("tr[data-kind=CANCEL_PAY]").first().waitFor({ timeout: 15000 });
  const lines = () =>
    psql(
      `select string_agg(substr(l.description,1,10)||':'||l.amount, ',' order by l.description) from "SalarySlipLine" l join "SalarySlip" s on s.id=l."salarySlipId" where s."staffUserId"='${staffId}' and s."targetMonth"='${month}' and l.kind='CANCEL_PAY';`,
    );
  const expected = [`${dateC}:2000`, `${dateB}:1500`, `${dateA}:1500`].sort().join(",");
  log(`給料明細にキャンセル補償の行が入る（確認で決めた額・規定どおりの額・0円キャンセルで入れた額）`, lines() === expected);
  log("行に「キャンセル」の印が出る", (await admin.locator("tr[data-kind=CANCEL_PAY]").first().innerText()).includes("キャンセル補償"));

  // ×で外す → 外した一覧に出る → 戻す
  await admin.locator("tr[data-kind=CANCEL_PAY]", { hasText: dateB }).getByRole("button", { name: "✕" }).click();
  await admin.waitForTimeout(1200);
  await admin.reload();
  const excluded = admin.getByTestId("excluded-salary-shifts");
  await excluded.waitFor({ timeout: 15000 });
  await excluded.getByRole("button", { name: /×で外した勤務/ }).click();
  log("×で外せて、外した一覧に「キャンセル補償」で出る", !lines().includes(dateB) && (await excluded.innerText()).includes("キャンセル補償"));
  await excluded.getByRole("button", { name: "明細に戻す" }).first().click();
  await admin.waitForTimeout(1500);
  log("「明細に戻す」で戻る", lines() === expected);

  // PDF
  const slipId = psql(`select id from "SalarySlip" where "staffUserId"='${staffId}' and "targetMonth"='${month}';`);
  const res = await admin.request.get(`http://localhost:3000/api/salary-slips/${slipId}/pdf`);
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await res.body()) }).promise;
  const text = (await (await doc.getPage(1)).getTextContent()).items.map((it) => it.str).join("");
  log("給料明細のPDFにキャンセル補償が載る", text.includes("キャンセル補償"));

  console.log(process.exitCode ? "CANCEL STAFF PAY SMOKE TEST HAD FAILURES" : "CANCEL STAFF PAY SMOKE TEST PASSED");
} catch (err) {
  console.error("CANCEL STAFF PAY SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-cancel-staff-pay-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
