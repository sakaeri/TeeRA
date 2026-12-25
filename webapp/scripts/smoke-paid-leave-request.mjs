import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { loginViaEmail } from "./_lib/login.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 有給休暇の申請：休み希望で「有給休暇を使う」を選べるのは、雇用の人で有給が付与されて残りがある時だけ。
// 申請中の分も含めて残日数を超えられない。会社は「有給休暇で確定」し、給料明細に確定した日数が出る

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
const staff = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })).newPage();
const suffix = Date.now();
const companyName = `有給申請株式会社${suffix}`;
const SHOT = process.env.SHOT_DIR ?? "/tmp";

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "有給申請管理者");
  await admin.fill("#email", `paidreq-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", companyName);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='${companyName}';`);
  const adminId = psql(`select id from "User" where email='paidreq-admin-${suffix}@example.com';`);
  const staffEmail = `paidreq-staff-${suffix}@example.com`;
  const staffId = psql(
    `with ins as (insert into "User" (id, email, "passwordHash", name, "updatedAt") values (gen_random_uuid()::text, '${staffEmail}', '\\$2b\\$10\\$/mEEG3MjInUs/GTnDFsVM./2.GDR18u06dgvlLCPnc1Xz2kVQRLga', '有給申請スタッフ', now()) returning id) select id from ins;`,
  );
  const membershipId = psql(`with ins as (insert into "CompanyMembership" (id, "userId", "companyId", role) values (gen_random_uuid()::text, '${staffId}', '${companyId}', 'STAFF') returning id) select id from ins;`);
  const ym = psql(`select to_char(date_trunc('month', (now() at time zone 'Asia/Tokyo')) + interval '1 month', 'YYYY-MM');`);
  const [y, m] = ym.split("-").map(Number);

  await loginViaEmail(staff, staffEmail, "password123");
  const openWizardOff = async () => {
    await staff.goto(`http://localhost:3000/staff?y=${y}&m=${m}`);
    await staff.waitForTimeout(1500);
    const popup = staff.locator("div.fixed.inset-0.z-30");
    if (await popup.count()) {
      await popup.last().getByRole("button", { name: "✕" }).click().catch(() => {});
      await staff.waitForTimeout(300);
    }
    await staff.getByTestId("staff-plus").click();
    await staff.getByTestId("plus-request").click();
    await staff.waitForTimeout(300);
    const wizard = staff.locator("div.fixed.inset-0").filter({ hasText: "シフト希望申請" }).last();
    await wizard.getByRole("button", { name: "休み希望" }).click();
    await wizard.getByRole("button", { name: "次へ" }).click();
    await staff.waitForTimeout(300);
    return wizard;
  };

  // ① 付与されていない（残り0日）→「有給休暇を使う」は出ない
  let wizard = await openWizardOff();
  log("付与されていない人には「有給休暇を使う」が出ない", (await staff.getByTestId("request-paid-leave").count()) === 0);

  // ② 2日付与 → 出る。3日選ぶと止まる
  psql(`update "CompanyMembership" set "paidLeaveBalance"=2, "nextPaidLeaveGrantDate"='${y + 1}-04-01' where id='${membershipId}';`);
  psql(`insert into "PaidLeaveEvent" (id, "membershipId", type, days, "balanceAfter", "createdByUserId") values (gen_random_uuid()::text, '${membershipId}', 'GRANT', 2, 2, '${adminId}');`);
  wizard = await openWizardOff();
  log("付与されて残りがあると「有給休暇を使う（残り2日）」が出る", (await staff.getByTestId("request-paid-leave").innerText()).includes("残り2日"));
  await staff.getByTestId("request-paid-leave").locator("input").check();
  for (const d of ["10", "11", "12"]) await wizard.getByRole("button", { name: d, exact: true }).click();
  log("残りより多く選ぶと注意が出て、次へ進めない", (await staff.getByTestId("request-paid-leave-over").count()) === 1 && (await wizard.getByRole("button", { name: "次へ" }).isDisabled()));
  await staff.screenshot({ path: `${SHOT}/paidreq-over.png` });
  await wizard.getByRole("button", { name: "12", exact: true }).click();
  await wizard.getByRole("button", { name: "次へ" }).click();
  log("確認画面に「休み希望（有給休暇を使う）」", (await wizard.innerText()).includes("休み希望（有給休暇を使う）"));
  await wizard.getByRole("button", { name: /申請する/ }).last().click();
  await staff.waitForTimeout(1500);
  log("有給休暇の休み希望として保存される", psql(`select "usePaidLeave" || ':' || array_length(dates, 1) from "ShiftRequest" where "staffUserId"='${staffId}';`) === "true:2");

  // ③ 申請中の2日で残りを使い切る → もう出ない
  wizard = await openWizardOff();
  log("申請中の分で残りを使い切ると「有給休暇を使う」は出ない", (await staff.getByTestId("request-paid-leave").count()) === 0);
  await staff.keyboard.press("Escape");

  // ④ スタッフのカレンダーは「有給申請中」
  await staff.goto(`http://localhost:3000/staff?y=${y}&m=${m}`);
  await staff.waitForTimeout(1500);
  const tags = await staff.locator("[data-request-tag]").allInnerTexts();
  log("スタッフのカレンダーに「有給申請中」", tags.filter((t) => t === "有給申請中").length === 2);

  // ⑤ 会社：未確定シフトに「有給休暇の希望」カード →「有給休暇で確定」
  await admin.goto("http://localhost:3000/company?open=unconfirmed");
  await admin.waitForTimeout(2500);
  const card = admin.getByTestId("unconfirmed-card").filter({ hasText: "（有給休暇の希望）" });
  log("会社の未確定シフトに「有給休暇の希望」のカード", (await card.count()) === 1 && (await card.getByTestId("acknowledge-off-request").innerText()) === "有給休暇で確定");
  await admin.screenshot({ path: `${SHOT}/paidreq-dashboard.png` });
  await card.getByTestId("acknowledge-off-request").click();
  await admin.waitForTimeout(1500);
  log("確定すると acknowledgedAt が入る", psql(`select count(*) from "ShiftRequest" where "staffUserId"='${staffId}' and "acknowledgedAt" is not null;`) === "1");

  // ⑥ スタッフのカレンダーは「有給」、契約の画面に残日数
  await staff.goto(`http://localhost:3000/staff?y=${y}&m=${m}`);
  await staff.waitForTimeout(1500);
  log("確定した日はスタッフのカレンダーに「有給」", (await staff.locator("[data-request-tag=off-confirmed]").allInnerTexts()).filter((t) => t === "有給").length === 2);
  await staff.screenshot({ path: `${SHOT}/paidreq-staff-calendar.png` });
  await staff.goto(`http://localhost:3000/staff/contracts/${companyId}`);
  await staff.waitForTimeout(1500);
  const pl = await staff.getByTestId("staff-paid-leave").innerText();
  log("スタッフの契約の画面に有給休暇の残日数と次の付与予定日", pl.includes("残り") && pl.includes("2") && pl.includes(`${y + 1}年4月1日`));

  // ⑦ 給料明細：確定した有給の日数が出て、ボタンで使用日数に入る（残日数が減る）
  await admin.goto(`http://localhost:3000/company/payroll?month=${ym}&staff=${staffId}`);
  await admin.getByTestId("paid-leave-confirmed").waitFor({ timeout: 30000 });
  log("給料明細に「有給休暇で確定した休み：2日（m/10・m/11）」", (await admin.getByTestId("paid-leave-confirmed").innerText()).includes(`2日（${m}/10・${m}/11）`));
  await admin.getByTestId("paid-leave-confirmed").screenshot({ path: `${SHOT}/paidreq-slip.png` });
  await admin.getByTestId("paid-leave-apply-confirmed").click();
  await admin.waitForTimeout(1500);
  log("ボタンで使用日数が2日になり、残日数が0日になる", psql(`select s."paidLeaveDaysUsed" || ':' || cm."paidLeaveBalance" from "SalarySlip" s join "CompanyMembership" cm on cm."userId"=s."staffUserId" and cm."companyId"=s."companyId" where s."staffUserId"='${staffId}' and s."targetMonth"='${ym}';`) === "2:0");

  console.log(process.exitCode ? "PAID LEAVE REQUEST SMOKE TEST HAD FAILURES" : "PAID LEAVE REQUEST SMOKE TEST PASSED");
} catch (e) {
  console.error(e);
  await staff.screenshot({ path: "/tmp/paidreq-fail.png" }).catch(() => {});
  await admin.screenshot({ path: "/tmp/paidreq-fail-admin.png" }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
}
