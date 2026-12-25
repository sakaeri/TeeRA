import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { addStaffRateViaForm } from "./_lib/staffRateForm.mjs";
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

// アプリの「今日」はJST基準（新しい単価のeffectiveFromはtodayJst()が
// デフォルト）だが、PostgresのCURRENT_DATEはUTC基準。両者がずれる時間帯に
// このテストがcurrent_dateでシフトを作ると、effectiveFrom（JST今日）が
// シフト日付（UTC今日）より後になり、resolveRateVersionが単価を見つけ
// られず基本給にフォールバックしてしまう。シフト日付もJST今日に合わせる。
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const todayJstStr = new Date(Date.now() + JST_OFFSET_MS).toISOString().slice(0, 10);

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const admin = await (await browser.newContext()).newPage();
const staff = await (await browser.newContext()).newPage();

const adminEmail = `wrtask-admin-${Date.now()}@example.com`;
const staffEmail = `wrtask-staff-${Date.now()}@example.com`;

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "業務内容確定管理者");
  await admin.fill("#email", adminEmail);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", "業務内容確定株式会社");
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='業務内容確定株式会社' order by "createdAt" desc limit 1;`);

  // invite + register staff
  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=＋スタッフを追加");
  await admin.click("text=本アカウントを招待");
  await admin.getByRole("button", { name: "招待URLを発行する" }).click();
  await admin.waitForSelector("input[readonly]");
  const inviteUrl = await admin.locator("input[readonly]").inputValue();
  await staff.goto(inviteUrl);
  await staff.click("text=アカウントを作成して参加する");
  await fillPersonName(staff, "確定花子");
  await staff.fill("#email", staffEmail);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(400);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(new RegExp("/invite/"));
  await staff.click("text=参加する");
  await staff.waitForURL("http://localhost:3000/staff");
  const staffUserId = psql(`select id from "User" where email='${staffEmail}';`);

  // base HOURLY 1000円 contract
  await admin.goto("http://localhost:3000/company/settings?tab=contracts");
  await admin.getByRole("button", { name: "＋テンプレートを作成" }).click();
  await admin.getByText("業務内容", { exact: true }).locator("xpath=..").locator("input").fill("基本業務");
  await admin.getByText("賃金", { exact: true }).locator("xpath=..").locator("select").selectOption("HOURLY");
  await admin.getByText("賃金", { exact: true }).locator("xpath=..").locator("input[type=number]").fill("1000");
  await admin.getByRole("button", { name: "テンプレートを生成" }).click();
  await admin.waitForTimeout(600);

  // スタッフの自由選択は廃止済み — 直接ACTIVEな契約として投入する
  const baseTemplateId = psql(`select id from "ContractTemplate" where "companyId"='${companyId}' order by "createdAt" desc limit 1;`);
  const baseWageAmount = psql(`select "wageAmount" from "ContractTemplate" where id='${baseTemplateId}';`);
  // 契約開始日はテンプレートの日付（todayJst()由来）に合わせず確実に過去日に
  // する — JSTとUTCの「今日」がずれる時間帯にシフト日付が契約開始日より
  // 前と誤判定されるのを避けるため。
  const baseStaffContractId = psql(
    `with ins as (insert into "StaffContract" (id, "templateId", "staffUserId", "wageAmountSnapshot", "contractStartDate", status, "consentedAt", "createdAt", "updatedAt") ` +
      `values (gen_random_uuid()::text, '${baseTemplateId}', '${staffUserId}', ${baseWageAmount}, current_date - interval '7 day', 'ACTIVE', now(), now(), now()) returning id) select id from ins;`,
  );
  psql(
    `insert into "StaffContractWageVersion" (id, "staffContractId", "wageAmount", "effectiveFrom", "createdAt") ` +
      `values (gen_random_uuid()::text, '${baseStaffContractId}', ${baseWageAmount}, current_date - interval '7 day', now());`,
  );
  psql(`update "ContractTemplate" set status='LOCKED' where id='${baseTemplateId}';`);

  // staff-specific rate: キャディ業務 DAILY 9000円
  await admin.goto("http://localhost:3000/company/roster");
  await admin.locator("tbody tr", { hasText: "確定花子" }).click();
  await admin.waitForTimeout(300);
  const panel = admin.locator("div.fixed.inset-0.z-30").last();
  await panel.getByRole("button", { name: "業務内容単価" }).click();
  await addStaffRateViaForm(admin, panel, psql, { companyId, task: "キャディ業務", wageType: "DAILY", amount: 9000 });
  await panel.click("text=閉じる");
  await admin.waitForTimeout(200);

  // shift created WITHOUT a taskName (自社/社内 shift — never gets one at creation time)
  const shiftId = psql(
    `with ins as (insert into "Shift" (id, "companyId", "staffUserId", source, "taskName", date, "startTime", "endTime", "isAllDay", "isUndecided", status, "createdVia", "createdAt", "updatedAt") ` +
      `values (gen_random_uuid()::text, '${companyId}', '${staffUserId}', 'INHOUSE', null, '${todayJstStr}'::date, '09:00', '17:00', false, false, 'CONFIRMED', 'ASSIGN', now(), now()) returning id) select id from ins;`,
  );

  await staff.goto("http://localhost:3000/staff/timecard");
  await staff.waitForTimeout(400);
  await staff.getByRole("button", { name: "勤務開始" }).click();
  await staff.waitForTimeout(200);
  // backdate clockIn by 8h so computedMinutes on clockOut reflects real worked hours
  psql(`update "WorkReport" set "clockIn" = now() - interval '8 hours' where "shiftId"='${shiftId}';`);
  await staff.reload();
  await staff.waitForTimeout(400);
  // 勤務中に業務内容を選んでおき、「勤務終了」で退勤と同時に提出する
  const beforeReport = psql(`select "taskName" from "WorkReport" where "shiftId"='${shiftId}';`);
  const taskNameLabel = staff.locator("label", { hasText: "業務内容" });
  log("勤務中の画面に業務内容の選択欄が表示される", (await taskNameLabel.count()) > 0);

  // pick "キャディ業務" from the picker (already known company-wide from the rate registration above)
  const picker = taskNameLabel.locator("select");
  const hasPicker = (await picker.count()) > 0;
  log("既存の業務名がピッカーとして表示される", hasPicker);
  if (hasPicker) {
    log("業務内容が1つだけの勤務先は、最初から選ばれている", (await picker.inputValue()) === "キャディ業務");
    // 未選択にすると「業務内容を選んでください」が出て、勤務終了（提出）を押せない
    await picker.selectOption("");
    log(
      "業務内容を選ばないと提出できない",
      (await staff.getByText("業務内容を選んでください。").count()) > 0 && (await staff.getByRole("button", { name: /勤務終了/ }).last().isDisabled()),
    );
    await picker.selectOption({ label: "キャディ業務" });
  }
  await staff.getByRole("button", { name: "勤務終了" }).click();
  await staff.getByText("業務報告を提出しました").first().waitFor({ timeout: 15000 });

  const reportTaskName = psql(`select "taskName" from "WorkReport" where "shiftId"='${shiftId}';`);
  log("WorkReport.taskNameに選び直した業務内容が保存される", reportTaskName === "キャディ業務");

  const shiftTaskName = psql(`select coalesce("taskName", '') from "Shift" where id='${shiftId}';`);
  log("Shift.taskName自体は変更されない（予定は予定のまま）", shiftTaskName === "");

  // approve
  await admin.goto("http://localhost:3000/company/settings?tab=workreports");
  await admin.waitForTimeout(400);
  let bodyText = await admin.textContent("body");
  log("承認画面に選び直した業務内容（キャディ業務）が表示される", bodyText.includes("キャディ業務"));
  await admin.getByRole("button", { name: "承認する" }).click();
  await admin.waitForTimeout(500);

  // payroll should now resolve using WorkReport.taskName (9000円 DAILY), NOT the base 1000円/h contract
  const thisMonth = todayJstStr.slice(0, 7);
  await admin.goto(`http://localhost:3000/company/payroll?month=${thisMonth}&staff=${staffUserId}`);
  await admin.waitForTimeout(600);

  const rawLine = psql(
    `select json_agg(json_build_object('rate', rate, 'amount', amount, 'hours', hours))->0 from "SalarySlipLine" ssl join "SalarySlip" ss on ss.id=ssl."salarySlipId" where ss."staffUserId"='${staffUserId}' and ssl."shiftId"='${shiftId}';`,
  );
  const line = rawLine ? JSON.parse(rawLine) : null;
  log(
    "自社シフトでも業務報告で選んだ業務内容（キャディ業務・日給9000円）が給与計算に反映される",
    line && Number(line.rate) === 9000 && Number(line.amount) === 9000,
  );

  // --- scenario 2: a genuinely NEW task name typed at report time for a
  // CLIENT-workplace shift should get registered (unpriced) into BOTH
  // StaffTaskRate and CompanyPlacementRate, so it shows up as a pickable
  // candidate later instead of being invisible/unmatchable forever.
  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=依頼主一覧");
  await admin.waitForTimeout(200);
  await admin.click("text=＋依頼主を追加");
  await admin.waitForTimeout(200);
  await admin.click("text=仮アカウントを作成");
  await admin.fill('input[placeholder="名称を入力"]', "新規業務先");
  await admin.getByRole("button", { name: "作成", exact: true }).click();
  await admin.waitForTimeout(600);
  const relId = psql(
    `select cr.id from "CompanyRelationship" cr join "Company" c on c."id"=cr."ownerCompanyId" where c.id='${companyId}' and cr."proxyName"='新規業務先';`,
  );

  // dated yesterday (not today, unlike shift1) so ordering on the timecard
  // list (orderBy date desc) is deterministic — shift2 always sorts last.
  const shift2Id = psql(
    `with ins as (insert into "Shift" (id, "companyId", "staffUserId", source, "companyRelationshipId", "taskName", date, "startTime", "endTime", "isAllDay", "isUndecided", status, "createdVia", "createdAt", "updatedAt") ` +
      `values (gen_random_uuid()::text, '${companyId}', '${staffUserId}', 'CLIENT', '${relId}', null, '${todayJstStr}'::date - interval '1 day', '09:00', '17:00', false, false, 'CONFIRMED', 'ASSIGN', now(), now()) returning id) select id from ins;`,
  );
  psql(
    `insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "clockIn", "clockOut", "computedMinutes", "createdAt", "updatedAt") ` +
      `values (gen_random_uuid()::text, '${shift2Id}', '${staffUserId}', 'WORKED', now() - interval '8 hours', now(), 480, now(), now());`,
  );

  await staff.goto("http://localhost:3000/staff/timecard");
  await staff.waitForTimeout(400);
  const taskNameLabel2 = staff.locator("label", { hasText: "業務内容" }).last();
  // 業務内容が1つも無い勤務先なので、最初から「新しい業務内容」の入力欄が開いている
  log("業務内容が無い勤務先では最初から入力欄が開いている", (await taskNameLabel2.locator("select").count()) === 0);
  await taskNameLabel2.locator('input[placeholder*="業務内容"]').fill("受付業務");
  await staff.getByRole("button", { name: "業務報告を提出する" }).last().click();
  await staff.waitForTimeout(500);

  const staffTaskRateCount = psql(
    `select count(*) from "StaffTaskRate" where "companyId"='${companyId}' and "staffUserId"='${staffUserId}' and "taskName"='受付業務' and "companyRelationshipId"='${relId}';`,
  );
  log("新規入力した業務内容が未登録のStaffTaskRateとして自動登録される", staffTaskRateCount === "1");

  const placementRateCount = psql(
    `select count(*) from "CompanyPlacementRate" where "companyId"='${companyId}' and "companyRelationshipId"='${relId}' and "taskName"='受付業務';`,
  );
  log("同じ業務内容が依頼主の単価表（CompanyPlacementRate）にも未登録として自動登録される", placementRateCount === "1");

  // still unpriced -> now visible as a pickable candidate for THIS staff (not silently unmatchable)
  await admin.goto("http://localhost:3000/company/roster");
  await admin.locator("tbody tr", { hasText: "確定花子" }).click();
  await admin.waitForTimeout(300);
  const panel2 = admin.locator("div.fixed.inset-0.z-30").last();
  await panel2.getByRole("button", { name: "業務内容単価" }).click();
  // 単価の入っていない行は「▼ 単価が決まっていない業務内容（◯件）」にたたまれている
  await panel2.getByTestId("unpriced-rates").getByRole("button", { name: /単価が決まっていない業務内容/ }).click();
  const panelText2 = await panel2.textContent();
  log("スタッフ詳細の単価タブに「受付業務」が単価の入っていない業務内容として出る", panelText2.includes("受付業務") && panelText2.includes("単価が決まっていない業務内容"));

  console.log(process.exitCode ? "WORKREPORT TASK NAME SMOKE TEST HAD FAILURES" : "WORKREPORT TASK NAME SMOKE TEST PASSED");
} catch (err) {
  console.error("WORKREPORT TASK NAME SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-workreport-taskname-admin-failure.png" });
  await staff.screenshot({ path: "/tmp/smoke-workreport-taskname-staff-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
