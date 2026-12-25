import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 給料明細：
// ・「この月のキャンセル」を✕で外すと「×で外した勤務・キャンセル」に「（キャンセル）払わないことにした」で出て、「戻す」でまた出る
// ・PDFに載る行の順番を▲▼で変えられ、PDFもその順になる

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
  await fillPersonName(admin, "給与担当");
  await admin.fill("#email", `pcs-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", `給与並び株式会社${suffix}`);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='給与並び株式会社${suffix}';`);
  psql(`update "Company" set "agencyEnabled"=true where id='${companyId}';`);

  const staffId = psql(`insert into "User" (id, email, name, "isProxy", "createdAt", "updatedAt") values (gen_random_uuid()::text, 'pcs-staff-${suffix}@example.com', '並びスタッフ', true, now(), now()) returning id;`);
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role, "createdAt") values (gen_random_uuid()::text, '${staffId}', '${companyId}', 'STAFF', now());`);
  const tpl = psql(
    `insert into "ContractTemplate" (id, "companyId", title, "employmentType", "workplaceType", "jobDescription", "scheduleType", "wageType", "wageAmount", "contractPeriodType", "contractStartDate", status, "updatedAt") values (gen_random_uuid()::text, '${companyId}', 'アルバイト契約', 'PART_TIME', 'INHOUSE', 'キャディ', 'SHIFT', 'DAILY', 11000, 'INDEFINITE', '2026-01-01', 'LOCKED', now()) returning id;`,
  );
  const contractId = psql(
    `insert into "StaffContract" (id, "templateId", "staffUserId", "wageAmountSnapshot", "contractStartDate", status, "consentedAt", "updatedAt") values (gen_random_uuid()::text, '${tpl}', '${staffId}', 11000, '2026-01-01', 'ACTIVE', now(), now()) returning id;`,
  );
  psql(`insert into "StaffContractWageVersion" (id, "staffContractId", "wageAmount", "effectiveFrom") values (gen_random_uuid()::text, '${contractId}', 11000, '2026-01-01');`);
  const addRel = (name) =>
    psql(`insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "proxyName", status, "createdAt") values (gen_random_uuid()::text, '${companyId}', '${companyId}', '${name}', 'ACTIVE', now()) returning id;`);
  const relA = addRel(`あ倶楽部${suffix}`);
  const relB = addRel(`い倶楽部${suffix}`);
  const addShift = (date, rel) =>
    psql(
      `insert into "Shift" (id, "companyId", "staffUserId", source, "companyRelationshipId", date, "startTime", "endTime", "taskName", status, "createdVia", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'CLIENT', '${rel}', '${date}', '07:00', '13:00', 'キャディ', 'CONFIRMED', 'ASSIGN', now()) returning id;`,
    );
  const today = psql(`select ((now() at time zone 'Asia/Tokyo')::date)::text;`);
  const month = today.slice(0, 7);
  for (const rel of [relA, relB]) {
    const s = addShift(today, rel);
    psql(
      `insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "approvalStatus", "clockIn", "clockOut", "computedMinutes", "submittedAt", "updatedAt") values (gen_random_uuid()::text, '${s}', '${staffId}', 'WORKED', 'APPROVED', '${today}T07:00:00+09:00', '${today}T13:00:00+09:00', 360, now(), now());`,
    );
  }
  const shiftC = addShift(today, relA);
  psql(`update "Shift" set status='CANCELLED' where id='${shiftC}';`);
  psql(`insert into "ShiftCancellation" (id, "shiftId", "cancelledByCompanyId", source, "feeAmount", note, "createdAt") values (gen_random_uuid()::text, '${shiftC}', '${companyId}', 'CLIENT_REPORTED', 0, '雨', now());`);

  // 依頼主への請求書で✕（請求しない）にする
  await admin.goto(`http://localhost:3000/company/invoices?month=${month}&client=${relA}`);
  await admin.getByTestId("month-cancellations").waitFor({ timeout: 15000 });
  await admin.getByTestId("month-cancellation-skip").first().click();
  await admin.waitForTimeout(1500);

  const url = `http://localhost:3000/company/payroll?month=${month}&staff=${staffId}`;
  await admin.goto(url);
  const list = admin.getByTestId("month-cancellations");
  await list.waitFor({ timeout: 15000 });
  const hint = await list.getByTestId("month-cancellation-row").first().innerText();
  log("請求書で請求しないことにしたキャンセルは、給料明細にもそう出る（請求金額は出ない）", hint.includes("依頼主には請求しないことにしました") && !hint.includes("請求したキャンセル料"));

  // スマホの幅：✕は行の右上に固定
  await admin.setViewportSize({ width: 375, height: 800 });
  const pos = await list.getByTestId("month-cancellation-row").first().evaluate((row) => {
    const r = row.getBoundingClientRect();
    const b = row.querySelector("[data-testid=month-cancellation-skip]").getBoundingClientRect();
    return { right: r.right - b.right, top: b.top - r.top };
  });
  log("スマホでも✕は行の右上にある", pos.right >= 0 && pos.right < 16 && pos.top >= 0 && pos.top < 16);
  await admin.setViewportSize({ width: 1280, height: 800 });
  log("給料明細の「この月のキャンセル」に✕がある", (await list.getByTestId("month-cancellation-skip").count()) === 1);
  await list.getByTestId("month-cancellation-skip").click();
  await admin.waitForTimeout(1500);
  await admin.reload();
  await admin.getByTestId("excluded-salary-shifts").waitFor({ timeout: 15000 });
  log("✕で外すと「この月のキャンセル」から消える", (await admin.getByTestId("month-cancellations").count()) === 0);
  const ex = admin.getByTestId("excluded-salary-shifts");
  await ex.getByRole("button", { name: /×で外した勤務・キャンセル/ }).click();
  const xrow = ex.getByTestId("excluded-salary-shift-row").filter({ hasText: "払わないことにした" });
  log("「×で外した勤務・キャンセル」に「（キャンセル）払わないことにした」で出る", (await xrow.count()) === 1);
  await xrow.getByRole("button", { name: "戻す" }).click();
  await admin.waitForTimeout(1500);
  await admin.reload();
  await admin.getByTestId("month-cancellations").waitFor({ timeout: 15000 });
  log("「戻す」で「この月のキャンセル」に戻る", (await admin.getByTestId("month-cancellation-row").count()) === 1);

  // 1件ずつの時は▲▼を出さない
  await admin.getByRole("radio", { name: "1件ずつ" }).click();
  await admin.waitForTimeout(1500);
  log("「1件ずつ」の時は内訳が1件ずつの表になり、▲▼は出ない", (await admin.getByTestId("salary-line-groups").count()) === 0 && (await admin.locator("tr[data-kind=SHIFT]").count()) === 2);
  await admin.getByRole("radio", { name: "まとめる" }).click();
  await admin.waitForTimeout(1500);

  // まとめる時は▲▼で並べ替え
  const order = admin.getByTestId("salary-line-groups");
  await order.waitFor({ timeout: 15000 });
  log("「まとめる」の時は内訳がまとめた行になり、1件ずつの表は別に残らない", (await admin.locator("tr[data-kind=SHIFT]").count()) === 0);
  const labels = async () => order.getByTestId("salary-line-group-label").allInnerTexts();
  const before = await labels();
  log("まとめた行が2行出る", before.length === 2);
  // ▽で開くと、中の勤務を1件ずつ直せる
  await order.getByTestId("salary-line-group").first().getByRole("button", { name: /1件ずつ/ }).click();
  log("▽で開くと中の勤務が出て、時間・単価を直せる", (await order.locator("tr[data-kind=SHIFT] input[type=number]").count()) === 2);
  await order.getByTestId("salary-line-group").nth(1).getByRole("button", { name: "上へ" }).click();
  await admin.waitForTimeout(1500);
  await admin.reload();
  await order.waitFor({ timeout: 15000 });
  const after = await labels();
  log("▲で入れ替わり、開き直しても残る", after[0] === before[1] && after[1] === before[0]);
  const slipId = psql(`select id from "SalarySlip" where "staffUserId"='${staffId}' and "targetMonth"='${month}';`);
  const res = await admin.request.get(`http://localhost:3000/api/salary-slips/${slipId}/pdf`);
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await res.body()) }).promise;
  let text = "";
  for (let i = 1; i <= doc.numPages; i++) text += (await (await doc.getPage(i)).getTextContent()).items.map((it) => it.str).join("") + "\n";
  const nameOf = (l) => (l.includes("あ倶楽部") ? "あ倶楽部" : "い倶楽部");
  log("PDFも並べ替えた順になる", text.indexOf(nameOf(after[0])) >= 0 && text.indexOf(nameOf(after[0])) < text.indexOf(nameOf(after[1])));

  console.log(process.exitCode ? "PAYROLL CANCEL SKIP/ORDER SMOKE TEST HAD FAILURES" : "PAYROLL CANCEL SKIP/ORDER SMOKE TEST PASSED");
} catch (err) {
  console.error("PAYROLL CANCEL SKIP/ORDER SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-payroll-cancel-skip-order-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
