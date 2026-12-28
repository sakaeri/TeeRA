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

// 給料計算・請求書の対象月選択を、従来の「日付ピッカー＋開くボタン」から
// カレンダー/詳細パネルと同じ「＜ 年月 ＞」矢印形式に統一し、さらに月送り
// ナビと明細作成（スタッフ/依頼主選択）を分離した変更の検証:
// - 月ナビは矢印クリックだけで（開くボタン無しで）切り替わり、選択中の
//   スタッフ/依頼主とは無関係に独立して動く
// - 中央の年月ラベルをクリックすると当月に戻る
// - 無料プランでカットオフ月に達すると「＜」が無効化される
// - 一覧画面（スタッフ/依頼主未選択）では「下書き中」「発行履歴」の
//   2つのセクションが、表示中の月のデータだけを対象に表示される
// - 「＋新しく作成」ボタンからポップアップでスタッフ/依頼主を選ぶと、
//   その月・その対象の明細編集画面に遷移する
// - 編集画面には「一覧に戻る」リンクがあり、月一覧に戻れる

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
function jstPartsMonthsAgo(monthsAgo) {
  const now = new Date(Date.now() + JST_OFFSET_MS);
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsAgo, 1));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
}
const today = jstPartsMonthsAgo(0);
const cutoff = jstPartsMonthsAgo(2);

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const adminCtx = await browser.newContext();
const admin = await adminCtx.newPage();
const staffCtx = await browser.newContext();
const staff = await staffCtx.newPage();

