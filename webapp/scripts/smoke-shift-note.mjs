import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// シフトを作る時の「スタッフへの備考」が、本人のその日のシフトに出る。
// ・前に書いた備考（社内メモかもしれない）と、募集の題名などは出さない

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
const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 })).newPage();
const s = Date.now();
try {
  await page.goto("http://localhost:3000/register");
  await fillPersonName(page, "担当者");
  await page.fill("#email", `sn-${s}@example.com`);
  await page.click("button[type=submit]");
  await page.waitForTimeout(400);
  await page.goto(extractMagicLinkFromLog());
  await page.waitForURL("http://localhost:3000/register/company");
  await page.fill("#name", `備考確認${s}`);
  await page.click("button[type=submit]");
  await page.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='備考確認${s}';`);
  const staff = (name) => {
    const id = psql(`insert into "User" (id, email, name, "updatedAt") values (gen_random_uuid()::text, 'sn-${name}-${s}@example.com', '${name}', now()) returning id;`);
    psql(`insert into "CompanyMembership" (id, "userId", "companyId", role) values (gen_random_uuid()::text, '${id}', '${companyId}', 'STAFF');`);
    return id;
  };
  const me = staff("備考花子");
  const ym = psql(`select to_char(date_trunc('month', (now() at time zone 'Asia/Tokyo')) + interval '1 month', 'YYYY-MM');`);
  const day = `${ym}-10`;
  const oldDay = `${ym}-12`;
  psql(`insert into "Shift" (id, "companyId", "staffUserId", source, date, "startTime", "endTime", note, status, "createdVia", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${me}', 'INHOUSE', '${oldDay}', '09:00', '15:00', '社内メモ', 'CONFIRMED', 'ASSIGN', now());`);
  psql(`insert into "ShiftRequest" (id, "staffUserId", "companyId", desire, dates, status) values (gen_random_uuid()::text, '${me}', '${companyId}', 'WORK', ARRAY['${day}']::date[], 'PENDING');`);

  // 会社：シフト希望から、備考を書いてシフトを作る
  await page.goto(`http://localhost:3000/company/calendar?date=${day}`);
  await page.locator("li", { hasText: "備考花子さん" }).getByRole("button", { name: "シフト作成" }).click({ timeout: 60000 });
  const modal = page.locator("div.fixed.inset-0.z-20").last();
  await modal.getByRole("button", { name: /社内（自社スタッフとして勤務）/ }).click();
  await modal.getByRole("button", { name: "業務内容を選ばずに次へ" }).click();
  await modal.getByText("スタッフへの備考（任意）").waitFor();
  await modal.locator("textarea").fill("黒い靴で\n集合は裏口");
  await modal.locator("textarea").scrollIntoViewIfNeeded();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/note-company.png` });
  await modal.getByRole("button", { name: "次へ", exact: true }).click();
  await modal.locator("dt", { hasText: "スタッフへの備考" }).waitFor();
  await modal.locator("button.bg-primary").last().click();
  for (let i = 0; i < 40 && psql(`select count(*) from "Shift" where "staffUserId"='${me}' and date='${day}';`) !== "1"; i++) await page.waitForTimeout(250);
  log("書いた備考は、スタッフに見せる印が付いて残る", psql(`select "noteForStaff" from "Shift" where "staffUserId"='${me}' and date='${day}';`) === "t");

  // スタッフ：その日を開くと備考が見える。前に書いた備考は出ない
  const staffPage = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  psql(`insert into "AccountActionToken" (id, "tokenHash", kind, "userId", "redirectTo", "expiresAt", "createdAt") values ('sn-${s}', '${createHash("sha256").update(`sn-${s}`).digest("hex")}', 'MAGIC_LINK', '${me}', '/staff', now() + interval '1 hour', now());`);
  await staffPage.goto(`http://localhost:3000/magic-link/sn-${s}`);
  await staffPage.waitForURL("http://localhost:3000/staff");
  const [y, m] = ym.split("-").map(Number);
  const open = (d) => staffPage.goto(`http://localhost:3000/staff?y=${y}&m=${m}&day=${d}`);
  await open(day);
  await staffPage.getByTestId("shift-note").waitFor({ timeout: 30000 });
  const text = await staffPage.getByTestId("shift-note").innerText();
  log("本人のその日のシフトに、備考が改行のまま出る", text === "備考：黒い靴で\n集合は裏口");
  if (process.env.SHOT) await staffPage.screenshot({ path: `${process.env.SHOT}/note-staff.png` });
  await open(oldDay);
  await staffPage.getByRole("button", { name: /備考確認.*09:00/ }).last().click();
  await staffPage.getByText("所属会社：").waitFor();
  log("前に書いた備考（社内メモかもしれない）は、本人に出ない", !(await staffPage.content()).includes("社内メモ"));

  console.log(process.exitCode ? "SHIFT NOTE SMOKE TEST HAD FAILURES" : "SHIFT NOTE SMOKE TEST PASSED");
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
