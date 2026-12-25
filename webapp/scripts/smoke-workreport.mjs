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

const adminEmail = `wr-admin-${Date.now()}@example.com`;
const staffEmail = `wr-staff-${Date.now()}@example.com`;
// UTC 15〜23時台はJSTと日付がずれるので、JST基準で「今日」を計算する。
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const today = new Date(Date.now() + JST_OFFSET_MS).toISOString().slice(0, 10);

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "業務報告管理者");
  await admin.fill("#email", adminEmail);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", "業務報告テスト株式会社");
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");

  await admin.click("text=スタッフ名簿");
  await admin.click("text=＋スタッフを追加");
  await admin.click("text=本アカウントを招待");
  await admin.getByRole("button", { name: "招待URLを発行する" }).click();
  await admin.waitForSelector('input[readonly]');
  const inviteUrl = await admin.locator('input[readonly]').inputValue();

  await staff.goto(inviteUrl);
  await staff.click("text=アカウントを作成して参加する");
  await fillPersonName(staff, "業務報告スタッフ");
  await staff.fill("#email", staffEmail);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(400);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(new RegExp("/invite/"));
  await staff.click("text=参加する");
  await staff.waitForURL("http://localhost:3000/staff");

  // admin assigns a shift for today
  await admin.goto("http://localhost:3000/company/calendar");
  await admin.locator("button", { hasText: "＋" }).last().click();
  await admin.getByText("シフトを作成").click();
  const assignModal1 = admin.locator("div.fixed.inset-0.z-20").last();
  await assignModal1.getByRole("button", { name: "社内（自社スタッフとして勤務）" }).click();
  await assignModal1.getByRole("button", { name: "＋ 新しい業務内容を追加する" }).click();
  await assignModal1.locator('input[placeholder*="業務内容"]').fill("通常業務");
  await assignModal1.getByRole("button", { name: "この業務内容を追加して次へ" }).click();
  await admin.waitForTimeout(300);
  await assignModal1.getByRole("button", { name: "業務報告スタッフ" }).click();
  await assignModal1.getByRole("button", { name: "次へ" }).click();
  await admin.waitForTimeout(300);
  await assignModal1.getByRole("button", { name: /件のシフトを作成/ }).click();
  await admin.waitForTimeout(800);

  // staff: clock in, clock out, submit report
  await staff.goto("http://localhost:3000/staff/timecard");
  let staffBody = await staff.textContent("body");
  log("staff sees today's shift", staffBody.includes(today));

  await staff.getByRole("button", { name: "勤務開始" }).click();
  await staff.waitForTimeout(600);
  staffBody = await staff.textContent("body");
  log("shows 勤務終了 button after clock-in", staffBody.includes("勤務終了"));

  // 出勤を押しただけ（未提出）の打刻は、本部の未承認一覧・ダッシュボードの
  // 「業務報告未承認」に出てはいけない（打刻時点でPENDINGの行が作られるため）。
  await admin.goto("http://localhost:3000/company/settings?tab=workreports");
  // textContentだとページに埋め込まれたデータ（スタッフ一覧など）まで拾う
  // ため、画面に表示されている文字だけを見る。
  let adminBodyBeforeSubmit = await admin.innerText("body");
  log("clock-in only is not listed as a pending report", !adminBodyBeforeSubmit.includes("業務報告スタッフ"));
  await admin.goto("http://localhost:3000/company");
  adminBodyBeforeSubmit = await admin.innerText("body");
  log("dashboard has no work report todo before submit", !adminBodyBeforeSubmit.includes("未承認の業務報告が"));

  // 出勤・退勤がほぼ同時（同じ分内）だと、分単位に丸められる打刻修正の
  // 仕組み上「実働0分」＝無効な時間帯として提出できなくなる（他セッション
  // の変更で提出ボタンが無効化されるようになった）ため、出勤時刻を確実に
  // 数時間前へ動かしてから退勤する（他のsmoke-*.mjsと同じ対策）。
  const staffUserId = psql(`select id from "User" where email='${staffEmail}';`);
  psql(`update "WorkReport" set "clockIn" = now() - interval '8 hours' where "staffUserId"='${staffUserId}';`);
  await staff.reload();
  await staff.waitForTimeout(400);

  // 勤務中に休憩を入れておき、「勤務終了」で退勤と同時に提出される
  await staff.getByRole("button", { name: "60分" }).click();
  await staff.waitForTimeout(400);
  log(
    "勤務中に入れた休憩がその場で保存される",
    psql(`select "breakMinutes" from "WorkReport" where "staffUserId"='${staffUserId}';`) === "60",
  );
  await staff.getByRole("button", { name: "勤務終了" }).click();
  await staff.getByText("業務報告を提出しました").first().waitFor({ timeout: 15000 });
  await staff.getByRole("button", { name: "修正する" }).waitFor({ timeout: 15000 });
  staffBody = await staff.textContent("body");
  log("「勤務終了」だけで提出され、承認待ちになる（今日のシフトに残り、修正ボタンが見える）", staffBody.includes("承認待ち"));
  log(
    "提出された報告に休憩60分が入っている",
    psql(`select "breakMinutes" || '|' || ("submittedAt" is not null) from "WorkReport" where "staffUserId"='${staffUserId}';`) === "60|true",
  );

  // 承認されるまでは修正できる（会社への通知は重ねて送らない）
  await staff.getByRole("button", { name: "修正する" }).click();
  await staff.getByRole("button", { name: "45分" }).click();
  await staff.getByRole("button", { name: "修正して提出する" }).click();
  await staff.getByText("業務報告を修正しました").first().waitFor({ timeout: 15000 });
  log(
    "承認前なら休憩を直して出し直せる",
    psql(`select "breakMinutes" from "WorkReport" where "staffUserId"='${staffUserId}';`) === "45",
  );

  // admin: approve
  await admin.goto("http://localhost:3000/company/settings?tab=workreports");
  let adminBody = await admin.textContent("body");
  log("admin sees pending report", adminBody.includes("業務報告スタッフ"));

  await admin.getByRole("button", { name: "承認する" }).click();
  await admin.waitForTimeout(800);
  adminBody = await admin.textContent("body");
  log("queue empty after approval", adminBody.includes("承認待ちの業務報告はありません"));

  const pointsBalance = psql(
    `select "balanceAfter" from "StaffPointsLedgerEntry" spl join "User" u on u.id=spl."staffUserId" where u.email='${staffEmail}' order by spl."createdAt" desc limit 1;`,
  );
  log("staff earned 1 point on approval", pointsBalance === "1");

  console.log(process.exitCode ? "WORK REPORT SMOKE TEST HAD FAILURES" : "WORK REPORT SMOKE TEST PASSED");
} catch (err) {
  console.error("WORK REPORT SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-workreport-admin-failure.png" });
  await staff.screenshot({ path: "/tmp/smoke-workreport-staff-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
