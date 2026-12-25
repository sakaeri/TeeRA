import { chromium, devices } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// スマホの幅で、長いメモ（URL・英数字の続く文字・長い名前）を入れても横にはみ出さない
// （依頼主の社内メモ・スタッフの社内メモ・スタッフ側の共有メモ・カレンダーの勤務・業務報告の詳細）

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

const LONG = "https://example.com/very/long/path/without/any/spaces/" + "abcdefghij".repeat(12) + "?q=" + "0123456789".repeat(6);
const MEMO = `駐車場は裏です。\n${LONG}\nAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`;

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ ...devices["iPhone 13"] });
let page = await ctx.newPage();
page.on("dialog", (d) => d.accept());
const adminPage = page;
const staffPage = await (await browser.newContext({ ...devices["iPhone 13"] })).newPage();
const suffix = Date.now();

// 画面（とスクロールする枠）の中で、右にはみ出している要素を探す
async function overflowing(label) {
  await page.waitForTimeout(600);
  const result = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const bad = [];
    // 文字（テキスト）が、切られる枠や画面の右端を越えていないかを見る
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim()) continue;
      const el = node.parentElement;
      range.selectNodeContents(node);
      const r = range.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const cs = getComputedStyle(el);
      if (cs.textOverflow === "ellipsis" || cs.visibility === "hidden") continue;
      // 一番近い「はみ出しを切る枠」の右端（横スクロールする表の中は、わざとなので見ない）
      let clip = vw;
      let intentional = false;
      for (let p = el; p; p = p.parentElement) {
        const pcs = getComputedStyle(p);
        if (pcs.overflowX !== "visible") {
          if (String(p.className).includes("overflow-x-auto") || String(p.className).includes("overflow-x-scroll")) intentional = true;
          // 1行のまま枠で切っている（カレンダーのマスなど、わざと切っている）
          if (pcs.overflowX === "hidden" && cs.whiteSpace === "nowrap") intentional = true;
          clip = Math.min(clip, p.getBoundingClientRect().right);
          break;
        }
      }
      if (intentional) continue;
      if (r.right > clip + 1 && r.left < clip) bad.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 50)} 「${(el.textContent ?? "").trim().slice(0, 20)}」`);
    }
    return { pageScroll: document.documentElement.scrollWidth > vw + 1, bad: bad.slice(0, 4) };
  });
  log(`${label}：横にはみ出さない${result.bad.length ? " → " + result.bad.join(" | ") : ""}`, !result.pageScroll && result.bad.length === 0);
}

try {
  await page.goto("http://localhost:3000/register");
  await fillPersonName(page, "はみ出し担当");
  await page.fill("#email", `mo-admin-${suffix}@example.com`);
  await page.click("button[type=submit]");
  await page.waitForTimeout(400);
  await page.goto(extractMagicLinkFromLog());
  await page.waitForURL("http://localhost:3000/register/company");
  await page.fill("#name", `はみ出し株式会社${suffix}`);
  await page.click("button[type=submit]");
  await page.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='はみ出し株式会社${suffix}';`);
  const adminId = psql(`select id from "User" where email='mo-admin-${suffix}@example.com';`);
  psql(`update "Company" set "agencyEnabled"=true where id='${companyId}';`);
  // スタッフ（本アカウント）を招待
  await page.goto("http://localhost:3000/company/roster");
  await page.getByText("＋スタッフを追加").first().click();
  await page.click("text=本アカウントを招待");
  await page.getByRole("button", { name: "招待URLを発行する" }).click();
  await page.waitForSelector("input[readonly]");
  const inviteUrl = await page.locator("input[readonly]").inputValue();
  await staffPage.goto(inviteUrl);
  await staffPage.click("text=アカウントを作成して参加する");
  await fillPersonName(staffPage, "はみ出しスタッフ");
  await staffPage.fill("#email", `mo-staff-${suffix}@example.com`);
  await staffPage.click("button[type=submit]");
  await staffPage.waitForTimeout(400);
  await staffPage.goto(extractMagicLinkFromLog());
  await staffPage.waitForURL(new RegExp("/invite/"));
  await staffPage.click("text=参加する");
  await staffPage.waitForURL("http://localhost:3000/staff");
  const staffId = psql(`select id from "User" where email='mo-staff-${suffix}@example.com';`);
  const memId = psql(`select id from "CompanyMembership" where "userId"='${staffId}' and "companyId"='${companyId}';`);

  const relId = psql(
    `insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "proxyName", status, "workLocation", "emergencyContact", "createdAt") values (gen_random_uuid()::text, '${companyId}', '${companyId}', 'とても長い名前のゴルフ倶楽部ＡＢＣＤＥＦＧＨＩＪＫＬＭＮＯＰ${suffix}', 'ACTIVE', '${LONG}', '${LONG}', now()) returning id;`,
  );
  psql(`insert into "RelationshipNote" (id, "companyRelationshipId", "companyId", content, "authorUserId", "visibleToStaff") values (gen_random_uuid()::text, '${relId}', '${companyId}', '${MEMO}', '${adminId}', true);`);
  psql(`insert into "StaffNote" (id, "membershipId", content, "authorUserId") values (gen_random_uuid()::text, '${memId}', '${MEMO}', '${adminId}');`);
  psql(`insert into "StaffPlacement" (id, "staffUserId", "companyRelationshipId") values (gen_random_uuid()::text, '${staffId}', '${relId}');`);
  const addShift = (offset) =>
    psql(
      `insert into "Shift" (id, "companyId", "staffUserId", source, "companyRelationshipId", date, "startTime", "endTime", "taskName", note, status, "createdVia", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'CLIENT', '${relId}', (now() at time zone 'Asia/Tokyo')::date + ${offset}, '07:00', '13:00', 'キャディ', '${MEMO}', 'CONFIRMED', 'ASSIGN', now()) returning id;`,
    );
  addShift(1);
  const pastShift = addShift(0);
  psql(
    `insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "approvalStatus", "clockIn", "clockOut", "computedMinutes", comment, "submittedAt", "updatedAt") values (gen_random_uuid()::text, '${pastShift}', '${staffId}', 'WORKED', 'PENDING', now() - interval '6 hours', now(), 360, '${MEMO}', now(), now());`,
  );

  // --- 会社側 ---
  await page.goto(`http://localhost:3000/company/roster?tab=clients&client=${relId}`);
  await page.getByRole("button", { name: "社内メモ" }).click();
  await page.getByText("駐車場は裏です").first().waitFor({ timeout: 15000 });
  await overflowing("依頼主の社内メモ（勤務地・緊急連絡先も）");

  await page.goto(`http://localhost:3000/company/roster?staff=${staffId}`);
  await page.getByRole("button", { name: "社内メモ" }).first().click();
  await page.getByText("駐車場は裏です").first().waitFor({ timeout: 15000 });
  await overflowing("スタッフの社内メモ");

  await page.goto("http://localhost:3000/company");
  await page.waitForLoadState("networkidle");
  await overflowing("会社のホーム");

  await page.goto("http://localhost:3000/company/roster?tab=clients");
  await page.waitForLoadState("networkidle");
  await overflowing("依頼主の一覧");

  await page.goto("http://localhost:3000/company/calendar");
  await page.waitForLoadState("networkidle");
  await overflowing("会社のカレンダー");

  await page.goto("http://localhost:3000/company/settings?tab=workreports");
  await page.waitForLoadState("networkidle");
  await overflowing("業務報告の一覧");
  await page.getByText("はみ出しスタッフ").first().click();
  await page.getByText("駐車場は裏です").first().waitFor({ timeout: 15000 });
  await overflowing("業務報告の詳細（コメント）");

  // --- スタッフ側 ---
  page = staffPage;
  await page.goto("http://localhost:3000/staff");
  await page.waitForLoadState("networkidle");
  await overflowing("スタッフのホーム");

  await page.goto("http://localhost:3000/staff/timecard");
  await page.waitForLoadState("networkidle");
  await overflowing("スタッフの業務報告");

  await page.goto(`http://localhost:3000/staff/contracts/${companyId}`);
  await page.getByText("とても長い名前のゴルフ倶楽部").first().click();
  await page.getByText("駐車場は裏です").first().waitFor({ timeout: 15000 });
  await overflowing("スタッフ側の勤務先の共有メモ");
  page = adminPage;

  console.log(process.exitCode ? "MOBILE OVERFLOW SMOKE TEST HAD FAILURES" : "MOBILE OVERFLOW SMOKE TEST PASSED");
} catch (err) {
  console.error("MOBILE OVERFLOW SMOKE TEST FAILED", err);
  await page.screenshot({ path: "/tmp/smoke-mobile-overflow-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
