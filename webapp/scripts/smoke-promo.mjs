import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

function log(label, ok) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}`);
  if (!ok) process.exitCode = 1;
}
function psql(sql) {
  return execSync(
    `PGPASSWORD=postgres psql -h localhost -U postgres -d teera -t -A -c "${sql.replace(/"/g, '\\"')}"`,
  )
    .toString()
    .trim();
}

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const adminCtx = await browser.newContext();
const admin = await adminCtx.newPage();
const staffCtx = await browser.newContext();
const staff = await staffCtx.newPage();

const adminEmail = `promo-admin-${Date.now()}@example.com`;
const staffEmail = `promo-staff-${Date.now()}@example.com`;
const today = new Date().toISOString().slice(0, 10);

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "販促品管理者");
  await admin.fill("#email", adminEmail);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", "販促品テスト株式会社");
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");

  const companyId = psql(
    `select cm."companyId" from "CompanyMembership" cm join "User" u on cm."userId"=u.id where u.email='${adminEmail}';`,
  );

  // seed a promo item directly (Blob upload token isn't available in this
  // local sandbox — the /api/upload route itself is unchanged by this UI
  // redesign and already verified working in production)
  psql(
    `insert into "PromoItem" (id, "companyId", "imageUrl", "imageUrl2", "imageUrl3", "imageUrl4", "imageUrl5", name, "pointsCost", stock, description, "createdAt") ` +
      `values (gen_random_uuid()::text, '${companyId}', 'https://example.com/mug1.png', 'https://example.com/mug2.png', 'https://example.com/mug3.png', 'https://example.com/mug4.png', 'https://example.com/mug5.png', 'オリジナルタオル', 1, 2, '夏用タオル', now());`,
  );
  const itemId = psql(`select id from "PromoItem" where "companyId"='${companyId}' and name='オリジナルタオル';`);

  // admin: item appears in list
  await admin.goto("http://localhost:3000/company");
  await admin.locator("[data-dashboard-tabs]").getByText("販促品", { exact: true }).click();
  let body = await admin.textContent("body");
  log("seeded promo item appears in list", body.includes("オリジナルタオル"));

  // admin: 編集を押さなくても、画像や名前を押すと詳細が見られる
  await admin.getByTestId("admin-promo-open").click();
  const detail = admin.getByRole("dialog", { name: "オリジナルタオル" });
  await detail.waitFor();
  const detailText = await detail.innerText();
  log("詳細にポイント・残り・掲載先・説明が出る", ["1pt", "残2個", "自社スタッフのみ", "夏用タオル"].every((w) => detailText.includes(w)));
  log("詳細で画像5枚が見られる", (await detail.getByTestId("promo-image-slider").locator("img").count()) === 5);
  log("詳細には入力欄が無い（見るだけ）", (await detail.locator("input, textarea, select").count()) === 0);
  if (process.env.SHOT) {
    await admin.setViewportSize({ width: 390, height: 844 });
    await admin.screenshot({ path: `${process.env.SHOT}/promo-detail.png` });
    await admin.setViewportSize({ width: 1280, height: 720 });
  }
  await detail.getByRole("button", { name: "閉じる" }).click();
  log("詳細を閉じられる", (await detail.count()) === 0);
  await admin.getByTestId("admin-promo-open").click();
  await detail.getByRole("button", { name: "編集" }).click();
  log("詳細から編集画面を開ける", (await admin.getByRole("heading", { name: /販促品を編集/ }).isVisible()) && (await detail.count()) === 0);
  await admin.reload();
  await admin.locator("[data-dashboard-tabs]").getByText("販促品", { exact: true }).click();

  // admin: edit modal opens pre-filled, edit name, save
  await admin.getByRole("button", { name: "編集" }).click();
  await admin.waitForTimeout(300);
  body = await admin.textContent("body");
  log("edit modal pre-filled", body.includes("販促品を編集") && body.includes("夏用タオル"));
  // 「i」に登録できない商品（お酒・たばこ等）と税金の注意が入っている
  await admin.locator("h3", { hasText: "販促品を編集" }).getByRole("button", { name: "説明を見る" }).click();
  const rules = (await admin.getByTestId("promo-rules").textContent()) ?? "";
  log("「i」に登録できない商品（お酒・たばこ・医薬品・金券）が書いてある", ["お酒", "たばこ", "医薬品", "金券"].every((w) => rules.includes(w)));
  log("「i」に現物給与の注意が書いてある", (await admin.getByTestId("info-popup").textContent()).includes("現物給与"));
  await admin.getByTestId("info-popup").getByRole("button", { name: "閉じる" }).last().click();

  // 画像は最大5枚。お知らせの添付と同じく並べて表示し、✕で外せる（5枚あると追加できない）
  log("編集画面に登録済みの画像が5枚並ぶ", (await admin.locator("img[alt^='商品画像']").count()) === 5);
  log("5枚あると「画像を添付」は押せない", await admin.getByRole("button", { name: /画像を添付/ }).isDisabled());
  await admin.getByRole("button", { name: "商品画像5を外す" }).click();
  log("✕で外すと4枚になり、また添付できる", (await admin.locator("img[alt^='商品画像']").count()) === 4 && !(await admin.getByRole("button", { name: /画像を添付/ }).isDisabled()));

  await admin.fill('input[placeholder="例：オリジナルタオル"]', "オリジナルタオルSサイズ");
  await admin.getByRole("button", { name: "保存する" }).click();
  await admin.waitForTimeout(600);
  body = await admin.textContent("body");
  log("edit saved, new name shown in list", body.includes("オリジナルタオルSサイズ"));
  log(
    "外した画像は保存すると消える（4枚目まで残る）",
    psql(`select coalesce("imageUrl4",'') || '|' || coalesce("imageUrl5",'') from "PromoItem" where id='${itemId}';`) === "https://example.com/mug4.png|",
  );

  // 新しく登録する時は「登録できない商品ではありません」に✅しないと保存できない（記録が残る）
  await admin.route("**/api/upload", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ url: "https://example.com/new-item.png" }) }),
  );
  await admin.getByRole("button", { name: "＋販促品を登録" }).click();
  await admin.locator('input[type="file"]').first().setInputFiles({
    name: "item.png",
    mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"),
  });
  await admin.locator("img[alt^='商品画像']").first().waitFor();
  await admin.fill('input[placeholder="例：オリジナルタオル"]', "ロゴ入りボールペン");
  await admin.fill('input[placeholder="例：500"]', "100");
  await admin.fill('input[placeholder="例：20"]', "10");
  const check = admin.getByLabel("お酒・たばこ・医薬品・金券など、登録できない商品ではありません");
  log("新規登録に「登録できない商品ではありません」の✅がある", (await check.count()) === 1);
  log("✅するまで保存できない", await admin.getByRole("button", { name: "保存する" }).isDisabled());
  await check.check();
  await admin.getByRole("button", { name: "保存する" }).click();
  await admin.getByText("ロゴ入りボールペン").first().waitFor();
  log(
    "✅した日時と人が記録される",
    psql(`select ("prohibitedItemsCheckedAt" is not null)::text || '|' || (u.email) from "PromoItem" p join "User" u on u.id=p."prohibitedItemsCheckedByUserId" where p.name='ロゴ入りボールペン' and p."companyId"='${companyId}';`) === `true|${adminEmail}`,
  );
  await admin.unroute("**/api/upload");
  await admin.locator("li, div", { hasText: "ロゴ入りボールペン" }).getByRole("button", { name: "編集" }).last().click();
  await admin.getByRole("heading", { name: /販促品を編集/ }).waitFor();
  log("編集の時は✅を聞かない", (await admin.getByLabel("お酒・たばこ・医薬品・金券など、登録できない商品ではありません").count()) === 0);
  // 以降の確認は1品だけの前提なので、ここで登録した分は消しておく
  psql(`delete from "PromoItem" where name='ロゴ入りボールペン' and "companyId"='${companyId}';`);
  await admin.goto("http://localhost:3000/company");

  // invite + register staff
  await admin.click("text=スタッフ名簿");
  await admin.click("text=＋スタッフを追加");
  await admin.click("text=招待URLを送る");
  await admin.getByRole("button", { name: "招待URLを発行する" }).click();
  await admin.waitForSelector('input[readonly]');
  const inviteUrl = await admin.locator('input[readonly]').inputValue();

  await staff.goto(inviteUrl);
  await staff.click("text=アカウントを作成して参加する");
  await fillPersonName(staff, "販促品スタッフ");
  await staff.fill("#email", staffEmail);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(400);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(new RegExp("/invite/"));
  await staff.click("text=参加する");
  await staff.waitForURL("http://localhost:3000/staff");

  // shift + report + approve to earn 1pt
  await admin.goto("http://localhost:3000/company/calendar");
  await admin.locator("button", { hasText: "＋" }).last().click();
  await admin.getByText("シフトを作成").click();
  const assignModal1 = admin.locator("div.fixed.inset-0.z-20").last();
  await assignModal1.getByRole("button", { name: "社内（自社スタッフとして勤務）" }).click();
  await assignModal1.getByRole("button", { name: "＋ 新しい業務内容を追加する" }).click();
  await assignModal1.locator('input[placeholder*="業務内容"]').fill("通常業務");
  await assignModal1.getByRole("button", { name: "この業務内容を追加して次へ" }).click();
  await admin.waitForTimeout(300);
  await assignModal1.getByRole("button", { name: "販促品スタッフ" }).click();
  await assignModal1.getByRole("button", { name: "次へ" }).click();
  await admin.waitForTimeout(300);
  await assignModal1.getByRole("button", { name: /件のシフトを作成/ }).click();
  await admin.waitForTimeout(800);

  await staff.goto("http://localhost:3000/staff/timecard");
  await staff.getByRole("button", { name: "勤務開始" }).click();
  await staff.waitForTimeout(400);
  // 出勤・退勤がほぼ同時（同じ分内）だと、分単位に丸められる打刻修正の
  // 仕組み上「実働0分」＝無効な時間帯として提出できなくなる（他セッション
  // の変更で提出ボタンが無効化されるようになった）。テストの本題（ポイント
  // 付与）とは無関係なので、出勤時刻を確実に数分前へ動かしてから退勤する。
  psql(
    `update "WorkReport" set "clockIn" = "clockIn" - interval '10 minute' where "shiftId" in (select id from "Shift" where "companyId"='${companyId}' order by "createdAt" desc limit 1);`,
  );
  await staff.reload();
  await staff.waitForTimeout(300);
  // 「勤務終了」を押すと、退勤と同時に業務報告が提出される
  await staff.getByRole("button", { name: "勤務終了" }).click();
  await staff.getByText("業務報告を提出しました").first().waitFor({ timeout: 15000 });
  await staff.waitForTimeout(600);

  await admin.goto("http://localhost:3000/company/settings?tab=workreports");
  await admin.getByRole("button", { name: "承認する" }).click();
  await admin.waitForTimeout(600);

  // staff checks points page
  await staff.goto("http://localhost:3000/staff/points");
  body = await staff.textContent("body");
  log("staff has 1pt", body.includes("1pt") && body.includes("ブロンズ") && body.includes("1 / 300件"));

  // 商品カードをタップして詳細ポップアップを開く（交換可能な場合は
  // その中に配送先フォームが出る）
  await staff.getByRole("button", { name: /オリジナルタオルSサイズ/ }).click();
  await staff.waitForTimeout(300);
  body = await staff.textContent("body");
  log("detail popup opens with shipping form", body.includes("お届け先を入力して交換してください"));

  // ①: 4 images registered → 横スライド（スクロールスナップ）＋＜＞＋点で切り替え
  const slider = staff.getByTestId("promo-image-slider");
  const activeDot = async () =>
    (await staff.locator("button[aria-label$='枚目の画像を表示']").evaluateAll((els) => els.findIndex((e) => e.getAttribute("aria-current") === "true")));
  const shown = () => slider.evaluate((el) => Math.round(el.scrollLeft / el.clientWidth));
  log("carousel shows 4 dot indicators", (await staff.locator("button[aria-label$='枚目の画像を表示']").count()) === 4);
  log("slider holds all 4 images side by side", (await slider.locator("img").count()) === 4 && (await slider.evaluate((el) => el.scrollWidth >= el.clientWidth * 4 - 2)));
  await staff.getByRole("button", { name: "次の画像" }).click();
  await staff.waitForTimeout(700);
  log("next arrow (＞) slides to the 2nd image", (await shown()) === 1 && (await activeDot()) === 1);
  await staff.getByRole("button", { name: "前の画像" }).click();
  await staff.waitForTimeout(700);
  log("prev arrow (＜) slides back to the 1st image", (await shown()) === 0 && (await activeDot()) === 0);
  // 指で横にスライドした時と同じく、スクロールすると点も追いかける
  await slider.evaluate((el) => el.scrollTo({ left: el.clientWidth * 2 }));
  await staff.waitForTimeout(500);
  log("swiping sideways moves to the 3rd image and the dot follows", (await shown()) === 2 && (await activeDot()) === 2);
  log("slider snaps horizontally", (await slider.evaluate((el) => getComputedStyle(el).scrollSnapType)).startsWith("x"));

  await staff.fill('input[placeholder="例：山田 太郎"]', "テスト 花子");
  await staff.fill('input[placeholder="例：123-4567"]', "160-0000");
  await staff.fill('input[placeholder="例：東京都渋谷区〇〇1-2-3"]', "東京都新宿区テスト1-1-1");
  await staff.fill('input[placeholder="例：090-1234-5678"]', "090-0000-1111");
  await staff.getByRole("button", { name: "この内容で交換する" }).click();
  await staff.waitForTimeout(700);
  body = await staff.textContent("body");
  const todayMD = `${new Date().getMonth() + 1}/${new Date().getDate()}`;
  log("item now shows as pending (date-based, not a permanent lock)", body.includes(`${todayMD}注文済み`));

  await staff.click("text=交換履歴");
  body = await staff.textContent("body");
  log("redemption appears in order history as 発送待ち", body.includes("オリジナルタオル") && body.includes("発送待ち"));

  // balance should be back to 0
  await staff.goto("http://localhost:3000/staff/points");
  body = await staff.textContent("body");
  log("balance back to 0pt after redemption", body.includes("0pt"));

  // admin sees reduced stock via edit modal
  await admin.goto("http://localhost:3000/company");
  await admin.locator("[data-dashboard-tabs]").getByText("販促品", { exact: true }).click();
  await admin.getByRole("button", { name: "編集" }).click();
  await admin.waitForTimeout(300);
  const stockValue = await admin.locator('input[placeholder="例：20"]').inputValue();
  log("admin sees reduced stock in edit modal", stockValue === "1");
  await admin.locator("div.fixed").getByText("✕").first().click();
  await admin.waitForTimeout(200);

  // admin: order history, expand row, see shipping info, mark shipped via confirm popup
  // 注文履歴は「販促品」の中で切り替える
  await admin.locator("[data-dashboard-tabs]").getByText("販促品", { exact: true }).click();
  await admin.getByTestId("promo-switch").getByRole("tab", { name: "注文履歴" }).click();
  await admin.waitForTimeout(300);
  body = await admin.textContent("body");
  log("admin sees pending shipment", body.includes("販促品スタッフ") && body.includes("発送待ち"));

  await admin.click("text=オリジナルタオルSサイズ");
  await admin.waitForTimeout(300);
  body = await admin.textContent("body");
  log(
    "expanded row shows recipient name/postal code/address/phone",
    body.includes("テスト 花子") &&
      body.includes("160-0000") &&
      body.includes("東京都新宿区テスト1-1-1") &&
      body.includes("090-0000-1111"),
  );

  await admin.getByRole("button", { name: "発送済みにする" }).click();
  await admin.waitForTimeout(300);
  body = await admin.textContent("body");
  log("ship confirm popup shown", body.includes("発送済みにしますか"));

  await admin.getByRole("button", { name: "発送済みにする" }).last().click();
  await admin.waitForTimeout(600);
  body = await admin.textContent("body");
  log("no more 発送済みにする button after marking shipped", !body.includes("発送済みにする"));

  await staff.goto("http://localhost:3000/staff/points");
  await staff.click("text=交換履歴");
  body = await staff.textContent("body");
  log("staff sees order as 発送済み", body.includes("発送済み"));

  // ⑤: the "pending" lock is a real DB-backed status, not a permanent
  // session-local flag — once the company marks it shipped, the item must
  // become orderable again (confirms no fake/stuck "already redeemed" state).
  // Grant 1 more point via the ledger so the shipping form (not an
  // insufficient-points message) is what proves the lock was lifted.
  psql(
    `insert into "StaffPointsLedgerEntry" (id, "staffUserId", type, points, "balanceAfter", "createdAt") ` +
      `select gen_random_uuid()::text, id, 'ADJUSTMENT', 1, 1, now() from "User" where email='${staffEmail}';`,
  );
  await staff.goto("http://localhost:3000/staff/points");
  await staff.getByRole("button", { name: /オリジナルタオルSサイズ/ }).click();
  await staff.waitForTimeout(300);
  body = await staff.textContent("body");
  log(
    "item becomes re-orderable after company marks it shipped",
    body.includes("お届け先を入力して交換してください"),
  );
  await staff.click("text=✕");
  await staff.waitForTimeout(200);

  // delete via confirm popup
  await admin.goto("http://localhost:3000/company");
  await admin.locator("[data-dashboard-tabs]").getByText("販促品", { exact: true }).click();
  await admin.getByRole("button", { name: "編集" }).click();
  await admin.waitForTimeout(300);
  await admin.click("text=この販促品を削除する");
  await admin.waitForTimeout(300);
  body = await admin.textContent("body");
  log("delete confirm popup shown", body.includes("削除しますか"));
  await admin.getByRole("button", { name: "削除する", exact: true }).click();
  await admin.waitForTimeout(1500);
  log(
    "item removed from list after delete",
    (await admin.getByText("オリジナルタオルSサイズ").count()) === 0 ||
      !(await admin.getByText("オリジナルタオルSサイズ").first().isVisible().catch(() => false)),
  );

  console.log(process.exitCode ? "PROMO SMOKE TEST HAD FAILURES" : "PROMO SMOKE TEST PASSED");
} catch (err) {
  console.error("PROMO SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-promo-admin-failure.png" });
  await staff.screenshot({ path: "/tmp/smoke-promo-staff-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
