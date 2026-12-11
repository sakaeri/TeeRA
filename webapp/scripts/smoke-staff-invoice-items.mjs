import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";

// 会社が決めた「その他の項目」（設定＞手当の「スタッフの請求書で選ぶ」）：
// ・会社が「SNS投稿 1つ5,000円」「家賃控除 20,000円（請求から引く）」を作る。勤務に付ける手当の候補には出ない
// ・スタッフは請求書で選んで数量だけ入れる（単価は変えられない）。自由入力も今まで通りできる
// ・サーバーでも会社の単価にそろえる（画面をいじって単価を変えても会社の単価になる）
// ・会社の画面に「設定の項目」と出る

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
function prevMonth() {
  const d = new Date(Date.now() + 9 * 3600e3);
  const p = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
  return `${p.getUTCFullYear()}-${String(p.getUTCMonth() + 1).padStart(2, "0")}`;
}

async function registerCompany(page, name, email) {
  await page.goto("http://localhost:3000/register");
  await page.fill("#name", "請求本部");
  await page.fill("#email", email);
  await page.click("button[type=submit]");
  await page.waitForTimeout(400);
  await page.goto(extractMagicLinkFromLog());
  await page.waitForURL("http://localhost:3000/register/company");
  await page.fill("#name", name);
  await page.click("button[type=submit]");
  await page.waitForURL("http://localhost:3000/company");
  return psql(`select id from "Company" where name='${name}';`);
}

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const admin = await (await browser.newContext()).newPage();
const staff = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
const other = await (await browser.newContext()).newPage();
const suffix = Date.now();
const companyName = `請求書受取株式会社${suffix}`;
const month = prevMonth();