const adminEmail = `monthnav-admin-${Date.now()}@example.com`;
const staffEmail = `monthnav-staff-${Date.now()}@example.com`;
const companyName = `対象月ナビ確認株式会社${Date.now()}`;

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "対象月ナビ確認管理者");
  await admin.fill("#email", adminEmail);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", companyName);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='${companyName}' order by "createdAt" desc limit 1;`);

  await admin.click("text=スタッフ名簿");
  await admin.click("text=＋スタッフを追加");
  await admin.click("text=招待URLを送る");
  await admin.getByRole("button", { name: "招待URLを発行する" }).click();
  await admin.waitForSelector('input[readonly]');
  const inviteUrl = await admin.locator('input[readonly]').inputValue();
  await staff.goto(inviteUrl);
  await staff.click("text=アカウントを作成して参加する");
  await fillPersonName(staff, "対象月ナビ確認スタッフ");
  await staff.fill("#email", staffEmail);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(400);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(new RegExp("/invite/"));
  await staff.click("text=参加する");
  await staff.waitForURL("http://localhost:3000/staff");
  const staffUserId = psql(`select id from "User" where email='${staffEmail}';`);

  // --- 給料計算: 一覧画面での月ナビ（開くボタン無し、対象選択とは無関係） ---
  await admin.goto("http://localhost:3000/company/payroll");
  await admin.waitForTimeout(300);
  let body = await admin.textContent("body");
  log("開くボタンはもう無い", !body.includes("開く"));
  const lastYm = jstPartsMonthsAgo(1);
  log("月を選んでいなければ先月の年月ラベルが表示される", body.includes(`${lastYm.year}年${lastYm.month}月`));
  log("一覧画面に「下書き中」セクションがある", body.includes("下書き中"));
  log("一覧画面に「発行履歴」セクションがある", body.includes("発行履歴"));
  log("「＋新しく作成」ボタンがある", body.includes("＋新しく作成"));

  await admin.getByRole("button", { name: "前の月" }).click();
  await admin.waitForTimeout(300);
  let url = new URL(admin.url());
  const prevYm = jstPartsMonthsAgo(2);
  log(
    "「前の月」クリックだけで（先月の）前月のURLに遷移する（対象未選択のまま）",
    url.searchParams.get("month") === `${prevYm.year}-${String(prevYm.month).padStart(2, "0")}` && !url.searchParams.has("staff"),
  );

  await admin.getByRole("button", { name: "当月に戻る" }).click();
  await admin.waitForTimeout(300);
  url = new URL(admin.url());
  log("中央の年月ラベルをクリックすると当月に戻る", url.searchParams.get("month") === `${today.year}-${String(today.month).padStart(2, "0")}`);

  // --- 「＋新しく作成」→ポップアップでスタッフ選択→明細編集画面へ ---
  await admin.getByRole("button", { name: "＋新しく作成" }).click();
  await admin.waitForTimeout(200);
  await admin.fill('input[placeholder="スタッフ名で検索"]', "対象月ナビ確認スタッフ");
  await admin.getByRole("button", { name: "対象月ナビ確認スタッフ", exact: true }).click();
  await admin.getByRole("button", { name: "作成へ進む" }).click();
  await admin.waitForTimeout(400);
  url = new URL(admin.url());
  log("＋新しく作成→スタッフ選択で、その月・そのスタッフの編集画面に遷移する", url.searchParams.get("staff") === staffUserId);
  body = await admin.textContent("body");
  log("編集画面が開く（計算画面が出る）", body.includes("勤務内訳"));
  log("編集画面に「一覧に戻る」リンクがある", body.includes("一覧に戻る"));

  await admin.click("text=一覧に戻る");
  await admin.waitForTimeout(300);
  url = new URL(admin.url());
  log("「一覧に戻る」をクリックすると一覧画面（対象未選択）に戻る", !url.searchParams.has("staff"));
  body = await admin.textContent("body");
  log("一覧に戻ると、作成した明細が「下書き中」に表示される", body.includes("対象月ナビ確認スタッフ"));
  await admin.getByRole("button", { name: "＋新しく作成" }).click();
  await admin.getByRole("button", { name: "対象月ナビ確認スタッフ 下書き", exact: true }).click();
  await admin.getByRole("button", { name: "開く", exact: true }).click();
  await admin.waitForURL(/staff=/);
  log("下書きがある人も「＋新しく作成」に出て、選ぶと今ある明細が開く", new URL(admin.url()).searchParams.get("staff") === staffUserId && psql(`select count(*) from "SalarySlip" where "staffUserId"='${staffUserId}';`) === "1");
  await admin.click("text=一覧に戻る");
  await admin.waitForTimeout(300);

  // --- カットオフ月では「前の月」が無効化される ---
  for (let i = 0; i < 2; i++) {
    await admin.getByRole("button", { name: "前の月" }).click();
    await admin.waitForTimeout(300);
  }
  body = await admin.textContent("body");
  log("給料計算でもカットオフ月（当月-2）に到達する", body.includes(`${cutoff.year}年${cutoff.month}月`));
  const payrollPrevDisabled = await admin.getByRole("button", { name: "前の月" }).isDisabled();
  log("給料計算のカットオフ月では「前の月」が無効化される", payrollPrevDisabled);

  // --- 請求書: 同様の検証（agencyモジュール有効化＋代理クライアント作成） ---
  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=依頼主一覧");
  await admin.waitForTimeout(200);
  await admin.click("text=＋依頼主を追加");
  await admin.waitForTimeout(200);
  await admin.click("text=名前だけ登録する");
  await admin.fill('input[placeholder="名称を入力"]', "対象月ナビ確認取引先");
  await admin.getByRole("button", { name: "作成", exact: true }).click();
  await admin.waitForTimeout(600);
  const relationshipId = psql(
    `select id from "CompanyRelationship" where "ownerCompanyId"='${companyId}' order by "createdAt" desc limit 1;`,
  );

  await admin.goto("http://localhost:3000/company/invoices");
  await admin.waitForTimeout(300);
  body = await admin.textContent("body");
  log("請求書にも開くボタンは無い", !body.includes("開く"));
  log("請求書の一覧画面にも「下書き中」「発行履歴」セクションがある", body.includes("下書き中") && body.includes("発行履歴"));

  await admin.getByRole("button", { name: "前の月" }).click();
  await admin.waitForTimeout(300);
  url = new URL(admin.url());
  log("請求書でも「前の月」クリックだけで前月に遷移する（対象未選択のまま）", !url.searchParams.has("client"));

  await admin.getByRole("button", { name: "当月に戻る" }).click();
  await admin.waitForTimeout(300);

  await admin.getByRole("button", { name: "＋新しく作成" }).click();
  await admin.waitForTimeout(200);
  await admin.fill('input[placeholder="依頼主名で検索"]', "対象月ナビ確認取引先");
  await admin.getByRole("button", { name: "対象月ナビ確認取引先", exact: true }).click();
  await admin.getByRole("button", { name: "作成へ進む" }).click();
  await admin.waitForTimeout(400);
  url = new URL(admin.url());
  log("請求書でも＋新しく作成→依頼主選択で、その月・その依頼主の編集画面に遷移する", url.searchParams.get("client") === relationshipId);

  console.log(process.exitCode ? "PAYROLL/INVOICES MONTH NAV SMOKE TEST HAD FAILURES" : "PAYROLL/INVOICES MONTH NAV SMOKE TEST PASSED");
} catch (err) {
  console.error("PAYROLL/INVOICES MONTH NAV SMOKE TEST FAILED", err);
  process.exitCode = 1;
} finally {
  await browser.close();
}
