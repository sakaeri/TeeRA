import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// お気に入り（❤️）：
// ・スタッフは商品に❤️を付け外しでき、「お気に入り」の欄に出る。いちばん近い目標が上に1つ出る
// ・会社には人数だけが出る（誰が押したかは出ない）。フリー掲載は自社の人数も分けて出る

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

async function registerCompany(page, name, email) {
  await page.goto("http://localhost:3000/register");
  await fillPersonName(page, "販促担当");
  await page.fill("#email", email);
  await page.click("button[type=submit]");
  await page.waitForTimeout(400);
  await page.goto(extractMagicLinkFromLog());
  await page.waitForURL("http://localhost:3000/register/company");
  await page.fill("#name", name);
  await page.click("button[type=submit]");
  await page.waitForURL("http://localhost:3000/company");
  return psql(`select id from "Company" where name='${name}';`);
}

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const ownerA = await (await browser.newContext()).newPage();
const ownerB = await (await browser.newContext()).newPage();
const staffB = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
staffB.on("dialog", (d) => d.accept());
const suffix = Date.now();

try {
  const companyA = await registerCompany(ownerA, `お気A社${suffix}`, `pf-a-${suffix}@example.com`);
  const companyB = await registerCompany(ownerB, `お気B社${suffix}`, `pf-b-${suffix}@example.com`);

  // B社のスタッフ（A社には所属していない）
  await ownerB.goto("http://localhost:3000/company/roster");
  await ownerB.getByText("＋スタッフを追加").first().click();
  await ownerB.click("text=招待URLを送る");
  await ownerB.getByRole("button", { name: "招待URLを発行する" }).click();
  await ownerB.waitForSelector("input[readonly]");
  const inviteUrl = await ownerB.locator("input[readonly]").inputValue();
  await staffB.goto(inviteUrl);
  await staffB.click("text=アカウントを作成して参加する");
  await fillPersonName(staffB, "B社スタッフ");
  await staffB.fill("#email", `pf-staff-${suffix}@example.com`);
  await staffB.click("button[type=submit]");
  await staffB.waitForTimeout(400);
  await staffB.goto(extractMagicLinkFromLog());
  await staffB.waitForURL(new RegExp("/invite/"));
  await staffB.click("text=参加する");
  await staffB.waitForURL("http://localhost:3000/staff");
  const staffId = psql(`select id from "User" where email='pf-staff-${suffix}@example.com';`);
  psql(`insert into "StaffPointsLedgerEntry" (id, "staffUserId", type, points, "balanceAfter", "createdAt") values (gen_random_uuid()::text, '${staffId}', 'EARN_REPORT_APPROVAL', 70, 70, now());`);

  const addItem = (companyId, name, visibility, cost, stock) =>
    psql(
      `insert into "PromoItem" (id, "companyId", "imageUrl", name, "pointsCost", stock, visibility, "createdAt") values (gen_random_uuid()::text, '${companyId}', '', '${name}', ${cost}, ${stock}, '${visibility}', now()) returning id;`,
    );
  const watch = `腕時計${suffix}`, towel = `タオル${suffix}`, sold = `売切${suffix}`, cap = `他社キャップ${suffix}`;
  const watchId = addItem(companyB, watch, "OWN_STAFF", 100, 1);
  const towelId = addItem(companyB, towel, "OWN_STAFF", 50, 5);
  addItem(companyB, sold, "OWN_STAFF", 10, 0);
  const capId = addItem(companyA, cap, "PUBLIC", 300, 5);
  const count = (id) => Number(psql(`select count(*) from "PromoFavorite" where "promoItemId"='${id}';`));
  const until = async (fn) => {
    for (let i = 0; i < 40; i++) {
      if (await fn()) return true;
      await new Promise((r) => setTimeout(r, 250));
    }
    return false;
  };

  await staffB.goto("http://localhost:3000/staff/points");
  const list = staffB.getByTestId("promo-list");
  await list.waitFor();
  const heart = (name) => list.locator("li", { hasText: name }).getByRole("button", { name: "お気に入り" });
  log("最初は目標が出ない", (await staffB.getByTestId("promo-goal").count()) === 0);
  await staffB.getByRole("button", { name: "お気に入り", exact: true }).filter({ hasText: "お気に入り" }).click();
  log("空の時は押し方が出る", await staffB.getByText("欲しい商品の♡を押すと、ここに出ます。").isVisible());
  await staffB.getByRole("button", { name: "商品一覧" }).click();

  for (const n of [watch, sold, cap]) await heart(n).click();
  log("押すと色が変わる", (await heart(watch).getAttribute("aria-pressed")) === "true");
  log("押しても詳細は開かない", (await staffB.getByText("貯めると交換できます").count()) === 0);
  log("保存される", await until(() => count(watchId) === 1 && count(capId) === 1));
  const goal = staffB.getByTestId("promo-goal");
  log("目標は、在庫切れを飛ばしていちばん近い物", (await goal.innerText()).includes(watch) && (await goal.innerText()).includes("あと30pt"));

  // 詳細からも付けられる
  await list.getByText(towel).click();
  await staffB.getByRole("button", { name: "この内容で交換する" }).waitFor();
  await staffB.locator(".fixed").getByRole("button", { name: "お気に入り" }).click();
  log("詳細からも保存される", await until(() => count(towelId) === 1));
  await staffB.getByRole("button", { name: "✕" }).click();
  log("届いている物は「交換できます」", (await goal.innerText()).includes(towel) && (await goal.innerText()).includes("交換できます"));

  await staffB.reload();
  await goal.waitFor();
  if (process.env.SHOT) await staffB.screenshot({ path: `${process.env.SHOT}/fav-list.png`, fullPage: true });
  await staffB.getByRole("button", { name: "お気に入り", exact: true }).filter({ hasText: "お気に入り" }).click();
  const rows = staffB.getByTestId("promo-favorites").locator("li");
  const texts = await rows.allInnerTexts();
  log("読み込み直しても残り、ポイントが少ない順に並ぶ", [sold, towel, watch, cap].every((n, i) => texts[i]?.includes(n)) && texts.length === 4);
  log("在庫切れ・あと何pt が出る", texts[0].includes("在庫切れ") && texts[2].includes("あと30pt") && texts[3].includes("あと230pt"));
  if (process.env.SHOT) await staffB.screenshot({ path: `${process.env.SHOT}/fav-tab.png`, fullPage: true });
  await rows.filter({ hasText: towel }).getByRole("button", { name: "お気に入り" }).click();
  log("外すと欄から消える", (await rows.count()) === 3 && (await until(() => count(towelId) === 0)));

  // 会社側
  const stats = async (page, name) => {
    await page.goto("http://localhost:3000/company");
    await page.locator("[data-dashboard-tabs]").getByText("販促品", { exact: true }).click();
    return (await page.getByTestId("admin-promo-item").filter({ hasText: name }).getByTestId("promo-stats").innerText()).replace(/\s+/g, " ");
  };
  log("会社に人数と交換の回数が出る", (await stats(ownerB, watch)) === "1人 交換 0回");
  if (process.env.SHOT) {
    await ownerB.setViewportSize({ width: 390, height: 844 });
    await ownerB.screenshot({ path: `${process.env.SHOT}/fav-company.png`, fullPage: true });
    await ownerB.setViewportSize({ width: 1280, height: 720 });
  }
  log("フリー掲載は、自社の人数を分けて出す", (await stats(ownerA, cap)) === "1人（自社0人） 交換 0回");
  log("誰が押したかは会社に出ない", !(await ownerA.content()).includes(staffId) && !(await ownerA.content()).includes("B社スタッフ"));

  // 辞めた人の❤️は数えない（自社スタッフのみの商品）
  psql(`delete from "CompanyMembership" where "userId"='${staffId}' and "companyId"='${companyB}';`);
  log("辞めた人の分は数えない", (await stats(ownerB, watch)) === "0人 交換 0回");

  console.log(process.exitCode ? "PROMO FAVORITES SMOKE TEST HAD FAILURES" : "PROMO FAVORITES SMOKE TEST PASSED");
} catch (err) {
  console.error("PROMO FAVORITES SMOKE TEST FAILED", err);
  await staffB.screenshot({ path: "/tmp/smoke-promo-favorites-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
