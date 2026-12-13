// カレンダーの年月（〈2026年11月〉の真ん中）を押すと今日の月に戻る（本部・スタッフ）
// ・‹ › で前の月に移ってから押しても、表示が前の月のまま空にならず、今日の月とその予定が出る
import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { loginViaEmail } from "./_lib/login.mjs";

const psql = (sql) => execSync(`PGPASSWORD=postgres psql -h localhost -U postgres -d teera -tAc "${sql.replace(/"/g, '\\"')}"`).toString().trim().split("\n")[0];
const log = (label, ok, detail = "") => {
  console.log(`${ok ? "OK  " : "NG  "} ${label}${ok ? "" : ` ${detail}`}`);
  if (!ok) process.exitCode = 1;
};
const hash = "\\$2b\\$10\\$/mEEG3MjInUs/GTnDFsVM./2.GDR18u06dgvlLCPnc1Xz2kVQRLga"; // password123
const now = new Date(Date.now() + 9 * 3600 * 1000);
const ty = now.getUTCFullYear();
const tm = now.getUTCMonth() + 1;
const todayStr = now.toISOString().slice(0, 10);

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
try {
  const suffix = Date.now();
  const companyId = psql(`insert into "Company" (id, name, "updatedAt") values (gen_random_uuid()::text, '今月に戻る株式会社${suffix}', now()) returning id;`);
  const user = (key, role) => {
    const id = psql(`insert into "User" (id, email, "passwordHash", name, "updatedAt") values (gen_random_uuid()::text, 'cal-today-${key}-${suffix}@example.com', '${hash}', '今月${key}', now()) returning id;`);
    psql(`insert into "CompanyMembership" (id, "userId", "companyId", role, "createdAt") values (gen_random_uuid()::text, '${id}', '${companyId}', '${role}', now());`);
    return id;
  };
  user("admin", "COMPANY_ADMIN");
  const staffId = user("staff", "STAFF");
  // 今日のシフト（今日の月に戻った時に出ること）
  psql(
    `insert into "Shift" (id, "companyId", "staffUserId", source, "createdVia", date, "startTime", "endTime", status, "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'INHOUSE', 'ASSIGN', '${todayStr}', '09:00', '18:00', 'CONFIRMED', now());`,
  );

  for (const [key, path] of [["admin", "/company/calendar"], ["staff", "/staff"]]) {
    const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
    await loginViaEmail(page, `cal-today-${key}-${suffix}@example.com`, "password123");
    await page.goto(`http://localhost:3000${path}`);
    const label = page.getByRole("button", { name: /押すと今月へ/ });
    await label.waitFor();
    // スタッフは今日のシフトの業務報告が開くので閉じる
    await page.waitForTimeout(1500);
    const popup = page.locator("div.fixed.inset-0.z-30");
    if (await popup.count()) await popup.first().getByRole("button", { name: "✕" }).or(popup.first().getByText("✕", { exact: true })).first().click();
    await page.getByRole("button", { name: "前の月" }).click();
    await page.waitForURL(/m=\d+/);
    await page.waitForTimeout(1500);
    const prevText = await label.innerText();
    await label.click();
    await page.waitForURL(new RegExp(`y=${ty}&m=${tm}(&|$)`));
    await page.waitForTimeout(1500);
    const who = key === "admin" ? "本部" : "スタッフ";
    log(`${who}：前の月に移ってから年月を押すと今日の月の表示になる（${prevText}→${ty}年${tm}月）`, (await label.innerText()) === `${ty}年${tm}月`, await label.innerText());
    // 本部はスタッフの名前、スタッフは会社名で予定が出る
    const expected = key === "admin" ? "今月staff" : `今月に戻る株式会社${suffix}`;
    log(`${who}：今日の月の予定が出る（空にならない）`, (await page.getByText(expected).count()) > 0);
    await page.close();
  }
  console.log(process.exitCode ? "CALENDAR TODAY SMOKE TEST HAD FAILURES" : "CALENDAR TODAY SMOKE TEST PASSED");
} catch (err) {
  console.error("CALENDAR TODAY SMOKE TEST FAILED", err);
  process.exitCode = 1;
} finally {
  await browser.close();
}
