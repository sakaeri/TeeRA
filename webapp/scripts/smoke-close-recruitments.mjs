import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 募集を締め切る：
// ・オーダーの編集から「募集を締め切る」→ 同じオーダー（業務名・時間が同じ）の他の日も並び、まとめて締め切れる
// ・決まっている人がいる日は、人数上限が決まった人数まで下がる（エントリーはそのまま）
// ・誰も決まっていない日は STOPPED になり、カレンダーから消える
// ・違う内容のオーダーは候補に出ない／選ばなかった日は掲載中のまま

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

const SHOT = "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad";
const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const suffix = Date.now();
const companyName = `締め切り確認株式会社${suffix}`;
// 今日から数日先の日付（同じ月に収まるように、月末に近ければ翌月の頭を使う）
const now = new Date(Date.now() + 9 * 3600e3);
const base = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
if (base.getUTCDate() > 24) base.setUTCMonth(base.getUTCMonth() + 1, 2);
else base.setUTCDate(base.getUTCDate() + 2);
const dayStr = (offset) => {
  const d = new Date(base);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};
const days = [dayStr(0), dayStr(1), dayStr(2)];
const y = base.getUTCFullYear();
const m = base.getUTCMonth() + 1;

try {
  await page.goto("http://localhost:3000/register");
  await fillPersonName(page, "締め切り本部");
  await page.fill("#email", `close-rec-${suffix}@example.com`);
  await page.click("button[type=submit]");
  await page.waitForTimeout(400);
  await page.goto(extractMagicLinkFromLog());
  await page.waitForURL("http://localhost:3000/register/company");
  await page.fill("#name", companyName);
  await page.click("button[type=submit]");
  await page.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='${companyName}';`);

  const ids = days.map((day) =>
    psql(
      `insert into "PublicRecruitment" (id, "companyId", title, date, "startTime", "endTime", "maxEntries", "lockedTee", status, visibility, "createdAt", "updatedAt") ` +
        `values (gen_random_uuid()::text, '${companyId}', '倉庫ピッキング', '${day}', '09:00', '18:00', 3, 0, 'PUBLISHED', 'ORDER', now(), now()) returning id;`,
    ).split("\n")[0],
  );
  // 違う内容（時間が違う）のオーダーは候補に出ない
  const otherId = psql(
    `insert into "PublicRecruitment" (id, "companyId", title, date, "startTime", "endTime", "maxEntries", "lockedTee", status, visibility, "createdAt", "updatedAt") ` +
      `values (gen_random_uuid()::text, '${companyId}', '倉庫ピッキング', '${days[1]}', '13:00', '18:00', 2, 0, 'PUBLISHED', 'ORDER', now(), now()) returning id;`,
  ).split("\n")[0];
  // 2日目に1人決まっている
  const staffId = psql(
    `insert into "User" (id, email, name, "updatedAt") values (gen_random_uuid()::text, 'close-rec-staff-${suffix}@example.com', '決定スタッフ', now()) returning id;`,
  ).split("\n")[0];
  psql(
    `insert into "RecruitmentEntry" (id, "publicRecruitmentId", "staffUserId", status) values (gen_random_uuid()::text, '${ids[1]}', '${staffId}', 'CONFIRMED');`,
  );

  await page.goto(`http://localhost:3000/company/calendar?y=${y}&m=${m}`);
  await page.waitForTimeout(1000);
  const d1 = Number(days[0].slice(8));
  await page.locator(`button:has(> span:text-is("${d1}"))`).first().click();
  await page.waitForTimeout(600);
  const dayModal = page.locator('[data-testid="day-detail-popup"]');
  await dayModal.getByRole("button", { name: /募集一覧/ }).click();
  await dayModal.getByRole("button", { name: "編集" }).first().click();
  await page.waitForTimeout(300);
  await page.getByRole("button", { name: "募集を締め切る" }).last().click();
  const modal = page.getByTestId("close-recruitments-modal");
  await modal.waitFor();
  const dayBoxes = modal.locator('input[aria-label$="を締め切る"]');
  log("編集から開くと、その業務の3日分だけが並ぶ（時間が違うオーダーは出ない）", (await dayBoxes.count()) === 3 && (await modal.getByTestId("close-group").count()) === 1);
  log("最初はこの日だけ選ばれている", (await dayBoxes.nth(0).isChecked()) && !(await dayBoxes.nth(1).isChecked()));
  log("決まっている人数と残りの枠が見える", (await modal.innerText()).includes("1名決定・残り2枠"));
  await modal.getByLabel("倉庫ピッキングをすべて選ぶ").check();
  await dayBoxes.nth(2).uncheck();
  log("ボタンが「2件を締め切る」になる", await modal.getByRole("button", { name: "2件を締め切る" }).isVisible());
  await modal.getByRole("button", { name: "2件を締め切る" }).click();
  await page.waitForTimeout(1200);

  const row = (id) => psql(`select status || ':' || "maxEntries" from "PublicRecruitment" where id='${id}';`);
  log("誰も決まっていない日は STOPPED（上限0）になる", row(ids[0]) === "STOPPED:0");
  log("決まっている人がいる日は上限が決まった人数（1）まで下がり、掲載中のまま", row(ids[1]) === "PUBLISHED:1");
  log("決まっていたエントリーはそのまま", psql(`select status from "RecruitmentEntry" where "publicRecruitmentId"='${ids[1]}';`) === "CONFIRMED");
  log("選ばなかった日は変わらない", row(ids[2]) === "PUBLISHED:3");
  log("時間が違うオーダーは変わらない", row(otherId) === "PUBLISHED:2");

  await page.goto(`http://localhost:3000/company/calendar?y=${y}&m=${m}`);
  await page.waitForTimeout(1000);
  await page.locator(`button:has(> span:text-is("${d1}"))`).first().click();
  await page.waitForTimeout(600);
  log("締め切った日（誰も決まっていない）の募集はカレンダーから消える", !(await page.locator('[data-testid="day-detail-popup"]').innerText()).includes("倉庫ピッキング"));
  await page.getByRole("button", { name: "閉じる" }).first().click();

  // 3日目に別の業務を足す
  const kenpinId = psql(
    `insert into "PublicRecruitment" (id, "companyId", title, date, "startTime", "endTime", "maxEntries", "lockedTee", status, visibility, "createdAt", "updatedAt") ` +
      `values (gen_random_uuid()::text, '${companyId}', '検品', '${days[2]}', '10:00', '15:00', 2, 0, 'PUBLISHED', 'ORDER', now(), now()) returning id;`,
  ).split("\n")[0];
  await page.reload();
  await page.waitForTimeout(1000);

  // カレンダー上部のボタンから：全部の募集が業務ごとに並び、日付で絞って、その日の業務をまとめて締め切る
  await page.getByRole("button", { name: "募集を締め切る" }).first().click();
  const panel = page.getByTestId("close-recruitments-modal");
  await panel.waitFor();
  log("上部のボタンから開くと業務ごとにまとまって並ぶ（3業務）", (await panel.getByTestId("close-group").count()) === 3);
  log("上部のボタンから開いたときは何も選ばれていない", (await panel.locator("input[type=checkbox]:checked").count()) === 0);
  await panel.getByLabel("日付で絞る").selectOption("day");
  await panel.getByLabel("締め切る日").fill(days[2]);
  await page.waitForTimeout(200);
  log("日付を指定すると、その日の募集だけになる（2業務×1日）", (await panel.locator('input[aria-label$="を締め切る"]').count()) === 2);
  await panel.getByLabel("倉庫ピッキングをすべて選ぶ").check();
  await panel.getByLabel("検品をすべて選ぶ").check();
  await page.screenshot({ path: `${SHOT}/close-recruitments.png` });
  await panel.getByRole("button", { name: "2件を締め切る" }).click();
  await page.waitForTimeout(1200);
  log("その日の業務をまとめて締め切れる", row(ids[2]) === "STOPPED:0" && row(kenpinId) === "STOPPED:0");
  log("別の日はそのまま", row(otherId) === "PUBLISHED:2" && row(ids[1]) === "PUBLISHED:1");

  await page.getByRole("button", { name: "募集を締め切る" }).first().click();
  await page.getByLabel("業務で絞る").waitFor();
  const opts = await page.getByLabel("業務で絞る").locator("option").allInnerTexts();
  log("業務で絞る候補に、残りがある業務だけが出る", opts.length === 2 && opts[1].includes("13:00〜18:00"));
  await page.getByRole("button", { name: "✕" }).last().click();

  console.log(process.exitCode ? "CLOSE RECRUITMENTS SMOKE TEST HAD FAILURES" : "CLOSE RECRUITMENTS SMOKE TEST PASSED");
} catch (err) {
  console.error("CLOSE RECRUITMENTS SMOKE TEST FAILED", err);
  process.exitCode = 1;
} finally {
  await browser.close();
}
