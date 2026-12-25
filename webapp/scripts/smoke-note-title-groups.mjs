import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 社内メモのタイトル：
// ・タイトルを付けて書くと、同じタイトルのメモが1つの塊にまとまり、古い順（時系列）に並ぶ
// ・塊の「＋ 続きを書く」でタイトル入りで書き始められる。最後のメモに「最新」
// ・タイトルなしのメモは今まで通り1件ずつ。あとから「タイトルを付ける」で塊に入れられる（本文は変わらない）
// ・塊は畳める
// ・依頼主の社内メモも同じ

function log(label, ok, detail) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || detail === undefined ? "" : ` → ${detail}`}`);
  if (!ok) process.exitCode = 1;
}
function psql(sql) {
  return execSync(`PGPASSWORD=postgres psql -h localhost -U postgres -d teera -t -A -c "${sql.replace(/"/g, '\\"')}"`)
    .toString()
    .trim()
    .split("\n")[0];
}

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const admin = await (await browser.newContext()).newPage();
const staff = await (await browser.newContext()).newPage();
const suffix = Date.now();
const companyName = `メモ塊株式会社${suffix}`;
const staffEmail = `notegroup-staff-${suffix}@example.com`;

async function openGroup(panel, title) {
  const header = panel.locator("[data-testid=note-group]", { hasText: title }).locator("button[aria-expanded]");
  if ((await header.getAttribute("aria-expanded")) === "false") await header.click();
}