try {
  const companyId = await registerCompany(admin, companyName, `sinv-admin-${suffix}@example.com`);
  psql(`update "Company" set "teeBalance"=5 where id='${companyId}';`); // 無料プラン（無料枠0）＋5Tee

  // スタッフを招待して登録
  await admin.goto("http://localhost:3000/company/roster");
  await admin.getByText("＋スタッフを追加").first().click();
  await admin.click("text=本アカウントを招待");
  await admin.getByRole("button", { name: "招待URLを発行する" }).click();
  await admin.waitForSelector("input[readonly]");
  const inviteUrl = await admin.locator("input[readonly]").inputValue();
  await staff.goto(inviteUrl);
  await staff.click("text=アカウントを作成して参加する");
  await staff.fill("#name", "委託太郎");
  await staff.fill("#email", `sinv-staff-${suffix}@example.com`);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(400);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(new RegExp("/invite/"));
  await staff.click("text=参加する");
  await staff.waitForURL("http://localhost:3000/staff");
  const staffId = psql(`select id from "User" where email='sinv-staff-${suffix}@example.com';`);

  // 業務委託ではない間は、メニューに請求書が出ない
  await staff.goto("http://localhost:3000/staff/contracts");
  // 業務委託の契約（同意済み・時給1,200円）と、先月の承認済みの勤務2件（8時間・4時間30分）
  const tpl = psql(
    `insert into "ContractTemplate" (id, "companyId", title, "employmentType", "workplaceType", "jobDescription", "scheduleType", "wageType", "wageAmount", "contractPeriodType", "contractStartDate", status, "updatedAt") values (gen_random_uuid()::text, '${companyId}', '業務委託契約', 'CONTRACTOR', 'INHOUSE', 'キャディ', 'SHIFT', 'HOURLY', 1200, 'INDEFINITE', '2026-01-01', 'LOCKED', now()) returning id;`,
  );
  const contractId = psql(
    `insert into "StaffContract" (id, "templateId", "staffUserId", "wageAmountSnapshot", "contractStartDate", status, "consentedAt", "partyName", "partyAddress", "updatedAt") values (gen_random_uuid()::text, '${tpl}', '${staffId}', 1200, '2026-01-01', 'ACTIVE', now(), '委託 太郎', '東京都千代田区1-1', now()) returning id;`,
  );
  psql(`insert into "StaffContractWageVersion" (id, "staffContractId", "wageAmount", "effectiveFrom") values (gen_random_uuid()::text, '${contractId}', 1200, '2026-01-01');`);
  psql(`update "CompanyMembership" set "bankName"='テスト銀行', "branchName"='本店', "accountType"='普通', "accountNumber"='1234567', "accountHolderName"='イタク タロウ' where "userId"='${staffId}';`);
  const addShift = (day, minutes, approved = true) => {
    const shiftId = psql(
      `insert into "Shift" (id, "companyId", "staffUserId", source, "taskName", date, "startTime", "endTime", "isAllDay", "isUndecided", status, "createdVia", "createdAt", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'INHOUSE', 'キャディ', '${month}-${day}', '08:00', '17:00', false, false, 'CONFIRMED', 'ASSIGN', now(), now()) returning id;`,
    );
    psql(
      `insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "approvalStatus", "computedMinutes", "submittedAt", "createdAt", "updatedAt") values (gen_random_uuid()::text, '${shiftId}', '${staffId}', 'WORKED', '${approved ? "APPROVED" : "PENDING"}', ${minutes}, now(), now(), now());`,
    );
  };
  addShift("05", 480);
  addShift("12", 270);
  addShift("20", 300, false); // 未承認は入らない


  // 名前で探すのを確かめるため、スタッフを7人足す
  for (const [i, n] of ["山田 花子", "佐藤 一郎", "鈴木 次郎", "高橋 三郎", "田中 四郎", "伊藤 五郎", "渡辺 六郎"].entries()) {
    const uid = psql(`insert into "User" (id, email, name, "updatedAt") values (gen_random_uuid()::text, 'sinv-more-${i}-${suffix}@example.com', '${n}', now()) returning id;`);
    psql(`insert into "CompanyMembership" (id, "userId", "companyId", role) values (gen_random_uuid()::text, '${uid}', '${companyId}', 'STAFF');`);
  }

  // --- 会社：設定で請求書の項目を作る ---
  await admin.goto("http://localhost:3000/company/settings?tab=allowances");
  const settings = admin.getByTestId("allowances-settings");
  await settings.waitFor();
  const dialog = admin.getByRole("dialog", { name: "手当" });
  const addOption = async (name, amount, minus) => {
    await settings.getByRole("button", { name: "＋追加" }).click();
    await dialog.getByRole("radio", { name: "スタッフの請求書で選ぶ" }).click();
    if (minus) await dialog.getByRole("radio", { name: "請求から引く" }).click();
    await dialog.getByLabel("手当の名前", { exact: true }).fill(name);
    await dialog.getByLabel("1回の金額").fill(amount);
    await dialog.getByRole("button", { name: "保存" }).click();
    await dialog.waitFor({ state: "detached" });
    await admin.waitForTimeout(500);
  };
  await settings.getByRole("button", { name: "＋追加" }).click();
  await dialog.getByRole("radio", { name: "スタッフの請求書で選ぶ" }).click();
  log("請求書で選ぶものには「依頼主にも請求する」「スタッフも業務報告で選べる」が出ない", (await dialog.getByText("依頼主にも請求する").count()) === 0 && (await dialog.getByText("スタッフも業務報告で選べる").count()) === 0);
  await dialog.getByLabel("1回の金額").fill("5000");
  // 対象のスタッフ：見出しは上の行・切り替えは横いっぱい。人数が多い時は名前で探せる
  await dialog.getByTestId("allowance-staff").getByRole("radio", { name: "選んだ人だけ" }).click();
  const staffSearch = dialog.getByLabel("対象のスタッフを探す");
  log("スタッフが多いと名前で探せる", await staffSearch.isVisible());
  await staffSearch.fill("山田花");
  log("空白を除いて名前で絞れる", (await dialog.getByTestId("allowance-staff").getByRole("checkbox").count()) === 1);
  await staffSearch.fill("");
  await dialog.getByTestId("allowance-staff").getByRole("checkbox").first().check();
  await admin.setViewportSize({ width: 390, height: 844 });
  await dialog.getByTestId("allowance-staff").scrollIntoViewIfNeeded();
  await admin.mouse.move(0, 0);
  await admin.waitForTimeout(400);
  await admin.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/sinv-items-scope-mobile.png" });
  await admin.setViewportSize({ width: 1280, height: 720 });
  await admin.waitForTimeout(400);
  await admin.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/sinv-items-settings-form.png" });
  await dialog.getByRole("button", { name: "閉じる" }).click();
  await addOption("SNS投稿", "5000", false);
  await addOption("家賃控除", "20000", true);
  const snsRow = settings.getByTestId("allowance-row").filter({ hasText: "SNS投稿" });
  log("一覧に「スタッフの請求書で選ぶ・請求に足す・1つ5,000円」と出る", /スタッフの請求書で選ぶ[\s\S]*請求に足す・1つ5,000円/.test(await snsRow.innerText()));
  await admin.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/sinv-items-settings.png", fullPage: true });
  log(
    "請求書で選ぶものとして保存される",
    psql(`select count(*) from "Allowance" where "companyId"='${companyId}' and usage='INVOICE';`) === "2" &&
      psql(`select "isDeduction" from "Allowance" where "companyId"='${companyId}' and name='家賃控除';`) === "t",
  );

  // --- スタッフ：請求書で選ぶ ---
  await staff.goto(`http://localhost:3000/staff/invoices?month=${month}&newFor=${companyId}`);
  await staff.getByTestId("staff-invoice-editor").waitFor();
  await staff.getByRole("button", { name: "＋その他の項目を足す" }).click();
  let form = staff.getByTestId("staff-invoice-item-form");
  const opts = form.getByTestId("staff-invoice-item-options");
  log("会社が決めた項目が選べる", (await opts.innerText()).includes("SNS投稿") && (await opts.innerText()).includes("家賃控除"));
  await opts.getByRole("button", { name: /SNS投稿/ }).click();
  log("選ぶと単価は変えられない", (await form.getByLabel("単価（円）").getAttribute("readonly")) !== null && (await form.getByLabel("単価（円）").inputValue()) === "5000");
  await form.getByLabel("数量").fill("5");
  log("数量×単価で25,000円", (await form.innerText()).includes("25,000円"));
  await staff.mouse.move(0, 0);
  await staff.waitForTimeout(400);
  await staff.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/sinv-items-form.png" });
  await form.getByRole("button", { name: "追加する" }).click();
  await staff.getByRole("button", { name: "＋その他の項目を足す" }).click();
  await opts.getByRole("button", { name: /家賃控除/ }).click();
  log("引く項目も数量が入れられる", await form.getByLabel("数量").isVisible());
  await form.getByRole("button", { name: "追加する" }).click();
  // 自由入力
  await staff.getByRole("button", { name: "＋その他の項目を足す" }).click();
  await opts.getByRole("button", { name: "自由に入力する" }).click();
  await form.getByLabel("項目名").fill("交通費");
  await form.getByLabel("単価（円）").fill("1000");
  await form.getByRole("button", { name: "追加する" }).click();
  // 15,000 + 25,000 − 20,000 + 1,000
  log("合計は21,000円", (await staff.getByTestId("staff-invoice-total").innerText()) === "21,000円");
  await staff.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/sinv-items-editor.png", fullPage: true });
  await staff.getByRole("button", { name: "下書きを保存" }).click();
  await staff.waitForTimeout(1500);
  const saved = JSON.parse(psql(`select expenses from "StaffInvoice" where "staffUserId"='${staffId}';`));
  log("会社の項目は印付きで保存される", saved.filter((e) => e.allowanceId).length === 2 && saved.find((e) => e.label === "家賃控除")?.unitPrice === -20000);

  // サーバーでも会社の単価にそろえる：保存されている単価・名前を書き換えても、提出すると会社の単価になる
  const snsId = psql(`select id from "Allowance" where "companyId"='${companyId}' and name='SNS投稿';`);
  const tampered = saved.map((e) => (e.allowanceId === snsId ? { ...e, unitPrice: 9999, label: "SNS（書き換え）" } : e));
  psql(`update "Allowance" set "staffAmount"=6000 where id='${snsId}';`);
  // 会社が単価を変えた後に提出すると、会社の今の単価（6,000円）・名前にそろう
  psql(`update "StaffInvoice" set expenses='${JSON.stringify(tampered)}'::jsonb where "staffUserId"='${staffId}';`);
  await staff.reload();
  await staff.getByTestId("staff-invoice-editor").waitFor();
  staff.on("dialog", (d) => d.accept());
  await staff.getByRole("button", { name: "提出する", exact: true }).click();
  await staff.getByText("請求書を提出しました").waitFor();
  const after = JSON.parse(psql(`select expenses from "StaffInvoice" where "staffUserId"='${staffId}';`));
  const sns = after.find((e) => e.allowanceId === snsId);
  log("提出時に会社の単価・名前にそろう（SNS投稿 5×6,000）", sns?.label === "SNS投稿" && sns?.unitPrice === 6000 && sns?.amount === 30000);

  // 会社の画面
  admin.on("dialog", (d) => d.accept());
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}`);
  await admin.getByTestId("received-staff-invoices").getByRole("button", { name: /委託太郎/ }).click();
  const detail = admin.getByTestId("received-staff-invoice");
  await detail.waitFor();
  const detailText = await detail.innerText();
  log("会社の画面に「設定の項目」と出る", (detailText.match(/設定の項目/g) ?? []).length === 2);
  await admin.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/sinv-items-company.png", fullPage: true });

  // 勤務に付ける手当の候補には出ない
  const shiftOpts = psql(`select count(*) from "Allowance" where "companyId"='${companyId}' and usage='SHIFT';`);
  log("勤務に付ける手当は0件のまま", shiftOpts === "0");
  console.log(process.exitCode ? "STAFF INVOICE ITEMS SMOKE TEST FAILED" : "STAFF INVOICE ITEMS SMOKE TEST PASSED");
} catch (e) {
  console.error("STAFF INVOICE ITEMS SMOKE TEST FAILED", e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
