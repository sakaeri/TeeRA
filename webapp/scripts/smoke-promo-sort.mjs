import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 販促品の並び順：
// ・会社が↑↓で並べ替えると、スタッフの商品一覧（おすすめ順）がその順番になる
// ・スタッフはポイントが少ない順／多い順／新しい順に切り替えられ、選んだ順番は次に開いても残る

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
const ownerB = await (await browser.newContext()).newPage();
const staffB = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
staffB.on("dialog", (d) => d.accept());
const suffix = Date.now();

try {
  const companyB = await registerCompany(ownerB, `並び順B社${suffix}`, `ps-b-${suffix}@example.com`);

  // B社のスタッフ（A社には所属していない）
  await ownerB.goto("http://localhost:3000/company/roster");
  await ownerB.getByText("＋スタッフを追加").first().click();
  await ownerB.click("text=本アカウントを招待");
  await ownerB.getByRole("button", { name: "招待URLを発行する" }).click();
  await ownerB.waitForSelector("input[readonly]");
  const inviteUrl = await ownerB.locator("input[readonly]").inputValue();
  await staffB.goto(inviteUrl);
  await staffB.click("text=アカウントを作成して参加する");
  await fillPersonName(staffB, "B社スタッフ");
  await staffB.fill("#email", `ps-staff-${suffix}@example.com`);
  await staffB.click("button[type=submit]");
  await staffB.waitForTimeout(400);
  await staffB.goto(extractMagicLinkFromLog());
  await staffB.waitForURL(new RegExp("/invite/"));
  await staffB.click("text=参加する");
  await staffB.waitForURL("http://localhost:3000/staff");
  const staffId = psql(`select id from "User" where email='ps-staff-${suffix}@example.com';`);

  const add = (name, cost, order, minutesAgo) =>
    psql(
      `insert into "PromoItem" (id, "companyId", "imageUrl", name, "pointsCost", stock, "sortOrder", "createdAt") values (gen_random_uuid()::text, '${companyB}', 'https://example.com/x.png', '${name}', ${cost}, 5, ${order}, now() - interval '${minutesAgo} minutes') returning id;`,
    );
  const a = `並びA${suffix}`, b = `並びB${suffix}`, c = `並びC${suffix}`;
  add(a, 50, 1, 30);
  const idB = add(b, 10, 2, 20);
  add(c, 30, 3, 10);

  const staffOrder = async () => {
    const text = await staffB.locator("main").innerText();
    return [a, b, c].map((n) => ({ n, i: text.indexOf(n) })).sort((x, y) => x.i - y.i).map((x) => x.n);
  };
  const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);

  await staffB.goto("http://localhost:3000/staff/points");
  await staffB.getByTestId("promo-sort").waitFor();
  log("最初は会社が決めた順（おすすめ順）", same(await staffOrder(), [a, b, c]));

  // 会社がBを前へ
  await ownerB.goto("http://localhost:3000/company");
  await ownerB.locator("[data-dashboard-tabs]").getByText("販促品", { exact: true }).click();
  const cards = ownerB.getByTestId("admin-promo-item");
  await cards.first().waitFor();
  log("いちばん上の「前へ」は押せない", await cards.first().getByTestId("promo-move-up").isDisabled());
  log("いちばん下の「後ろへ」は押せない", await cards.last().getByTestId("promo-move-down").isDisabled());
  await cards.filter({ hasText: b }).getByTestId("promo-move-up").click();
  await ownerB.waitForFunction((n) => document.querySelector("[data-testid=admin-promo-item]")?.textContent?.includes(n), b, { timeout: 15000 });
  log("会社の一覧で前に動く", (await cards.first().innerText()).includes(b));

  await staffB.reload();
  await staffB.getByTestId("promo-sort").waitFor();
  log("スタッフの一覧も会社が決めた順になる", same(await staffOrder(), [b, a, c]));

  log("会社の一覧の並びがDBに保存される", psql(`select "sortOrder" from "PromoItem" where id='${idB}';`) === "1");

  // スタッフが並べ替え
  await staffB.getByTestId("promo-sort").selectOption("pointsAsc");
  log("ポイントが少ない順", same(await staffOrder(), [b, c, a]));
  await staffB.getByTestId("promo-sort").selectOption("pointsDesc");
  log("ポイントが多い順", same(await staffOrder(), [a, c, b]));
  await staffB.getByTestId("promo-sort").selectOption("newest");
  log("新しい順", same(await staffOrder(), [c, b, a]));
  await staffB.reload();
  await staffB.getByTestId("promo-sort").waitFor();
  await staffB.waitForTimeout(300);
  log("選んだ並び順は次に開いても残る", (await staffB.getByTestId("promo-sort").inputValue()) === "newest" && same(await staffOrder(), [c, b, a]));

  console.log(process.exitCode ? "PROMO SORT SMOKE TEST HAD FAILURES" : "PROMO SORT SMOKE TEST PASSED");
} catch (err) {
  console.error("PROMO SORT SMOKE TEST FAILED", err);
  await staffB.screenshot({ path: "/tmp/smoke-promo-sort-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
