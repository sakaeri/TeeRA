import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { loginViaEmail } from "./_lib/login.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 有給休暇の期限（付与から2年）：毎朝の処理で切れた分が残日数から引かれ、期限の前に使った分を後から給料明細に入れても合う。
// スタッフの契約の画面の「使う」で、有給が選ばれた休み希望の画面が開く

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
const companyName = `有給期限株式会社${suffix}`;
const SHOT = process.env.SHOT_DIR ?? "/tmp";

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "有給期限管理者");
  await admin.fill("#email", `paidexp-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", companyName);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='${companyName}';`);
  const adminId = psql(`select id from "User" where email='paidexp-admin-${suffix}@example.com';`);
  const staffEmail = `paidexp-staff-${suffix}@example.com`;
  const staffId = psql(
    `with ins as (insert into "User" (id, email, "passwordHash", name, "updatedAt") values (gen_random_uuid()::text, '${staffEmail}', '\\$2b\\$10\\$/mEEG3MjInUs/GTnDFsVM./2.GDR18u06dgvlLCPnc1Xz2kVQRLga', '有給期限スタッフ', now()) returning id) select id from ins;`,
  );
  const membershipId = psql(`with ins as (insert into "CompanyMembership" (id, "userId", "companyId", role) values (gen_random_uuid()::text, '${staffId}', '${companyId}', 'STAFF') returning id) select id from ins;`);
  const today = psql(`select (now() at time zone 'Asia/Tokyo')::date;`);
  const day = (expr) => psql(`select ('${today}'::date + interval '${expr}')::date;`);
  const grant = (days, balance, expiresOn) =>
    psql(`insert into "PaidLeaveEvent" (id, "membershipId", type, days, "balanceAfter", "createdByUserId", "expiresOn") values (gen_random_uuid()::text, '${membershipId}', 'GRANT', ${days}, ${balance}, '${adminId}', '${expiresOn}');`);
  const balance = () => psql(`select "paidLeaveBalance" || ':' || (select sum(days) from "PaidLeaveEvent" where "membershipId"=cm.id) from "CompanyMembership" cm where id='${membershipId}';`);
  const cron = async () =>
    (await fetch("http://localhost:3000/api/cron/notifications?job=shift-request-digest", {
      headers: { authorization: `Bearer ${process.env.CRON_SECRET ?? "local-dev-cron-secret-not-for-production"}` },
    })).ok;

  // ① 今日で切れる5日・30日後に切れる3日・2年先の10日
  grant(5, 5, today);
  grant(3, 8, day("30 days"));
  grant(10, 18, day("700 days"));
  psql(`update "CompanyMembership" set "paidLeaveBalance"=18 where id='${membershipId}';`);
  log("毎朝の処理が動く", await cron());
  log("期限が切れた5日だけ残日数から引かれる", balance() === "13:13");
  await cron();
  log("もう一度動いても二重に引かない", balance() === "13:13");

  // ② 期限の前（先月）に使った2日を、切れた後に給料明細へ入れる → 切れた分から使ったことになり、残りは減らない
  const lastMonth = psql(`select to_char('${today}'::date - interval '1 month', 'YYYY-MM');`);
  await admin.goto(`http://localhost:3000/company/payroll?month=${lastMonth}&staff=${staffId}`);
  const section = admin.locator("section", { hasText: "有給休暇" });
  const setDays = async (n) => {
    await section.locator("input[type=number]").first().fill(String(n));
    await section.getByRole("button", { name: "保存" }).click();
    await admin.waitForTimeout(1500);
  };
  await setDays(2);
  log("期限の前に使った分は、残っている分から引かれない", balance() === "13:13");
  await setDays(0);
  log("入れた日数を戻しても合う", balance() === "13:13");

  // ③ 会社：もうすぐ切れる分・履歴
  await admin.setViewportSize({ width: 390, height: 844 });
  await admin.goto(`http://localhost:3000/company/roster?staff=${staffId}&tab=contracts`);
  const card = admin.getByTestId("paid-leave-card");
  await card.waitFor();
  const openCard = card.getByRole("button", { name: /有給休暇/ }).first();
  if ((await openCard.getAttribute("aria-expanded")) === "false") await openCard.click();
  log("スタッフ詳細に「3日は◯まで」", (await card.getByTestId("paid-leave-expiring").innerText()) === `3日は${day("29 days")}まで`);
  await card.screenshot({ path: `${SHOT}/paidexp-company.png` });
  await card.getByRole("button", { name: /付与・使用履歴/ }).click();
  const history = await card.innerText();
  log("履歴に「期限切れ -5日」と、付与した分の期限", history.includes("期限切れ -5日") && history.includes(`${day("699 days")}まで`));

  // ④ 増やす訂正は期限を選べる
  await card.getByRole("button", { name: "残日数を訂正する" }).click();
  await admin.getByRole("radio", { name: "増やす" }).click();
  log("「使える期限」は今日から2年が入っている", (await admin.getByTestId("adjust-last-day").inputValue()) === psql(`select ('${today}'::date + interval '2 years' - interval '1 day')::date;`));
  await admin.getByPlaceholder("例: 1").fill("2");
  await admin.getByTestId("adjust-last-day").fill(day("9 days"));
  await admin.screenshot({ path: `${SHOT}/paidexp-adjust.png` });
  await admin.getByRole("button", { name: "訂正する", exact: true }).click();
  await admin.waitForTimeout(1500);
  log("選んだ期限で増える", balance() === "15:15" && (await card.getByTestId("paid-leave-expiring").innerText()) === `2日は${day("9 days")}まで`);

  // ⑤ スタッフ：「使う」→ 有給が選ばれた休み希望の画面
  await loginViaEmail(staff, staffEmail, "password123");
  await staff.goto(`http://localhost:3000/staff/contracts/${companyId}`);
  const box = staff.getByTestId("staff-paid-leave");
  await box.waitFor();
  const text = await box.innerText();
  log("残り・期限・「使う」が出て、説明文は無い", text.includes("15") && text.includes("2日は") && !text.includes("選んでください"));
  await box.scrollIntoViewIfNeeded();
  await box.screenshot({ path: `${SHOT}/paidexp-staff.png` });
  await staff.getByTestId("use-paid-leave").click();
  const wizard = staff.locator("div.fixed.inset-0").filter({ hasText: "シフト希望申請" }).last();
  await wizard.waitFor();
  await staff.waitForTimeout(600);
  log("日付を選ぶ画面が、有給を選んだ状態で開く", (await wizard.innerText()).includes("休み希望（有給）") && (await staff.getByTestId("request-paid-leave").locator("input").isChecked()));
  await staff.screenshot({ path: `${SHOT}/paidexp-wizard.png` });
  await wizard.getByRole("button", { name: "次の月" }).click();
  await wizard.getByRole("button", { name: "15", exact: true }).click();
  await wizard.getByRole("button", { name: "次へ" }).click();
  await wizard.getByRole("button", { name: /申請する/ }).last().click();
  await wizard.waitFor({ state: "detached" });
  log("そのまま有給で申請できる", psql(`select desire || ':' || "usePaidLeave" from "ShiftRequest" where "staffUserId"='${staffId}';`) === "OFF:true");
  await staff.reload();
  await staff.waitForTimeout(1500);
  log("読み込み直しても、申請の画面はまた開かない", (await staff.getByText("シフト希望申請").count()) === 0);

  // ⑥ 期限が切れた後の日は出せない（残りを、切れる分だけにする）
  psql(`delete from "ShiftRequest" where "staffUserId"='${staffId}';`);
  psql(`delete from "PaidLeaveEvent" where "membershipId"='${membershipId}';`);
  grant(3, 3, day("1 days"));
  psql(`update "CompanyMembership" set "paidLeaveBalance"=3 where id='${membershipId}';`);
  await staff.goto(`http://localhost:3000/staff?request=paid-leave&company=${companyId}`);
  await wizard.waitFor();
  await wizard.getByRole("button", { name: "次の月" }).click();
  await wizard.getByRole("button", { name: "15", exact: true }).click();
  await wizard.getByRole("button", { name: "次へ" }).click();
  await wizard.getByRole("button", { name: /申請する/ }).last().click();
  await wizard.getByText("期限が切れているため使えません").waitFor();
  log("期限が切れた後の日は、理由を出して止める", psql(`select count(*) from "ShiftRequest" where "staffUserId"='${staffId}';`) === "0");

  // ⑦ 出勤希望だけの人には「使う」を出さない
  psql(`update "CompanyMembership" set "allowedRequestDesire"='WORK' where id='${membershipId}';`);
  await staff.goto(`http://localhost:3000/staff/contracts/${companyId}`);
  await box.waitFor();
  log("休み希望を出せない人には「使う」が出ない", (await staff.getByTestId("use-paid-leave").count()) === 0);

  console.log(process.exitCode ? "PAID LEAVE EXPIRY SMOKE TEST HAD FAILURES" : "PAID LEAVE EXPIRY SMOKE TEST PASSED");
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
