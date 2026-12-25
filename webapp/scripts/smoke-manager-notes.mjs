import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// ホームの下のタブ：「やること」「お知らせ」「管理メモ」「販促品」
// ・管理メモ：同じタイトルで塊にまとまる・続きを書く・塊ごとタイトルを変える・削除（固定はない）。マネージャーも書ける。スタッフ・リーダーだけの人は見られない
// ・解決済みは「やること」の下に畳む／注文履歴は「販促品」の中で切り替える

function log(label, ok, detail) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || detail === undefined ? "" : ` → ${detail}`}`);
  if (!ok) process.exitCode = 1;
}
function psql(sql) {
  return execSync(`PGOPTIONS='-c client_min_messages=warning' PGPASSWORD=postgres psql -h localhost -U postgres -d teera -t -A -c "${sql.replace(/"/g, '\\"')}"`)
    .toString()
    .trim()
    .split("\n")[0];
}

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const admin = await (await browser.newContext()).newPage();
const staff = await (await browser.newContext()).newPage();
const suffix = Date.now();
const companyName = `管理メモ株式会社${suffix}`;
const staffEmail = `mgrnote-staff-${suffix}@example.com`;

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "管理本部");
  await admin.fill("#email", `mgrnote-admin-${suffix}@example.com`);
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
  await fillPersonName(staff, "マネ太郎");
  await staff.fill("#email", staffEmail);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(400);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(/\/invite\//);
  await staff.click("text=参加する");
  await staff.waitForURL("http://localhost:3000/staff");
  const staffUserId = psql(`select id from "User" where email='${staffEmail}';`);
  const membershipId = psql(`select id from "CompanyMembership" where "userId"='${staffUserId}' and "companyId"='${companyId}';`);

  void membershipId;

  await admin.goto("http://localhost:3000/company");
  await admin.locator("[data-dashboard-tabs]").getByText("管理メモ", { exact: true }).waitFor();
  const tabs = await admin.locator("[data-dashboard-tabs]").getByRole("button").allInnerTexts();
  log("タブは「やること・お知らせ・管理メモ・販促品」", tabs.join(",") === "やること,お知らせ,管理メモ,販促品", tabs.join(","));
  await admin.locator("[data-dashboard-tabs]").getByText("管理メモ", { exact: true }).click();
  const panel = admin.getByTestId("manager-notes");

  async function write({ title, content, viaContinue }, page = admin) {
    const p = page.getByTestId("manager-notes");
    if (viaContinue) {
      const g = p.locator("[data-testid=note-group]", { hasText: viaContinue });
      if ((await g.locator("button[aria-expanded]").getAttribute("aria-expanded")) === "false") await g.locator("button[aria-expanded]").click();
      await g.getByRole("button", { name: "＋ 続きを書く" }).click();
    }
    else await p.getByRole("button", { name: "＋メモ作成" }).click();
    const form = page.locator("div.fixed.inset-0.z-40").last();
    if (title !== undefined) await form.getByTestId("note-title-input").fill(title);
    await form.locator("textarea").fill(content);
    await form.getByRole("button", { name: "作成", exact: true }).click();
    await form.waitFor({ state: "detached" });
    await page.getByText(content).first().waitFor();
  }
  await write({ title: "寮情報", content: "A寮：〇〇町" });
  await write({ content: "A寮の鍵は事務所の金庫", viaContinue: "寮情報" });
  await write({ title: "給与の締め", content: "毎月20日締め" });
  const dorm = panel.locator("[data-testid=note-group]", { hasText: "寮情報" });
  const entries = await dorm.locator("[data-testid=note-group-entry]").allInnerTexts();
  log("続きを書くと同じ塊の上（新しい順）に入る", entries.length === 2 && entries[0].includes("金庫") && entries[1].includes("A寮："), JSON.stringify(entries));
  log("固定のボタンは出ない", (await panel.getByRole("button", { name: /固定/ }).count()) === 0);
  log("最後に書いた塊がいちばん上", (await panel.locator("[data-testid=note-group], [data-testid=note-single]").first().innerText()).includes("給与の締め"));

  // 塊ごとタイトルを変える
  await dorm.getByRole("button", { name: "タイトルを変える" }).click();
  await dorm.getByTestId("note-title-edit").fill("寮");
  await dorm.getByRole("button", { name: "保存" }).click();
  await admin.waitForTimeout(1000);
  log("塊ごとタイトルが変わる", psql(`select count(*) from "ManagerNote" where "companyId"='${companyId}' and title='寮';`) === "2");

  // マネージャーも見られて書ける
  const teamId = psql(`insert into "Team" (id, "companyId", name) values (gen_random_uuid()::text, '${companyId}', '管理メモ班') returning id;`);
  psql(`insert into "TeamMembership" (id, "teamId", "userId", role) values (gen_random_uuid()::text, '${teamId}', '${staffUserId}', 'TEAM_MANAGER');`);
  await staff.goto("http://localhost:3000/company");
  await staff.locator("[data-dashboard-tabs]").getByText("管理メモ", { exact: true }).click();
  log("マネージャーにも管理メモが見える", (await staff.getByTestId("manager-notes").innerText()).includes("給与の締め"));
  await write({ title: "給与の締め", content: "マネージャーからの追記" }, staff);
  log("マネージャーも書ける", psql(`select count(*) from "ManagerNote" where "companyId"='${companyId}' and "authorUserId"='${staffUserId}';`) === "1");

  // リーダーだけの人は見られない
  psql(`update "TeamMembership" set role='TEAM_LEADER' where "userId"='${staffUserId}' and "teamId"='${teamId}';`);
  await staff.goto("http://localhost:3000/company");
  await staff.waitForLoadState("networkidle");
  log("リーダーだけの人には管理メモのタブが出ない", (await staff.locator("[data-dashboard-tabs]").getByText("管理メモ", { exact: true }).count()) === 0);

  // 削除
  await admin.reload();
  await admin.locator("[data-dashboard-tabs]").getByText("管理メモ", { exact: true }).click();
  const closedGroup = panel.locator("[data-testid=note-group]", { hasText: "給与の締め" });
  log("開き直すと塊は閉じている（タイトルと件数だけ）", (await closedGroup.locator("button[aria-expanded]").getAttribute("aria-expanded")) === "false" && (await closedGroup.locator("[data-testid=note-group-entry]").count()) === 0);
  await closedGroup.locator("button[aria-expanded]").click();
  const target = panel.locator("[data-testid=note-group-entry]", { hasText: "マネージャーからの追記" });
  await target.getByRole("button", { name: "削除" }).click();
  await admin.getByRole("button", { name: "削除する" }).click();
  await admin.waitForTimeout(1000);
  log("削除できる", psql(`select count(*) from "ManagerNote" where "companyId"='${companyId}' and content='マネージャーからの追記';`) === "0");

  // 販促品の中で注文履歴に切り替える
  await admin.locator("[data-dashboard-tabs]").getByText("販促品", { exact: true }).click();
  await admin.getByTestId("promo-switch").getByRole("tab", { name: "注文履歴" }).click();
  log("販促品の中で「注文履歴」に切り替えられる", await admin.getByText("発送待ちをPDF出力").isVisible());

  console.log(process.exitCode ? "MANAGER NOTES SMOKE TEST HAD FAILURES" : "MANAGER NOTES SMOKE TEST PASSED");
} catch (err) {
  console.error("MANAGER NOTES SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-manager-notes.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
