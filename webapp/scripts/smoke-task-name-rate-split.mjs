import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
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
const staffCtx = await browser.newContext();
const staff = await staffCtx.newPage();

const adminEmail = `taskrate-admin-${Date.now()}@example.com`;
const staffEmail = `taskrate-staff-${Date.now()}@example.com`;

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "分離検証管理者");
  await admin.fill("#email", adminEmail);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", "分離検証株式会社");
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='分離検証株式会社' order by "createdAt" desc limit 1;`);

  // client with no rates registered yet
  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=依頼主一覧");
  await admin.waitForTimeout(200);
  await admin.click("text=＋依頼主を追加");
  await admin.waitForTimeout(200);
  await admin.click("text=名前だけ登録する");
  await admin.fill('input[placeholder="名称を入力"]', "分離先");
  await admin.getByRole("button", { name: "作成", exact: true }).click();
  await admin.waitForTimeout(600);
  const relId = psql(`select id from "CompanyRelationship" where "ownerCompanyId"='${companyId}' order by "createdAt" desc limit 1;`);

  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=＋スタッフを追加");
  await admin.click("text=招待URLを送る");
  await admin.getByRole("button", { name: "招待URLを発行する" }).click();
  await admin.waitForSelector('input[readonly]');
  const inviteUrl = await admin.locator('input[readonly]').inputValue();
  await staff.goto(inviteUrl);
  await staff.click("text=アカウントを作成して参加する");
  await fillPersonName(staff, "分離スタッフ");
  await staff.fill("#email", staffEmail);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(400);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(new RegExp("/invite/"));
  await staff.click("text=参加する");
  await staff.waitForURL("http://localhost:3000/staff");
  const staffUserId = psql(`select id from "User" where email='${staffEmail}';`);

  // --- ① shift-creation task step: no rate inputs at all ---
  await admin.goto("http://localhost:3000/company/calendar");
  await admin.locator("button", { hasText: "＋" }).last().click();
  await admin.getByText("シフトを作成").click();
  const modal = admin.locator("div.fixed.inset-0.z-20").last();
  await modal.getByRole("button", { name: "分離先" }).click();
  await admin.waitForTimeout(200);
  let bodyText = await modal.textContent();
  log("task step reached with 0 registered task names", bodyText.includes("業務内容を選択"));

  await modal.getByRole("button", { name: /新しい業務内容を追加する/ }).click();
  const taskFormHtml = await modal.innerHTML();
  log("inline add-task form has NO wage-type select", !taskFormHtml.includes("時給</option>"));
  log("inline add-task form has NO amount number input", (await modal.locator('input[type=number]').count()) === 0);

  await modal.locator('input[placeholder*="業務内容"]').fill("キャディ業務");
  await modal.getByRole("button", { name: "この業務内容を追加して次へ" }).click();
  await admin.waitForTimeout(500);
  bodyText = await modal.textContent();
  log("advanced to staff step after task-name-only add", bodyText.includes("スタッフを選択"));

  const placementRateId = psql(`select id from "CompanyPlacementRate" where "taskName"='キャディ業務' and "companyRelationshipId"='${relId}';`);
  const versionCountBefore = psql(`select count(*) from "CompanyPlacementRateVersion" where "placementRateId"='${placementRateId}';`);
  log("CompanyPlacementRate row created with taskName only, 0 versions (no rate)", Boolean(placementRateId) && versionCountBefore === "0");

  await modal.getByRole("button", { name: "分離スタッフ" }).click();
  await modal.getByRole("button", { name: "次へ" }).click();
  await admin.waitForTimeout(300);
  bodyText = await modal.textContent();
  log("confirm screen shows task name only, no wage info", bodyText.includes("キャディ業務") && !bodyText.includes("時給") && !bodyText.includes("日給"));
  await modal.getByRole("button", { name: /件のシフトを作成/ }).click();
  await admin.waitForTimeout(800);

  const shiftId = psql(`select id from "Shift" where "staffUserId"='${staffUserId}' order by "createdAt" desc limit 1;`);
  const shiftTaskName = psql(`select "taskName" from "Shift" where id='${shiftId}';`);
  log("shift stores taskName as plain string (no rate link)", shiftTaskName === "キャディ業務");

  // --- ②(b) invoicing: no rate set yet -> unresolved warning, no line ---
  psql(
    `insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "approvalStatus", "clockIn", "clockOut", "computedMinutes", "createdAt", "updatedAt")` +
      ` values (gen_random_uuid()::text, '${shiftId}', '${staffUserId}', 'WORKED', 'APPROVED', now() - interval '4 hours', now(), 240, now(), now());`,
  );
  psql(`update "Company" set "agencyEnabled" = true, "teeBalance" = 10 where id = '${companyId}';` +
    `insert into "TeeLedgerEntry" (id, "companyId", type, amount, "balanceAfter", "createdAt") values (gen_random_uuid()::text, '${companyId}', 'ADJUSTMENT', 10, 10, now());`);

  const thisMonth = new Date().toISOString().slice(0, 7);
  await admin.goto(`http://localhost:3000/company/invoices?month=${thisMonth}&client=${relId}`);
  await admin.waitForTimeout(500);
  bodyText = await admin.textContent("body");
  log("invoice page shows 単価が決まらない warning for the shift", bodyText.includes("単価が決まらず") && bodyText.includes("キャディ業務") && bodyText.includes("分離スタッフ"));
  // 「単価の一覧を開く」から、その依頼主の詳細（単価タブ）が開く
  await admin.getByRole("link", { name: /の単価の一覧を開く/ }).click();
  await admin.waitForURL(/\/company\/roster\?client=/);
  const ratePanel = admin.locator("div.fixed.inset-0.z-30").last();
  await ratePanel.getByTestId("client-rate-card").first().waitFor({ timeout: 15000 });
  log("「単価の一覧を開く」で名簿の依頼主の単価タブが開く", true);

  let lineCount = psql(`select count(*) from "InvoiceLine" il join "Invoice" i on i.id=il."invoiceId" where i."companyRelationshipId"='${relId}' and il."shiftId" is not null;`);
  log("no invoice line was auto-created while rate is unset", lineCount === "0");

  // now set the rate via 依頼主詳細＞単価タブ, on the SAME (already-registered,
  // unpriced) taskName -> should add a version to the same parent row, not
  // create a duplicate.
  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=依頼主一覧");
  await admin.waitForTimeout(200);
  await admin.click("text=分離先");
  await admin.waitForTimeout(300);
  const clientPanel = admin.locator("div.fixed.inset-0.z-30").last();
  await clientPanel.getByRole("button", { name: "単価", exact: true }).click();
  await clientPanel.getByRole("button", { name: "変更", exact: true }).click();
  // 単価を変更のモーダル（単価タブにはキャンセル規定の選択欄もあるので、モーダル内に絞る）
  await admin.locator("div.fixed.inset-0.z-40").last().locator("select").first().selectOption("DAILY");
  await admin.locator("div.fixed.inset-0.z-40").last().locator('input[placeholder="金額"]').fill("9000");
  await clientPanel.getByRole("button", { name: "保存" }).click();
  await admin.waitForTimeout(500);

  const updatedRateCount = psql(`select count(*) from "CompanyPlacementRate" where "taskName"='キャディ業務' and "companyRelationshipId"='${relId}';`);
  log("setting the rate updated the SAME row (no duplicate)", updatedRateCount === "1");
  const versions = JSON.parse(
    psql(`select json_agg(json_build_object('wageType',"wageType",'amount',amount)) from "CompanyPlacementRateVersion" where "placementRateId"='${placementRateId}';`),
  );
  log("exactly one version was added (edit=new version, not overwrite)", versions.length === 1);
  log("rate now set to DAILY/9000", versions[0].wageType === "DAILY" && Number(versions[0].amount) === 9000);

  // re-open invoice -> line should now auto-generate at the newly-set rate
  await admin.goto(`http://localhost:3000/company/invoices?month=${thisMonth}&client=${relId}`);
  await admin.waitForTimeout(500);
  bodyText = await admin.textContent("body");
  log("unresolved warning is gone now that the rate is set", !bodyText.includes("単価が決まらず"));

  const line = JSON.parse(
    psql(`select json_agg(json_build_object('rate',rate,'hours',hours,'amount',amount))->0 from "InvoiceLine" il join "Invoice" i on i.id=il."invoiceId" where i."companyRelationshipId"='${relId}' and il."shiftId" is not null;`),
  );
  log("②(b) invoice line auto-generated at DAILY 9000円 (flat, not ×4h)", line && Number(line.rate) === 9000 && Number(line.hours) === 1 && Number(line.amount) === 9000);

  console.log(process.exitCode ? "TASK NAME/RATE SPLIT SMOKE TEST HAD FAILURES" : "TASK NAME/RATE SPLIT SMOKE TEST PASSED");
} catch (err) {
  console.error("TASK NAME/RATE SPLIT SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-task-rate-split-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
