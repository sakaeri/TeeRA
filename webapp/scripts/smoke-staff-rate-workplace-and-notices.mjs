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

const adminEmail = `koyama-admin-${Date.now()}@example.com`;
const staffEmail = `koyama-staff-${Date.now()}@example.com`;

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "古山検証管理者");
  await admin.fill("#email", adminEmail);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", "古山検証株式会社");
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='古山検証株式会社' order by "createdAt" desc limit 1;`);

  // two clients: A社, B社
  for (const name of ["A社", "B社"]) {
    await admin.goto("http://localhost:3000/company/roster");
    await admin.click("text=依頼主一覧");
    await admin.waitForTimeout(200);
    await admin.click("text=＋依頼主を追加");
    await admin.waitForTimeout(200);
    await admin.click("text=仮アカウントを作成");
    await admin.fill('input[placeholder="名称を入力"]', name);
    await admin.getByRole("button", { name: "作成", exact: true }).click();
    await admin.waitForTimeout(600);
  }
  const relAId = psql(`select cr.id from "CompanyRelationship" cr join "Company" c on c."id"=cr."ownerCompanyId" where c.id='${companyId}' and cr."proxyName"='A社';`);
  const relBId = psql(`select cr.id from "CompanyRelationship" cr join "Company" c on c."id"=cr."ownerCompanyId" where c.id='${companyId}' and cr."proxyName"='B社';`);
  log("A社・B社の取引先を作成", Boolean(relAId) && Boolean(relBId) && relAId !== relBId);

  // invite + register staff (古山さん)
  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=＋スタッフを追加");
  await admin.click("text=本アカウントを招待");
  await admin.getByRole("button", { name: "招待URLを発行する" }).click();
  await admin.waitForSelector('input[readonly]');
  const inviteUrl = await admin.locator('input[readonly]').inputValue();
  await staff.goto(inviteUrl);
  await staff.click("text=アカウントを作成して参加する");
  await fillPersonName(staff, "古山");
  await staff.fill("#email", staffEmail);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(400);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(new RegExp("/invite/"));
  await staff.click("text=参加する");
  await staff.waitForURL("http://localhost:3000/staff");
  const staffUserId = psql(`select id from "User" where email='${staffEmail}';`);

  // base HOURLY 1000円 contract (fallback baseline, should never be hit for these 3 tasks)
  await admin.goto("http://localhost:3000/company/settings?tab=contracts");
  await admin.getByRole("button", { name: "＋テンプレートを作成" }).click();
  await admin.getByText("業務内容", { exact: true }).locator("xpath=..").locator("input").fill("基本業務");
  await admin.getByText("賃金", { exact: true }).locator("xpath=..").locator("select").selectOption("HOURLY");
  await admin.getByText("賃金", { exact: true }).locator("xpath=..").locator("input[type=number]").fill("1000");
  await admin.getByRole("button", { name: "テンプレートを生成" }).click();
  await admin.waitForTimeout(600);

  // スタッフの自由選択は廃止済み — 直接ACTIVEな契約として投入する。契約
  // 開始日はテンプレートの日付（todayJst()由来）に合わせず確実に過去日に
  // する（JST/UTCの「今日」がずれる時間帯対策）。
  const baseTemplateId = psql(`select id from "ContractTemplate" where "companyId"='${companyId}' order by "createdAt" desc limit 1;`);
  const baseWageAmount = psql(`select "wageAmount" from "ContractTemplate" where id='${baseTemplateId}';`);
  const baseStaffContractId = psql(
    `with ins as (insert into "StaffContract" (id, "templateId", "staffUserId", "wageAmountSnapshot", "contractStartDate", status, "consentedAt", "createdAt", "updatedAt") ` +
      `values (gen_random_uuid()::text, '${baseTemplateId}', '${staffUserId}', ${baseWageAmount}, current_date - interval '7 day', 'ACTIVE', now(), now(), now()) returning id) select id from ins;`,
  );
  psql(
    `insert into "StaffContractWageVersion" (id, "staffContractId", "wageAmount", "effectiveFrom", "createdAt") ` +
      `values (gen_random_uuid()::text, '${baseStaffContractId}', ${baseWageAmount}, current_date - interval '7 day', now());`,
  );
  psql(`update "ContractTemplate" set status='LOCKED' where id='${baseTemplateId}';`);
  await staff.goto(`http://localhost:3000/staff/contracts/${companyId}`);
  await staff.waitForTimeout(600);

  // set: キャディ業務×A社=11000円/日, キャディ業務×B社=12000円/日, 作業×勤務先問わず=8000円/日
  await admin.goto("http://localhost:3000/company/roster");
  await admin.locator("tbody tr", { hasText: "古山" }).click();
  await admin.waitForTimeout(300);
  const panel = admin.locator("div.fixed.inset-0.z-30").last();
  await panel.getByRole("button", { name: "業務内容単価" }).click();

  // 業務内容の入力欄は、既に登録済みの業務名がある会社では選択式（既存の名前を
  // 選ぶ or ＋新しい業務内容を追加する）に切り替わる。まだ無ければ通常のテキスト
  // 入力のまま。
  async function fillTaskName(name) {
    const input = panel.locator('input[placeholder*="業務内容"]');
    if ((await input.count()) === 0) {
      const picker = panel.locator("select").first();
      const hasOption = (await picker.locator("option", { hasText: name }).count()) > 0;
      if (hasOption) {
        await picker.selectOption({ label: name });
        return;
      }
      await picker.selectOption({ label: "＋ 新しい業務内容を追加する" });
    }
    await panel.locator('input[placeholder*="業務内容"]').fill(name);
  }

  async function addRate(taskName, workplace, amount) {
    await addStaffRateViaForm(admin, panel, psql, { companyId, workplace, task: taskName, wageType: "DAILY", amount });
  }

  await addRate("キャディ業務", "A社", 11000);
  await addRate("キャディ業務", "B社", 12000);
  await addRate("作業", null, 8000);

  // 勤務先つきの単価を登録すると、その勤務先に自動で配属される（勤務先問わずは配属しない）
  const placed = (relId) => psql(`select count(*) from "StaffPlacement" where "staffUserId"='${staffUserId}' and "companyRelationshipId"='${relId}' and active;`);
  log("単価にA社を入れるとA社に配属される", placed(relAId) === "1");
  log("単価にB社を入れるとB社に配属される", placed(relBId) === "1");

  // 「業務内容を追加」は 勤務先 → その勤務先に登録されている業務内容だけ
  psql(`insert into "CompanyPlacementRate" (id, "companyId", "companyRelationshipId", "taskName") values (gen_random_uuid()::text, '${companyId}', '${relAId}', 'A社だけの業務');`);
  await panel.getByRole("button", { name: "＋業務内容を追加" }).click();
  const newModal = admin.locator("div.fixed.inset-0.z-40").last();
  log("最初は勤務先を選ぶところから（業務内容の欄はまだ出ない）", (await newModal.getByTestId("new-rate-task").count()) === 0);
  await newModal.getByTestId("new-rate-workplace").selectOption(relAId);
  await newModal.getByTestId("new-rate-task").waitFor();
  const aOptions = (await newModal.getByTestId("new-rate-task").locator("option").allInnerTexts()).filter((t) => t !== "業務内容を選択" && t !== "＋ 新しい業務内容");
  log(`A社を選ぶと、A社に登録されていて まだ単価の無い業務内容だけ出る（${aOptions.join("/")}）`, aOptions.join("/") === "A社だけの業務");
  await newModal.getByTestId("new-rate-workplace").selectOption(relBId);
  await newModal.getByTestId("new-rate-no-tasks").waitFor();
  log(
    "選べる業務内容が無い勤務先では、新しい業務内容を入れる欄が出る（入れるまで追加できない）",
    (await newModal.getByTestId("new-rate-task-input").count()) === 1 &&
      (await newModal.getByTestId("new-rate-no-tasks").innerText()).includes("この勤務先の業務内容にも追加されます") &&
      (await newModal.getByRole("button", { name: "追加", exact: true }).isDisabled()),
  );
  await newModal.getByRole("button", { name: "閉じる" }).click();

  const rateCount = psql(`select count(*) from "StaffTaskRate" where "staffUserId"='${staffUserId}';`);
  log("3件の業務内容単価が登録された（キャディ業務×2 + 作業×1）", rateCount === "3");

  let panelText = await panel.textContent();
  log("キャディ業務がA社・B社それぞれ表示される", panelText.includes("A社") && panelText.includes("B社"));
  log("作業は「社内」と表示される", panelText.includes("作業") && panelText.includes("社内"));
  await panel.click("text=閉じる");
  await admin.waitForTimeout(200);

  // shift #1: キャディ業務 at A社 -> 11000円 (flat, DAILY)
  const shiftA = psql(
    `with ins as (insert into "Shift" (id, "companyId", "staffUserId", source, "companyRelationshipId", "taskName", date, "startTime", "endTime", "isAllDay", "isUndecided", status, "createdVia", "createdAt", "updatedAt") ` +
      `values (gen_random_uuid()::text, '${companyId}', '${staffUserId}', 'CLIENT', '${relAId}', 'キャディ業務', '${todayJstStr}'::date, '09:00', '17:00', false, false, 'CONFIRMED', 'ASSIGN', now(), now()) returning id) select id from ins;`,
  );
  psql(`insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "approvalStatus", "clockIn", "clockOut", "computedMinutes", "createdAt", "updatedAt") values (gen_random_uuid()::text, '${shiftA}', '${staffUserId}', 'WORKED', 'APPROVED', now() - interval '8 hours', now(), 480, now(), now());`);

  // shift #2: キャディ業務 at B社 -> 12000円
  const shiftB = psql(
    `with ins as (insert into "Shift" (id, "companyId", "staffUserId", source, "companyRelationshipId", "taskName", date, "startTime", "endTime", "isAllDay", "isUndecided", status, "createdVia", "createdAt", "updatedAt") ` +
      `values (gen_random_uuid()::text, '${companyId}', '${staffUserId}', 'CLIENT', '${relBId}', 'キャディ業務', '${todayJstStr}'::date, '09:00', '17:00', false, false, 'CONFIRMED', 'ASSIGN', now(), now()) returning id) select id from ins;`,
  );
  psql(`insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "approvalStatus", "clockIn", "clockOut", "computedMinutes", "createdAt", "updatedAt") values (gen_random_uuid()::text, '${shiftB}', '${staffUserId}', 'WORKED', 'APPROVED', now() - interval '8 hours', now(), 480, now(), now());`);

  // shift #3: 作業 at A社 (A社の作業の単価は無い -> 社内の8000円は使わず、雇用契約の基本給で計算する)
  const shiftC = psql(
    `with ins as (insert into "Shift" (id, "companyId", "staffUserId", source, "companyRelationshipId", "taskName", date, "startTime", "endTime", "isAllDay", "isUndecided", status, "createdVia", "createdAt", "updatedAt") ` +
      `values (gen_random_uuid()::text, '${companyId}', '${staffUserId}', 'CLIENT', '${relAId}', '作業', '${todayJstStr}'::date, '09:00', '17:00', false, false, 'CONFIRMED', 'ASSIGN', now(), now()) returning id) select id from ins;`,
  );
  psql(`insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "approvalStatus", "clockIn", "clockOut", "computedMinutes", "createdAt", "updatedAt") values (gen_random_uuid()::text, '${shiftC}', '${staffUserId}', 'WORKED', 'APPROVED', now() - interval '8 hours', now(), 480, now(), now());`);

  const thisMonth = todayJstStr.slice(0, 7);
  await admin.goto(`http://localhost:3000/company/payroll?month=${thisMonth}&staff=${staffUserId}`);
  await admin.waitForTimeout(500);

  const lines = JSON.parse(
    psql(`select json_agg(json_build_object('shiftId', ssl."shiftId", 'rate', rate, 'amount', amount)) from "SalarySlipLine" ssl join "SalarySlip" ss on ss.id=ssl."salarySlipId" where ss."staffUserId"='${staffUserId}';`),
  ) ?? [];
  const lineA = lines.find((l) => l.shiftId === shiftA);
  const lineB = lines.find((l) => l.shiftId === shiftB);
  const lineC = lines.find((l) => l.shiftId === shiftC);

  log("キャディ業務@A社 = 11,000円", lineA && Number(lineA.rate) === 11000 && Number(lineA.amount) === 11000);
  log("キャディ業務@B社 = 12,000円（同じ業務内容名でも勤務先で単価が異なる）", lineB && Number(lineB.rate) === 12000 && Number(lineB.amount) === 12000);
  log("作業@A社 は社内の単価(8,000円)ではなく基本給で計算される（依頼主の現場はその依頼主の単価か基本給だけ）", lineC && Number(lineC.rate) === Number(baseWageAmount));

  // --- notices ---
  const noticeCount = psql(`select count(*) from "StaffNotice" where "staffUserId"='${staffUserId}';`);
  log("単価登録のたびにお知らせが3件作成された", noticeCount === "3");

  await staff.goto("http://localhost:3000/staff");
  await staff.waitForTimeout(500);
  // 今日付のシフトを複数登録したので「本日の出退勤」ポップアップが自動で
  // 開く — お知らせ欄の操作を試す前に閉じておく（本文のブレークテストとは
  // 無関係だが、同じページを共有しているため）。
  const shiftPopupClose = staff.getByRole("button", { name: "✕", exact: true });
  if ((await shiftPopupClose.count()) > 0) {
    await shiftPopupClose.click();
    await staff.waitForTimeout(300);
  }
  let staffBody = await staff.textContent("body");
  log("スタッフ画面トップに「お知らせ」欄が表示される", staffBody.includes("お知らせ"));
  log("お知らせにキャディ業務(A社)の内容が含まれる", staffBody.includes("キャディ業務") && staffBody.includes("A社") && staffBody.includes("11000円"));

  // お知らせを開くと既読になる（メニューの「お知らせ」から）
  await staff.getByRole("link", { name: /すべて見る/ }).click();
  await staff.waitForURL(/\/staff\/notices/);
  await staff.locator("main li button").first().click();
  await staff.waitForTimeout(800);
  const unreadAfterDismiss = psql(`select count(*) from "StaffNotice" where "staffUserId"='${staffUserId}' and "readAt" is null;`);
  log("お知らせを開くと既読になり未読件数が減る（DB上もreadAtが記録される）", unreadAfterDismiss === "2");

  // スタッフの単価で新しい業務内容（研修）を入れると、その勤務先の業務内容にも登録される
  await admin.goto("http://localhost:3000/company/roster");
  await admin.locator("tbody tr", { hasText: "古山" }).click();
  const panel3 = admin.locator("div.fixed.inset-0.z-30").last();
  await panel3.getByRole("button", { name: "業務内容単価", exact: true }).click();
  await panel3.getByRole("button", { name: "＋業務内容を追加" }).click();
  const modal3 = admin.locator("div.fixed.inset-0.z-40").last();
  await modal3.getByTestId("new-rate-workplace").selectOption(relAId);
  await modal3.getByTestId("new-rate-task").selectOption({ label: "＋ 新しい業務内容" });
  await modal3.getByTestId("new-rate-task-input").fill("研修");
  await modal3.locator('input[placeholder="金額"]').fill("1000");
  await modal3.getByRole("button", { name: "追加", exact: true }).click();
  await admin.waitForTimeout(1200);
  log("新しい業務内容（研修）の単価が入る", psql(`select count(*) from "StaffTaskRate" where "staffUserId"='${staffUserId}' and "taskName"='研修' and "companyRelationshipId"='${relAId}';`) === "1");
  log("その勤務先（A社）の業務内容にも「研修」が登録される", psql(`select count(*) from "CompanyPlacementRate" where "companyRelationshipId"='${relAId}' and "taskName"='研修';`) === "1");

  console.log(process.exitCode ? "STAFF WORKPLACE RATE / NOTICES SMOKE TEST HAD FAILURES" : "STAFF WORKPLACE RATE / NOTICES SMOKE TEST PASSED");
} catch (err) {
  console.error("STAFF WORKPLACE RATE / NOTICES SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-staff-workplace-rate-failure.png" });
  await staff.screenshot({ path: "/tmp/smoke-staff-workplace-rate-staff-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
