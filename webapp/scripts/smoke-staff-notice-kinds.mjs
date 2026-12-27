import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";

// スタッフのお知らせ：何のお知らせかがマークで分かり、開くとその画面へ行けるボタンが出る
const B = "http://localhost:3000";
const s = Date.now();
const id = `nk-${s}`;
const psql = (input) => execSync("PGPASSWORD=postgres psql -h localhost -U postgres -d teera -t -A -q", { input }).toString().trim();
function log(label, ok) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}`);
  if (!ok) process.exitCode = 1;
}

psql(`
  insert into "User"(id, email, name, "emailVerified", "createdAt", "updatedAt") values ('${id}', '${id}@example.com', '確認 花子', true, now(), now());
  insert into "Company"(id, name, "createdAt", "updatedAt") values ('co-${id}', '確認派遣会社', now(), now()), ('old-${id}', 'やめた会社', now(), now());
  insert into "CompanyMembership"(id, "userId", "companyId", role, "createdAt") values ('m-${id}', '${id}', 'co-${id}', 'STAFF', now());
  insert into "AccountActionToken"(id, "tokenHash", kind, "userId", "redirectTo", "expiresAt", "createdAt")
    values ('t-${id}', '${createHash("sha256").update(id).digest("hex")}', 'MAGIC_LINK', '${id}', '/staff', now() + interval '1 hour', now());
  insert into "CompanyAnnouncement"(id, "companyId", title, body, "createdByUserId", "createdAt")
    values ('a-${id}', 'co-${id}', '【給料明細が】年末のお願い', '本文です', '${id}', now());`);
// [文章, 届いた日, 種類, ボタン, 行き先]
const rows = [
  ["12月31日（木）の北ゴルフ場のシフトはなくなりました（休み）。", "2026-12-25", "shift", "カレンダーで見る", "/staff?y=2026&m=12&day=2026-12-31"],
  ["1月5日（火）の勤務先が変わりました：北ゴルフ場 → 南ゴルフ場（08:00〜17:00）", "2026-12-24", "shift", "カレンダーで見る", "/staff?y=2027&m=1&day=2027-01-05"],
  ["12月20日（日）の北ゴルフ場の出勤時間が 08:00〜17:00 から 07:30〜16:30 に変わりました。", "2026-12-19", "shift", "カレンダーで見る", "/staff?y=2026&m=12&day=2026-12-20"],
  ["12月21日（月）の北ゴルフ場の出勤時間は 07:00〜16:00 です。", "2026-12-18", "shift", "カレンダーで見る", "/staff?y=2026&m=12&day=2026-12-21"],
  ["【給料明細が修正されました】\n確認派遣会社の2026年11月分（メニューの「給料明細」から見られます）", "2026-12-04", "payslip", "給料明細を見る", "/staff/payslips"],
  ["【請求書の確認をお願いします】\n確認派遣会社が2026年11月分の請求書を作りました\nメニューの「請求書」から内容を確かめて、「この内容で発行する」を押してください。", "2026-12-03", "invoice", "請求書を見る", `/staff/invoices?company=co-${id}&month=2026-11`],
  ["【請求書の対象月が変わりました】\n確認派遣会社に出した2026年10月分の請求書を、会社が2026年11月分に変えました（金額は変わりません）", "2026-12-02", "invoice", "請求書を見る", `/staff/invoices?company=co-${id}&month=2026-11`],
  ["12/1の業務報告を会社が入力しました", "2026-12-02", "report", "業務報告を見る", "/staff?y=2026&m=12&day=2026-12-01"],
  ["基本給が日給12000円に変更されました（2026-12-01から）", "2026-12-01", "contract", "契約を見る", `/staff/contracts/co-${id}`],
];
rows.forEach(([message, at], i) =>
  psql(`insert into "StaffNotice"(id, "companyId", "staffUserId", message, "createdAt") values ('n${i}-${id}', 'co-${id}', '${id}', '${message}', '${at}T03:00:00Z');`),
);
psql(`
  insert into "StaffNotice"(id, "companyId", "staffUserId", message, "companyAnnouncementId", "createdAt") values ('na-${id}', 'co-${id}', '${id}', '【給料明細が】年末のお願い', 'a-${id}', '2026-11-10');
  insert into "StaffNotice"(id, "companyId", "staffUserId", message, "createdAt") values ('nx-${id}', 'old-${id}', '${id}', '【給料明細が届きました】\nやめた会社の2026年10月分', '2026-11-05');`);

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
try {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })).newPage();
  page.setDefaultTimeout(15000);
  await page.goto(`${B}/magic-link/${id}`);
  await page.waitForURL(`${B}/staff`);
  await page.getByText("お知らせ（未読").waitFor();
  log("ホームの未読にもマークが出る", (await page.locator("main [data-notice-kind]").count()) === 3);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/home.png` });

  await page.goto(`${B}/staff/notices`);
  const item = (title) => page.locator("main li").filter({ hasText: title });
  for (const [message, , kind, label, href] of rows) {
    const title = message.match(/^【([^】]*)】/)?.[1] ?? message;
    const li = item(title);
    await li.getByRole("button").click();
    const link = li.getByRole("link", { name: label });
    await link.waitFor();
    log(`「${title.slice(0, 18)}…」→ ${label}`, (await li.locator("[data-notice-kind]").getAttribute("data-notice-kind")) === kind && (await link.getAttribute("href")) === href);
    log("　「メニューの…から」の説明は出ない", !(await li.innerText()).includes("メニューの"));
    if (process.env.SHOT && kind === "payslip") await page.screenshot({ path: `${process.env.SHOT}/notices.png` });
  }
  const own = item("年末のお願い");
  await own.getByRole("button").click();
  await own.getByText("本文です").waitFor();
  log("会社が書いたお知らせは、題名が何でも「お知らせ」", (await own.locator("[data-notice-kind]").getAttribute("data-notice-kind")) === "announcement" && (await own.getByRole("link").count()) === 0);
  const left = item("やめた会社");
  await left.getByRole("button").click();
  await left.getByText("やめた会社の2026年10月分").waitFor();
  log("やめた会社の明細は開けないので、ボタンを出さない", (await left.getByRole("link").count()) === 0);

  const first = item("12月31日");
  await first.getByRole("button").click();
  await first.getByRole("link", { name: "カレンダーで見る" }).click();
  await page.waitForURL(/day=2026-12-31/);
  await page.getByText("12月31日").first().waitFor();
  log("「カレンダーで見る」で、その日が開く", true);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/day.png` });

  for (const [, , , label, href] of rows) {
    const res = await page.goto(`${B}${href}`);
    log(`行き先が開く（${label}）`, res.status() === 200 && page.url().startsWith(`${B}/staff`));
  }
  console.log(process.exitCode ? "STAFF NOTICE KINDS SMOKE TEST HAD FAILURES" : "STAFF NOTICE KINDS SMOKE TEST PASSED");
} catch (err) {
  console.error("STAFF NOTICE KINDS SMOKE TEST FAILED", err);
  process.exitCode = 1;
} finally {
  await browser.close();
}
