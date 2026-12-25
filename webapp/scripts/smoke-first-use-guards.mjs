import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 初めて使う会社がつまずく所の確認：
// ・残高0Teeで給料明細・請求書を発行すると、エラー画面ではなく残高不足とチャージの入口が出る
// ・契約書のテンプレートが無い時、その場で作ってそのまま続けられる（行き止まりにならない）
// ・勤務時間などが未設定のまま契約書を送る前に、項目の一覧と確認が出る（やめれば送られない）
// ・承認する画面にシフトの予定が出て、予定より1時間以上長い勤務には注意が出る（夜勤・シフト外は間違えて出さない）

function log(label, ok, detail) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${!ok && detail !== undefined ? ` — ${detail}` : ""}`);
  if (!ok) process.exitCode = 1;
}
function psql(sql) {
  return execSync(`PGPASSWORD=postgres psql -h localhost -U postgres -d teera -q -t -A -c "${sql.replace(/"/g, '\\"')}"`)
    .toString()
    .trim();
}

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
page.setDefaultTimeout(10000);
const suffix = Date.now();
const companyName = `初回確認株式会社${suffix}`;
let dialogText = "";
let acceptDialog = false;
page.on("dialog", (d) => {
  dialogText = d.message();
  return acceptDialog ? d.accept() : d.dismiss();
});

