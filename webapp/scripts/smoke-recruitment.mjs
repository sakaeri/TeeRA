import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { createRecruitmentViaWizard } from "./_lib/recruitmentWizard.mjs";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { openRecruitmentDay } from "./_lib/recruitmentCalendar.mjs";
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

const adminEmail = `recruit-admin-${Date.now()}@example.com`;
const staffEmail = `recruit-staff-${Date.now()}@example.com`;

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "募集管理者");
  await admin.fill("#email", adminEmail);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", "募集テスト株式会社");
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");

  const companyId = psql(
    `select id from "Company" where name='募集テスト株式会社' order by "createdAt" desc limit 1;`,
  );

  // grant 100 Tee via a consistent ledger entry (stand-in for Stripe/bank charge, task 14)
  psql(
    `update "Company" set "teeBalance" = 100 where id = '${companyId}';` +
      `insert into "TeeLedgerEntry" (id, "companyId", type, amount, "balanceAfter", "createdAt") values (gen_random_uuid()::text, '${companyId}', 'ADJUSTMENT', 100, 100, now());`,
  );

  await admin.click("text=スタッフ名簿");
  await admin.click("text=＋スタッフを追加");
  await admin.click("text=本アカウントを招待");
  await admin.getByRole("button", { name: "招待URLを発行する" }).click();
  await admin.waitForSelector('input[readonly]');
  const inviteUrl = await admin.locator('input[readonly]').inputValue();

  await staff.goto(inviteUrl);
  await staff.click("text=アカウントを作成して参加する");
  await fillPersonName(staff, "募集スタッフ");
  await staff.fill("#email", staffEmail);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(400);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(new RegExp("/invite/"));
  await staff.click("text=参加する");
  await staff.waitForURL("http://localhost:3000/staff");

  // UTC 15〜23時台はJSTと日付がずれるので、JST基準で「今日」を計算する。
  const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
  const today = new Date(Date.now() + JST_OFFSET_MS).toISOString().slice(0, 10);

  // create an order (自社/配属スタッフ限定, free) with maxEntries=3 — no Tee
  // should move until it's later switched to 公開募集.
  await admin.goto("http://localhost:3000/company/calendar");
  await admin.locator("button", { hasText: "＋" }).last().click();
  await admin.getByText("募集を作成").click();
  await admin.waitForSelector("text=募集を作成");
  const bodyBeforeFill = await admin.textContent("body");
  log("order creation form has no 時給/Tee-cap fields", !bodyBeforeFill.includes("時給") && !bodyBeforeFill.includes("残高で賄える"));

  const recruitmentTitle = `キッチンスタッフ募集${Date.now()}`;
  const wizardModal = await createRecruitmentViaWizard(admin, { taskName: recruitmentTitle, counts: [3], confirm: false });
  log("人数の後に確認画面が出てから作成する", (await wizardModal.innerText()).includes("3名"));
  await wizardModal.getByRole("button", { name: /件の募集を作成/ }).click();
  await admin.waitForTimeout(800);

  const balanceAfterCreate = Number(psql(`select "teeBalance" from "Company" where id='${companyId}';`));
  log("order creation does not touch Tee balance (100 -> 100)", balanceAfterCreate === 100);

  // the old bottom-of-calendar 公開募集一覧 panel is gone — remaining-slot
  // count now shows as a pill on the 募集一覧 tab inside the day-detail
  // modal, so open it via the date query param to check.
  await admin.goto(`http://localhost:3000/company/calendar?date=${today}`);
  await admin.waitForTimeout(600);
  let calBody = await admin.locator(".fixed.inset-0.z-20").first().innerText();
  log("recruitment listed with 残り3名", calBody.includes("残り3名"));

  // staff applies — the list row only shows date/company/remaining until
  // tapped open, so locate it via a stable data-testid rather than the
  // 業務内容(title), which is now tucked inside the ▼ detail.
  const recruitmentId = psql(`select id from "PublicRecruitment" where "companyId"='${companyId}' and title='${recruitmentTitle}';`);
  await staff.goto("http://localhost:3000/staff/recruitments");
  await openRecruitmentDay(staff, recruitmentId);
  const recruitmentItem = staff.locator(`[data-testid="recruitment-${recruitmentId}"]`);
  let staffBody = await recruitmentItem.innerText();
  log("staff sees open recruitment", staffBody.includes("募集テスト株式会社"));

  await recruitmentItem.locator("button").first().click();
  await staff.waitForTimeout(200);
  staffBody = await recruitmentItem.innerText();
  log("expanded detail shows 業務内容", staffBody.includes(recruitmentTitle));
  const adminUserId = psql(`select id from "User" where email='${adminEmail}';`);
  const pushEndpoint = `http://127.0.0.1:9/push-test-${Date.now()}`;
  psql(
    `insert into "PushSubscription" (id, "userId", endpoint, p256dh, auth) values (gen_random_uuid()::text, '${adminUserId}', '${pushEndpoint}', 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', 'tBHItJI5svbpez7KI4CCXg');`,
  );
  await recruitmentItem.getByRole("button", { name: "応募する" }).click();
  // 確認のポップアップで「応募する」
  await recruitmentItem.page().locator("div.fixed.inset-0.z-40").getByRole("button", { name: "応募する" }).click();
  await staff.waitForTimeout(800);
  // 応募済みの募集は一覧から消える仕様（他セッションの変更）— バッジで
  // 残すのではなく丸ごと非表示にする。
  log("応募済みの募集は一覧から消える", (await recruitmentItem.count()) === 0);
  // 応募があると、募集を出した会社（チームの無い募集は本部の管理者）へプッシュ通知を送る
  // （管理者の端末として届かない宛先を登録しておき、そこへ送ろうとしたことをログで確かめる）
  const devLog = execSync("tail -c 200000 /tmp/nextdev.log").toString();
  log("応募があると本部の管理者の端末にプッシュ通知を送る", devLog.includes(pushEndpoint));

  const balanceAfterApply = Number(psql(`select "teeBalance" from "Company" where id='${companyId}';`));
  log("balance unchanged on apply (order entries stay free)", balanceAfterApply === 100);

  await admin.reload();
  await admin.waitForTimeout(600);
  calBody = await admin.locator(".fixed.inset-0.z-20").first().innerText();
  log("admin sees 残り2名 after one application", calBody.includes("残り2名"));

  const shiftCount = Number(
    psql(
      `select count(*) from "Shift" where "publicRecruitmentId" is not null and "companyId"='${companyId}';`,
    ),
  );
  log("a Shift row was created for the applicant", shiftCount === 1);

  // 公開募集はやめた：募集の編集に「公開募集に切り替える」は出ず、サーバー側でも受け付けない
  await admin.goto(`http://localhost:3000/company/calendar?date=${today}`);
  await admin.waitForTimeout(600);
  await admin
    .locator(".fixed.inset-0.z-20")
    .first()
    .getByRole("button", { name: /^募集一覧/ })
    .click();
  await admin.waitForTimeout(300);
  await admin.locator(".fixed.inset-0.z-20").first().getByRole("button", { name: "編集" }).click();
  await admin.waitForTimeout(500);
  const editModal = admin.locator(".fixed.inset-0.z-20").nth(1);
  log("募集の編集に「公開募集に切り替える」は出ない", (await editModal.getByRole("button", { name: "公開募集に切り替える" }).count()) === 0);
  log(
    "募集はオーダーのまま・Teeは動かない",
    psql(`select visibility || '|' || "lockedTee" from "PublicRecruitment" where "companyId"='${companyId}' and title='${recruitmentTitle}';`) === "ORDER|0",
  );

  console.log(process.exitCode ? "RECRUITMENT SMOKE TEST HAD FAILURES" : "RECRUITMENT SMOKE TEST PASSED");
} catch (err) {
  console.error("RECRUITMENT SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-recruitment-admin-failure.png" });
  await staff.screenshot({ path: "/tmp/smoke-recruitment-staff-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
