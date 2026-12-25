import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// お知らせの「固定して残す」（宛先「管理者だけ」は管理メモに移した）：
// ・固定したお知らせは、会社側の一覧とスタッフのお知らせのいちばん上に出る（あとから付け外しできる）

function log(label, ok, extra = "") {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok ? "" : ` ${extra}`}`);
  if (!ok) process.exitCode = 1;
}
function psql(sql) {
  return execSync(`PGPASSWORD=postgres psql -h localhost -U postgres -d teera -t -A -c "${sql.replace(/"/g, '\\"')}"`)
    .toString()
    .trim();
}

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const admin = await (await browser.newContext()).newPage();
const staff = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
const suffix = Date.now();
const companyName = `固定お知らせ確認株式会社${suffix}`;
const staffEmail = `pin-staff-${suffix}@example.com`;

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "固定お知らせ本部");
  await admin.fill("#email", `pin-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", companyName);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='${companyName}';`);

  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=＋スタッフを追加");
  await admin.click("text=本アカウントを招待");
  await admin.getByRole("button", { name: "招待URLを発行する" }).click();
  await admin.waitForSelector("input[readonly]");
  const inviteUrl = await admin.locator("input[readonly]").inputValue();
  await staff.goto(inviteUrl);
  await staff.click("text=アカウントを作成して参加する");
  await fillPersonName(staff, "固定確認スタッフ");
  await staff.fill("#email", staffEmail);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(400);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(new RegExp("/invite/"));
  await staff.click("text=参加する");
  await staff.waitForURL(/\/staff/);
  const staffId = psql(`select id from "User" where email='${staffEmail}';`);

  const openTab = async () => {
    await admin.goto("http://localhost:3000/company");
    await admin.getByRole("button", { name: "お知らせ", exact: true }).click();
  };
  const post = async ({ title, audience, pinned = false }) => {
    await openTab();
    await admin.getByRole("button", { name: "＋お知らせを作成" }).click();
    await admin.getByLabel("件名（必須）").fill(title);
    if (audience) await admin.getByLabel("宛先").selectOption({ label: audience });
    if (pinned) await admin.getByLabel(/固定して残す/).check();
    await admin.getByRole("button", { name: "お知らせを出す", exact: true }).click();
    await admin.getByText(/にお知らせしました/).waitFor({ timeout: 15000 });
  };
  const adminTitles = async () => {
    await openTab();
    await admin.locator("#announcements li").first().waitFor();
    return admin.locator("#announcements li button[aria-expanded]").allInnerTexts();
  };
  const staffTitles = async () => {
    await staff.goto("http://localhost:3000/staff/notices");
    await staff.locator("main li").first().waitFor();
    return staff.locator("main li > button").allInnerTexts();
  };
  const editPinned = async (title, value) => {
    await openTab();
    await admin.locator("#announcements li", { hasText: title }).getByRole("button", { name: /を編集$/ }).click();
    const box = admin.getByRole("dialog").getByLabel(/固定して残す/);
    if (value) await box.check();
    else await box.uncheck();
    await admin.getByRole("button", { name: "保存する" }).click();
    await admin.getByRole("dialog").waitFor({ state: "detached" });
  };

  await post({ title: "古いお知らせ" });
  await post({ title: "就業ルール", pinned: true });
  await post({ title: "新しいお知らせ" });

  let titles = await adminTitles();
  log("会社側：固定したお知らせがいちばん上（📌 固定）", titles[0].includes("就業ルール") && titles[0].includes("固定"), JSON.stringify(titles));
  log("会社側：固定以外は新しい順", titles[1].includes("新しいお知らせ") && titles[2].includes("古いお知らせ"), JSON.stringify(titles));
  let st = await staffTitles();
  log("スタッフ：固定したお知らせがいちばん上（📌）", st[0].includes("就業ルール") && st[0].includes("📌"), JSON.stringify(st));

  // 「管理者だけ」は管理メモに移したので、お知らせの宛先には出さない
  await openTab();
  await admin.getByRole("button", { name: "＋お知らせを作成" }).click();
  const audienceOptions = await admin.getByLabel("宛先").locator("option").allInnerTexts();
  log("お知らせの宛先に「管理者だけ」は出ない（管理メモへ）", !audienceOptions.some((o) => o.includes("管理者だけ")), JSON.stringify(audienceOptions));
  await admin.getByRole("dialog", { name: "お知らせを作成" }).getByRole("button", { name: "閉じる" }).click();

  // 付け外し
  await editPinned("就業ルール", false);
  await editPinned("古いお知らせ", true);
  st = await staffTitles();
  log("固定を外す・付けるとスタッフの並びも変わる", st[0].includes("古いお知らせ") && st[1].includes("新しいお知らせ"), JSON.stringify(st));
  log("固定はDBにも残る", psql(`select string_agg(title, ',' order by \"createdAt\") from "CompanyAnnouncement" where "companyId"='${companyId}' and pinned;`) === "古いお知らせ");
  log("スタッフ本人の宛先は変わらない", psql(`select count(*) from "StaffNotice" where "staffUserId"='${staffId}';`) === "3");
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  await browser.close();
}