async function writeNote(panel, { title, content, viaContinue }) {
  if (viaContinue) {
    await openGroup(panel, viaContinue);
    await panel.locator("[data-testid=note-group]", { hasText: viaContinue }).getByRole("button", { name: "＋ 続きを書く" }).click();
  }
  else await panel.getByRole("button", { name: "＋メモ作成" }).click();
  const form = admin.locator("div.fixed.inset-0.z-40").last();
  if (title !== undefined) await form.getByTestId("note-title-input").fill(title);
  await form.locator("textarea").fill(content);
  await form.getByRole("button", { name: "作成", exact: true }).click();
  await form.waitFor({ state: "detached" });
  await admin.waitForTimeout(600);
}

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "メモ本部");
  await admin.fill("#email", `notegroup-admin-${suffix}@example.com`);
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
  await fillPersonName(staff, "メモ太郎");
  await staff.fill("#email", staffEmail);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(400);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(/\/invite\//);
  await staff.click("text=参加する");
  await staff.waitForURL("http://localhost:3000/staff");
  const staffUserId = psql(`select id from "User" where email='${staffEmail}';`);
  const membershipId = psql(`select id from "CompanyMembership" where "userId"='${staffUserId}' and "companyId"='${companyId}';`);

  // --- スタッフの社内メモ ---
  await admin.goto("http://localhost:3000/company/roster");
  await admin.reload();
  await admin.locator("tbody tr", { hasText: "メモ太郎" }).click();
  const panel = admin.locator("div.fixed.inset-0.z-30").first();
  await panel.getByRole("button", { name: "社内メモ" }).click();

  await writeNote(panel, { title: "請求書", content: "2026年はAさんにメールで送る" });
  await writeNote(panel, { content: "タイトルなしのメモ" });
  await writeNote(panel, { content: "前から書いてあった連絡先のメモ" });
  log(
    "タイトルが保存される（タイトルなしはnull）",
    psql(`select count(*) from "StaffNote" where "membershipId"='${membershipId}' and title='請求書';`) === "1" &&
      psql(`select count(*) from "StaffNote" where "membershipId"='${membershipId}' and title is null;`) === "2",
  );

  // 続きを書く：タイトルが入った状態で開く
  await openGroup(panel, "請求書");
  await panel.locator("[data-testid=note-group]", { hasText: "請求書" }).getByRole("button", { name: "＋ 続きを書く" }).click();
  let form = admin.locator("div.fixed.inset-0.z-40").last();
  log("「＋ 続きを書く」はタイトル入りで開く", (await form.getByTestId("note-title-input").inputValue()) === "請求書");
  await form.getByRole("button", { name: "閉じる" }).click();
  await writeNote(panel, { content: "翌年からBさんにメールで送る", viaContinue: "請求書" });

  const group = panel.locator("[data-testid=note-group]", { hasText: "請求書" });
  const entries = await group.locator("[data-testid=note-group-entry]").allInnerTexts();
  log("同じタイトルのメモが1つの塊にまとまる（2件）", entries.length === 2, entries.length);
  log("塊の中は新しい順（Bさん→Aさん）", entries[0]?.includes("Bさん") && entries[1]?.includes("Aさん"), JSON.stringify(entries));
  log("「最新」のラベルは出ない", !entries.some((e) => e.includes("最新")));
  const groupHeader = await group.locator("button[aria-expanded]").innerText();
  log("見出しに件数が出て「最終」の日付は出ない", groupHeader.includes("2件") && !groupHeader.includes("最終"), groupHeader);
  log("タイトルなしのメモは1件ずつ並ぶ", (await panel.locator("[data-testid=note-single]").count()) === 2);
  // 一番最近書いた塊が一番上
  const firstItem = panel.locator("[data-testid=note-group], [data-testid=note-single]").first();
  log("最後に書いた塊が一番上", (await firstItem.innerText()).includes("請求書"));

  // あとからタイトルを付ける
  const loose = panel.locator("[data-testid=note-single]", { hasText: "前から書いてあった連絡先のメモ" });
  await loose.getByRole("button", { name: "タイトルを付ける" }).click();
  await loose.getByTestId("note-title-edit").fill("請求書");
  await loose.getByRole("button", { name: "保存" }).click();
  await admin.waitForTimeout(1000);
  const entries2 = await group.locator("[data-testid=note-group-entry]").allInnerTexts();
  log("あとからタイトルを付けると塊に入る（3件）", entries2.length === 3, entries2.length);
  log(
    "本文は変わらない",
    psql(`select count(*) from "StaffNote" where "membershipId"='${membershipId}' and title='請求書' and content='前から書いてあった連絡先のメモ';`) === "1",
  );

  // 塊のタイトルは塊の下の「タイトルを変える」で塊ごと変わる（メモごとの行には出さない）
  log("塊の中のメモには「タイトルを変える」が出ない", (await group.locator("[data-testid=note-group-entry]").getByRole("button", { name: /タイトル/ }).count()) === 0);
  await group.getByRole("button", { name: "タイトルを変える" }).click();
  await group.getByTestId("note-title-edit").fill("請求まわり");
  await group.getByRole("button", { name: "保存" }).click();
  await admin.waitForTimeout(1000);
  log(
    "塊のタイトルを変えると塊のメモ全部が変わる",
    psql(`select count(*) from "StaffNote" where "membershipId"='${membershipId}' and title='請求まわり';`) === "3" &&
      psql(`select count(*) from "StaffNote" where "membershipId"='${membershipId}' and title='請求書';`) === "0",
  );
  const renamed = panel.locator("[data-testid=note-group]", { hasText: "請求まわり" });
  log("変えたタイトルで1つの塊のまま（3件）", (await renamed.locator("[data-testid=note-group-entry]").count()) === 3);

  // 畳める
  await renamed.locator("button[aria-expanded]").click();
  log("塊は畳める", (await renamed.locator("[data-testid=note-group-entry]").count()) === 0);
  await renamed.locator("button[aria-expanded]").click();
  log("もう一度押すと開く", (await renamed.locator("[data-testid=note-group-entry]").count()) === 3);

  // 開き直すと塊は閉じている（タイトルと件数だけ並ぶ）
  await panel.getByRole("button", { name: "稼働履歴" }).click();
  await panel.getByRole("button", { name: "社内メモ" }).click();
  const reopened = panel.locator("[data-testid=note-group]", { hasText: "請求まわり" });
  log(
    "開き直すと塊は閉じている（タイトルと件数だけ）",
    (await reopened.locator("button[aria-expanded]").getAttribute("aria-expanded")) === "false" && (await reopened.locator("[data-testid=note-group-entry]").count()) === 0 && (await reopened.innerText()).includes("3件"),
  );

  // --- 依頼主の社内メモ ---
  const relId = `notegroup-rel-${suffix}`;
  psql(
    `insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "proxyName", status, "createdAt") values ('${relId}', '${companyId}', '${companyId}', 'メモ塊の現場${suffix}', 'ACTIVE', now());`,
  );
  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=依頼主一覧");
  await admin.click(`text=メモ塊の現場${suffix}`);
  const clientPanel = admin.locator("div.fixed.inset-0.z-30").last();
  await clientPanel.getByRole("button", { name: "社内メモ" }).click();
  await writeNote(clientPanel, { title: "請求書", content: "依頼主：2026年はAさん" });
  await writeNote(clientPanel, { content: "依頼主：翌年はBさん", viaContinue: "請求書" });
  const clientEntries = await clientPanel.locator("[data-testid=note-group]", { hasText: "請求書" }).locator("[data-testid=note-group-entry]").allInnerTexts();
  log("依頼主の社内メモも塊にまとまり新しい順", clientEntries.length === 2 && clientEntries[0].includes("Bさん") && clientEntries[1].includes("Aさん"), JSON.stringify(clientEntries));
  log("依頼主のメモにもタイトルが保存される", psql(`select count(*) from "RelationshipNote" where "companyRelationshipId"='${relId}' and title='請求書';`) === "2");

  console.log(process.exitCode ? "NOTE TITLE GROUPS SMOKE TEST HAD FAILURES" : "NOTE TITLE GROUPS SMOKE TEST PASSED");
} catch (err) {
  console.error("NOTE TITLE GROUPS SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-note-groups.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
