import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 給料から引くもの（従業員食堂の利用など）：
// ・設定＞手当で「給料から引く」を選んで作れる（「依頼主の請求書からも引く」は選んだ時だけ）
// ・勤務に付けた回数だけ、給料明細の控除に「食堂利用 2回 × 400円」で入る（勤務内訳には入らない）
// ・PDFの控除にも回数×金額で載る
// ・「依頼主の請求書からも引く」にしたもの（弁当）だけ、依頼主の請求書にマイナスの行で入り、まとめると「弁当 2回 × −300円」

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
  await admin.fill("#email", `ded-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", `食堂控除株式会社${suffix}`);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='食堂控除株式会社${suffix}';`);
  psql(`update "Company" set "agencyEnabled"=true where id='${companyId}';`);

  const staffId = psql(`insert into "User" (id, email, name, "isProxy", "createdAt", "updatedAt") values (gen_random_uuid()::text, 'ded-staff-${suffix}@example.com', '食堂スタッフ', true, now(), now()) returning id;`);
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role, "createdAt") values (gen_random_uuid()::text, '${staffId}', '${companyId}', 'STAFF', now());`);
  const tpl = psql(
    `insert into "ContractTemplate" (id, "companyId", title, "employmentType", "workplaceType", "jobDescription", "scheduleType", "wageType", "wageAmount", "contractPeriodType", "contractStartDate", status, "updatedAt") values (gen_random_uuid()::text, '${companyId}', 'アルバイト契約', 'PART_TIME', 'INHOUSE', 'キャディ', 'SHIFT', 'DAILY', 11000, 'INDEFINITE', '2026-01-01', 'LOCKED', now()) returning id;`,
  );
  const contractId = psql(
    `insert into "StaffContract" (id, "templateId", "staffUserId", "wageAmountSnapshot", "contractStartDate", status, "consentedAt", "updatedAt") values (gen_random_uuid()::text, '${tpl}', '${staffId}', 11000, '2026-01-01', 'ACTIVE', now(), now()) returning id;`,
  );
  psql(`insert into "StaffContractWageVersion" (id, "staffContractId", "wageAmount", "effectiveFrom") values (gen_random_uuid()::text, '${contractId}', 11000, '2026-01-01');`);
  const relId = psql(`insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "proxyName", status, "createdAt") values (gen_random_uuid()::text, '${companyId}', '${companyId}', '食堂倶楽部${suffix}', 'ACTIVE', now()) returning id;`);

  // --- 設定で「食堂利用」（給料から引く・1回400円）を作る ---
  await admin.goto("http://localhost:3000/company/settings?tab=allowances");
  const settings = admin.getByTestId("allowances-settings");
  await settings.waitFor();
  const dialog = admin.getByRole("dialog", { name: "手当" });
  await settings.getByRole("button", { name: "＋追加" }).click();
  await dialog.getByRole("radio", { name: "給料から引く" }).click();
  log("給料から引くものには「依頼主にも請求する」ではなく「依頼主の請求書からも引く」が出る", (await dialog.getByText("依頼主にも請求する").count()) === 0 && (await dialog.getByLabel("依頼主の請求書からも引く").count()) === 1);
  await dialog.getByLabel("手当の名前", { exact: true }).fill("食堂利用");
  await dialog.getByLabel("1回の金額").fill("400");
  await dialog.getByRole("button", { name: "保存" }).click();
  await dialog.waitFor({ state: "detached" });
  await admin.waitForTimeout(500);
  const row = settings.getByTestId("allowance-row").filter({ hasText: "食堂利用" });
  log("一覧に「給料から引く」と出る", (await row.innerText()).includes("給料から引く"));
  const dedId = psql(`select id from "Allowance" where "companyId"='${companyId}' and name='食堂利用' and "isDeduction"=true and "billToClient"=false;`);
  log("給料から引くものとして保存される", dedId.length > 0);

  // 「弁当」（給料から1回300円・依頼主の請求書からも1回250円引く）
  await settings.getByRole("button", { name: "＋追加" }).click();
  await dialog.getByRole("radio", { name: "給料から引く" }).click();
  await dialog.getByLabel("手当の名前", { exact: true }).fill("弁当");
  await dialog.getByLabel("1回の金額").fill("300");
  await dialog.getByLabel("依頼主の請求書からも引く").check();
  await dialog.getByLabel("依頼主の請求書から引く金額").fill("250");
  await dialog.getByRole("button", { name: "保存" }).click();
  await dialog.waitFor({ state: "detached" });
  await admin.waitForTimeout(500);
  const bentoRow = settings.getByTestId("allowance-row").filter({ hasText: "弁当" });
  log("一覧に「依頼主の請求書からも1回250円引く」と出る", (await bentoRow.innerText()).includes("依頼主の請求書からも1回250円引く"));
  const bentoId = psql(`select id from "Allowance" where "companyId"='${companyId}' and name='弁当' and "isDeduction"=true and "billToClient"=true and "clientAmount"=250;`);
  log("依頼主の請求書からも引くものとして保存される", bentoId.length > 0);
  const rateId = psql(`insert into "CompanyPlacementRate" (id, "companyId", "companyRelationshipId", "taskName") values (gen_random_uuid()::text, '${companyId}', '${relId}', 'キャディ') returning id;`);
  psql(`insert into "CompanyPlacementRateVersion" (id, "placementRateId", "wageType", amount, "effectiveFrom", "createdAt") values (gen_random_uuid()::text, '${rateId}', 'DAILY', 15000, '2020-01-01', now());`);

  // --- 承認済みの勤務2件に付ける ---
  const today = psql(`select ((now() at time zone 'Asia/Tokyo')::date)::text;`);
  const month = today.slice(0, 7);
  for (let i = 0; i < 2; i++) {
    const s = psql(
      `insert into "Shift" (id, "companyId", "staffUserId", source, "companyRelationshipId", date, "startTime", "endTime", "taskName", status, "createdVia", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'CLIENT', '${relId}', '${today}', '07:00', '13:00', 'キャディ', 'CONFIRMED', 'ASSIGN', now()) returning id;`,
    );
    psql(
      `insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "approvalStatus", "clockIn", "clockOut", "computedMinutes", "submittedAt", "updatedAt") values (gen_random_uuid()::text, '${s}', '${staffId}', 'WORKED', 'APPROVED', '${today}T07:00:00+09:00', '${today}T13:00:00+09:00', 360, now(), now());`,
    );
    psql(`insert into "ShiftAllowance" (id, "shiftId", "allowanceId", amount) values (gen_random_uuid()::text, '${s}', '${dedId}', 400);`);
    psql(`insert into "ShiftAllowance" (id, "shiftId", "allowanceId", amount, "clientAmount") values (gen_random_uuid()::text, '${s}', '${bentoId}', 300, 250);`);
  }

  await admin.goto(`http://localhost:3000/company/payroll?month=${month}&staff=${staffId}`);
  const auto = admin.getByTestId("auto-deduction");
  await auto.first().waitFor({ timeout: 15000 });
  const autoText = (await auto.allInnerTexts()).join("\n");
  log("控除に「2回 × 400円（＝800円）」で入る", autoText.includes("2回 × 400円（＝800円）"));
  log("弁当も控除に「2回 × 300円（＝600円）」で入る", autoText.includes("2回 × 300円（＝600円）"));
  const slipId = psql(`select id from "SalarySlip" where "staffUserId"='${staffId}' and "targetMonth"='${month}';`);
  log("勤務内訳（支給）の行には入らない", psql(`select count(*) from "SalarySlipLine" where "salarySlipId"='${slipId}' and description like '%食堂利用%';`) === "0");
  const bodyText = await admin.locator("body").innerText();
  log("差引支給額は 22,000 − 800 − 600 = 20,600円", bodyText.includes("差引支給額 20,600円"));
  await admin.reload();
  await auto.first().waitFor({ timeout: 15000 });
  log("開き直しても二重に入らない", (await admin.getByTestId("auto-deduction").count()) === 2);

  const res = await admin.request.get(`http://localhost:3000/api/salary-slips/${slipId}/pdf`);
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await res.body()) }).promise;
  let text = "";
  for (let i = 1; i <= doc.numPages; i++) text += (await (await doc.getPage(i)).getTextContent()).items.map((it) => it.str).join("") + "\n";
  log("PDFの控除に「食堂利用（2回 × 400円）」と載る", text.replace(/\s/g, "").includes("食堂利用（2回×400円）"));

  // --- 依頼主への請求書：弁当だけマイナスの行で入る（食堂利用は入らない） ---
  await admin.goto(`http://localhost:3000/company/invoices?month=${month}&client=${relId}`);
  await admin.waitForTimeout(2500);
  const invoiceId = psql(`select id from "Invoice" where "companyRelationshipId"='${relId}' limit 1;`);
  const invoiceLines = psql(
    `select string_agg(regexp_replace(description, '^[0-9-]+ ', '')||':'||rate||':'||amount, ',' order by amount) from "InvoiceLine" where "invoiceId"='${invoiceId}';`,
  );
  log("請求書の行：弁当 −250円×2・勤務15,000円×2（食堂利用は入らない）", invoiceLines === "弁当:-250:-250,弁当:-250:-250,勤務（キャディ）:15000:15000,勤務（キャディ）:15000:15000");
  const invRes = await admin.request.get(`http://localhost:3000/api/invoices/${invoiceId}/pdf`);
  const invDoc = await pdfjs.getDocument({ data: new Uint8Array(await invRes.body()) }).promise;
  let invText = "";
  for (let i = 1; i <= invDoc.numPages; i++) invText += (await (await invDoc.getPage(i)).getTextContent()).items.map((it) => it.str).join("") + "\n";
  const flat = invText.replace(/\s/g, "");
  log("請求書PDF：弁当は2回 × −250円 ＝ −500円の1行", /弁当2-250円10%-500円/.test(flat));
  log("請求書PDF：小計は30,000 − 500 = 29,500円", flat.includes("29,500円"));

  // 翌月の明細には自動の控除を引き継がない
  const [y, m] = month.split("-").map(Number);
  const next = `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, "0")}`;
  await admin.goto(`http://localhost:3000/company/payroll?month=${next}&staff=${staffId}`);
  await admin.getByText("控除", { exact: true }).first().waitFor({ timeout: 15000 });
  log("翌月の明細には食堂利用を引き継がない", (await admin.getByTestId("auto-deduction").count()) === 0);

  console.log(process.exitCode ? "DEDUCTION SMOKE TEST HAD FAILURES" : "DEDUCTION SMOKE TEST PASSED");
} catch (err) {
  console.error("DEDUCTION SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-deduction-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