try {
  await page.goto("http://localhost:3000/register");
  await fillPersonName(page, "初回確認管理者");
  await page.fill("#email", `firstuse-${suffix}@example.com`);
  await page.click("button[type=submit]");
  await page.getByText("確認メールを送信しました").waitFor();
  await page.goto(extractMagicLinkFromLog());
  await page.waitForURL("http://localhost:3000/register/company");
  await page.fill("#name", companyName);
  await page.click("button[type=submit]");
  await page.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='${companyName}';`);
  psql(`update "Company" set "agencyEnabled" = true where id = '${companyId}';`);
  const staffId = psql(
    `insert into "User" (id, email, name, "updatedAt") values (gen_random_uuid()::text, 'firstuse-staff-${suffix}@example.com', '初回確認スタッフ', now()) returning id;`,
  );
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role) values (gen_random_uuid()::text, '${staffId}', '${companyId}', 'STAFF');`);

  // --- 契約書：テンプレートが無くても、その場で作って続けられる ---
  await page.goto(`http://localhost:3000/company/roster?staff=${staffId}&tab=contracts`);
  await page.getByRole("button", { name: "＋契約書を追加" }).click();
  await page.getByRole("button", { name: /^契約書を生成/ }).click();
  await page.getByRole("button", { name: "＋ 新しいテンプレートを作る" }).click();
  await page.getByPlaceholder("例：レストランホール接客").fill("清掃");
  await page.getByPlaceholder("例：1450").fill("1300");
  const gaps = page.getByTestId("contract-gaps");
  const gapText = await gaps.innerText();
  log("テンプレートの画面に、未設定の項目が並ぶ", ["勤務する曜日・休み", "勤務時間", "締め日", "支払日"].every((t) => gapText.includes(t)), gapText);
  await page.getByRole("button", { name: /テンプレ/ }).last().click();
  const next = page.getByRole("button", { name: "次へ" });
  await next.waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "次へ" && !b.disabled));
  log("作ったテンプレートが選ばれた状態で続けられる", true);
  await next.click();
  const contractCount = () => psql(`select count(*) from "StaffContract" where "staffUserId"='${staffId}';`);
  await page.getByRole("button", { name: "このテンプレートのまま契約する" }).click();
  await page.waitForTimeout(500);
  log("未設定のまま送ろうとすると確認が出る", dialogText.includes("勤務時間") && dialogText.includes("このまま進めますか"), dialogText);
  log("「キャンセル」なら契約書は送られない", contractCount() === "0");
  acceptDialog = true;
  await page.getByRole("button", { name: "このテンプレートのまま契約する" }).click();
  await page.getByText("確認待ち").locator("visible=true").first().waitFor();
  log("「OK」ならそのまま送れる", contractCount() === "1");

  // 全部入っていれば、注意も確認も出ない
  psql(
    `update "ContractTemplate" set "fixedWeekdays"='{1,2,3}', "workStartTime"='09:00', "workEndTime"='18:00', "paymentClosingDay"='月末', "paymentDay"='翌月25日' where "companyId"='${companyId}';`,
  );
  psql(`delete from "StaffContract" where "staffUserId"='${staffId}';`);
  dialogText = "";
  await page.goto(`http://localhost:3000/company/roster?staff=${staffId}&tab=contracts`);
  await page.getByRole("button", { name: "＋契約書を追加" }).click();
  await page.getByRole("button", { name: /^契約書を生成/ }).click();
  await page.locator("div.fixed select").last().selectOption({ index: 1 });
  await page.getByRole("button", { name: "次へ" }).click();
  log("全部入ったテンプレートでは注意が出ない", (await gaps.count()) === 0);
  await page.getByRole("button", { name: "このテンプレートのまま契約する" }).click();
  await page.getByText("確認待ち").locator("visible=true").first().waitFor();
  log("全部入っていれば確認なしで送れる", dialogText === "" && contractCount() === "1");

  // --- 承認：予定の時刻と、長すぎる勤務の注意 ---
  const day = psql(`select ((now() at time zone 'Asia/Tokyo')::date - 1)::text;`);
  const month = day.slice(0, 7);
  const addReport = (task, start, end, inAt, outAt, minutes, via = "ASSIGN") => {
    const shiftId = psql(
      `insert into "Shift" (id, "companyId", "staffUserId", source, "taskName", date, "startTime", "endTime", status, "createdVia", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'INHOUSE', '${task}', '${day}', '${start}', '${end}', 'CONFIRMED', '${via}', now()) returning id;`,
    );
    psql(
      `insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "approvalStatus", "computedMinutes", "breakMinutes", "clockIn", "clockOut", "submittedAt", "updatedAt") values (gen_random_uuid()::text, '${shiftId}', '${staffId}', 'WORKED', 'PENDING', ${minutes}, 60, '${day} ${inAt}'::timestamp - interval '9 hours', '${day} ${outAt}'::timestamp + interval '${outAt < inAt ? 15 : -9} hours', now(), now());`,
    );
  };
  addReport("押し忘れ", "09:00", "18:00", "09:00", "22:36", 756);
  addReport("予定通り", "09:00", "18:00", "08:55", "18:10", 495);
  addReport("夜勤", "22:00", "06:00", "22:00", "06:10", 430);
  addReport("飛び込み", "09:00", "17:00", "09:00", "17:00", 420, "STAFF_REPORT");
  await page.goto("http://localhost:3000/company/settings?tab=workreports");
  const card = (task) => page.getByTestId("report-card").filter({ hasText: task });
  await card("押し忘れ").waitFor();
  const forgot = await card("押し忘れ").innerText();
  log("承認の一覧にシフトの予定が出る", forgot.includes("シフトの予定：09:00〜18:00"), forgot);
  log("予定より長い勤務に注意が出る", forgot.includes("予定より4時間36分長い勤務です"), forgot);
  log("予定に近い勤務には注意が出ない", (await card("予定通り").getByTestId("report-time-warning").count()) === 0);
  log("日をまたぐ夜勤を長いと間違えない", (await card("夜勤").getByTestId("report-time-warning").count()) === 0);
  log("シフト外の報告には予定を出さない", (await card("飛び込み").getByTestId("report-planned").count()) === 0);

  await page.goto("http://localhost:3000/company?open=reports");
  const row = page.getByTestId("pending-report-row").filter({ hasText: "押し忘れ" });
  if (!(await row.count())) await page.getByText("業務報告未承認").first().click();
  log("ホームの一覧でも長い勤務が分かる", (await row.innerText()).includes("勤務時間が長い報告"));
  await row.click();
  log("ホームの確認画面にも予定と注意が出る", (await page.getByTestId("report-planned").isVisible()) && (await page.getByTestId("report-time-warning").isVisible()));

  // --- 残高0Teeでの発行 ---
  psql(`update "WorkReport" set "approvalStatus"='APPROVED', "approvedAt"=now() where "staffUserId"='${staffId}';`);
  psql(`update "StaffContract" set status='ACTIVE' where "staffUserId"='${staffId}';`);
  const shortage = page.getByTestId("tee-shortage");
  await page.goto(`http://localhost:3000/company/payroll?month=${month}&staff=${staffId}`);
  await page.getByRole("button", { name: "PDFで明細を発行する" }).click();
  await page.getByRole("button", { name: "発行する", exact: true }).click();
  await shortage.waitFor();
  log("給料明細：残高不足の案内とチャージの入口が出る", (await shortage.getByRole("link", { name: "Teeをチャージする" }).getAttribute("href")) === "/company/wallet");
  log("給料明細：エラー画面にならず、下書きのまま", (await page.getByText("エラーが発生しました").count()) === 0 && psql(`select status from "SalarySlip" where "staffUserId"='${staffId}';`) === "DRAFT");

  const relId = psql(
    `insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "proxyName", status) values (gen_random_uuid()::text, '${companyId}', '${companyId}', '初回確認ビル', 'ACTIVE') returning id;`,
  );
  await page.goto(`http://localhost:3000/company/invoices?month=${month}&client=${relId}`);
  await page.getByText("支払期限").first().waitFor();
  psql(`update "Invoice" set "dueDate"='${day}' where "companyRelationshipId"='${relId}';`);
  await page.reload();
  await page.getByRole("button", { name: "PDFで請求書を発行する" }).click();
  await page.getByRole("button", { name: "発行する", exact: true }).click();
  await shortage.waitFor();
  log("請求書：残高不足の案内が出て、下書きのまま", psql(`select status from "Invoice" where "companyRelationshipId"='${relId}';`) === "DRAFT");
  // チャージすれば、そのまま発行できる
  psql(`update "Company" set "teeBalance"=1 where id='${companyId}';`);
  await page.getByRole("button", { name: "PDFで請求書を発行する" }).click();
  await page.getByRole("button", { name: "発行する", exact: true }).click();
  await page.getByRole("button", { name: "内容を修正する" }).waitFor();
  log("請求書：残高があれば発行できて、案内は消える", (await shortage.count()) === 0 && psql(`select "teeBalance" from "Company" where id='${companyId}';`) === "0");
} catch (e) {
  log("最後まで動く", false, e.message);
} finally {
  await browser.close();
}
