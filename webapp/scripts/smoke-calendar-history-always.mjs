import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 会社カレンダー：取り消したシフトの「変更履歴」は「キャンセル済みも表示」に関係なく日の詳細に出る
function log(label, ok) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}`);
  if (!ok) process.exitCode = 1;
}
function psql(sql) {
  return execSync(`PGPASSWORD=postgres psql -h localhost -U postgres -d teera -t -A -c "${sql.replace(/"/g, '\\"')}"`)
    .toString().split("\n").filter((l) => !/^(INSERT|UPDATE|DELETE)\s/.test(l)).join("\n").trim();
}

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const page = await (await browser.newContext({ viewport: { width: 420, height: 900 } })).newPage();
const suffix = Date.now();
try {
  await page.goto("http://localhost:3000/register");
  await fillPersonName(page, "履歴担当");
  await page.fill("#email", `ch-admin-${suffix}@example.com`);
  await page.click("button[type=submit]");
  await page.waitForTimeout(400);
  await page.goto(extractMagicLinkFromLog());
  await page.waitForURL("http://localhost:3000/register/company");
  await page.fill("#name", `履歴株式会社${suffix}`);
  await page.click("button[type=submit]");
  await page.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='履歴株式会社${suffix}';`);
  const staffId = psql(`insert into "User" (id, email, name, "isProxy", "createdAt", "updatedAt") values (gen_random_uuid()::text, 'ch-staff-${suffix}@example.com', '履歴スタッフ', true, now(), now()) returning id;`);
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role, "createdAt") values (gen_random_uuid()::text, '${staffId}', '${companyId}', 'STAFF', now());`);
  const staff2 = psql(`insert into "User" (id, email, name, "isProxy", "createdAt", "updatedAt") values (gen_random_uuid()::text, 'ch-staff2-${suffix}@example.com', '別のスタッフ', true, now(), now()) returning id;`);
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role, "createdAt") values (gen_random_uuid()::text, '${staff2}', '${companyId}', 'STAFF', now());`);
  const date = psql(`select ((now() at time zone 'Asia/Tokyo')::date + 3)::text;`);
  const shiftId = psql(`insert into "Shift" (id, "companyId", "staffUserId", source, date, "startTime", "endTime", "taskName", status, "createdVia", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'INHOUSE', '${date}', '07:00', '13:00', 'キャディ', 'CANCELLED', 'ASSIGN', now()) returning id;`);
  psql(`insert into "ShiftCancellation" (id, "shiftId", "cancelledByCompanyId", source, "feeAmount", note, "createdAt") values (gen_random_uuid()::text, '${shiftId}', '${companyId}', 'CLIENT_REPORTED', 0, '', now());`);

  for (const [who, st, en] of [[staffId, "14:00", "18:00"], [staff2, "07:00", "13:00"]]) {
    psql(`insert into "Shift" (id, "companyId", "staffUserId", source, date, "startTime", "endTime", "taskName", status, "createdVia", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${who}', 'INHOUSE', '${date}', '${st}', '${en}', 'キャディ', 'SUPERSEDED', 'ASSIGN', now());`);
  }
  // 絞り込みなし：同じ人の履歴は1枚のカードにまとまる
  await page.goto(`http://localhost:3000/company/calendar?month=${date.slice(0, 7)}&date=${date}`);
  await page.getByText(/変更履歴（3件）/).click({ timeout: 30000 });
  await page.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/cal-history-cards.png" });
  const cards = page.locator("li.bg-gray-50");
  log("同じ人の履歴は1枚にまとまる（2人で2枚）", (await cards.count()) === 2);
  await page.goto(`http://localhost:3000/company/calendar?month=${date.slice(0, 7)}&date=${date}&staff=${staffId}`);
  await page.getByText("この日のシフトはありません").waitFor({ timeout: 30000 });
  const hist = page.getByText(/変更履歴（2件）/);
  log("キャンセル済みを隠していても変更履歴が出る", await hist.isVisible());
  await hist.click();
  log("開くと取り消したシフトが分かる", await page.getByText("履歴スタッフ").first().isVisible());
  // キャンセルのメモは小さい「＋メモ」だけ。押すと書けて、外れると保存されてメモの文字になる
  const note = page.getByTestId("cancellation-note");
  log("メモはふだん「＋メモ」だけ", (await note.innerText()).trim() === "＋メモ");
  await page.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/cal-note-closed.png" });
  await note.click();
  await page.locator("[data-testid=cancellation-note] textarea").fill("前日に電話で取消");
  await page.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/cal-note-editing.png" });
  await page.getByText("この日のシフトはありません").click();
  await page.waitForTimeout(1500);
  const savedNote = psql(`select note from "ShiftCancellation" where "shiftId"='${shiftId}';`);
  log("メモが保存される", savedNote === "前日に電話で取消");
  log("保存後はメモの文字だけ小さく出る", (await note.innerText()).trim() === "メモ：前日に電話で取消");
  await page.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/cal-history.png" });
} finally {
  await browser.close();
}
