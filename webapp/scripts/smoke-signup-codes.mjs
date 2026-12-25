import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fillPersonName } from "./_lib/personName.mjs";

// 会社を作れるのは、申込コード入りのURLから来た人・トップページから会社として申し込んだ人・取引先から招待された人だけ。
// スタッフには会社を作る欄を出さず、招待URLから参加する案内を出す。

function log(label, ok) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}`);
  if (!ok) process.exitCode = 1;
}
const psql = (sql) =>
  execSync(`PGPASSWORD=postgres psql -h localhost -U postgres -d teera -t -A -c "${sql.replace(/"/g, '\\"')}"`)
    .toString()
    .split("\n")
    .filter((line) => !/^(INSERT|UPDATE|DELETE)\s/.test(line))
    .join("\n")
    .trim();
const s = Date.now();
const base = "http://localhost:3000";
const mail = (slug) => `sc-${slug}-${s}@example.com`;
const companiesOf = (slug) =>
  psql(`select count(*) from "CompanyMembership" m join "User" u on u.id=m."userId" where u.email='${mail(slug)}';`);

const mark = () => readFileSync("/tmp/nextdev.log", "utf8").length;
async function openMail(page, from) {
  for (let i = 0; i < 50; i++) {
    const m = [...readFileSync("/tmp/nextdev.log", "utf8").slice(from).matchAll(/\/magic-link\/([A-Za-z0-9_-]+)/g)].at(-1);
    if (m) return page.goto(`${base}/magic-link/${m[1]}`);
    await page.waitForTimeout(200);
  }
  throw new Error("メールのリンクが見つかりません");
}
const links = async (fields) => {
  const res = await fetch(`${base}/api/cron/signup-links`, {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.CRON_SECRET ?? "local-dev-cron-secret-not-for-production"}` },
    body: new URLSearchParams(fields),
  });
  return { status: res.status, body: res.ok ? await res.json() : null };
};

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const newPage = async () => (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();

try {
  // --- 営業代行に渡すURL ---
  const denied = await fetch(`${base}/api/cron/signup-links`, { method: "POST", body: new URLSearchParams({ action: "list" }) });
  log("合言葉が無いと、登録用URLを作ったり見たりできない", denied.status === 401);
  const label = `営業代行${s}`;
  const { body: created } = await links({ action: "create", label });
  const url = `${base}/register${new URL(created.url).search}`;
  log("営業代行に渡す登録用URLを作れる", /[?&]code=[\w-]{12}$/.test(url));

  const sales = await newPage();
  await sales.goto(url);
  log("登録用URLからは、会社名や電話番号を聞かれず登録に進める", (await sales.locator("#email").count()) === 1 && (await sales.locator("#phoneNumber").count()) === 0);
  await fillPersonName(sales, "営業太郎");
  await sales.fill("#email", mail("sales"));
  let from = mark();
  await sales.click("button[type=submit]");
  await openMail(sales, from);
  await sales.waitForURL(`${base}/register/company`);
  await sales.fill("#name", `営業先${s}`);
  await sales.click("button[type=submit]");
  await sales.waitForURL(`${base}/company`);
  const row = (await links({ action: "list" })).body.links.find((l) => l.label === label);
  log("どのURLから何社登録したかが分かる", row.companies === 1);

  // --- トップページから ---
  const top = await newPage();
  await top.goto(`${base}/register`);
  log("招待もコードも無い登録画面には登録欄が無く、招待URLの案内が出る", (await top.locator("input").count()) === 0 && (await top.getByTestId("staff-guide").count()) === 1);
  await top.goto(base);
  await top.getByRole("link", { name: "会社の申し込み（無料）" }).first().click();
  await top.waitForURL(`${base}/register?as=company`);
  await top.fill("#companyName", `自分で申込${s}`);
  await top.fill("#phoneNumber", "123");
  await fillPersonName(top, "申込花子");
  await top.fill("#email", mail("top"));
  await top.click("button[type=submit]");
  await top.waitForTimeout(800);
  log("役職を入れないと、申し込めない", psql(`select count(*) from "User" where email='${mail("top")}';`) === "0" && (await top.locator("#jobTitle").evaluate((el) => !el.validity.valid)));
  await top.fill("#jobTitle", "アルバイト");
  await top.click("button[type=submit]");
  await top.getByText("スタッフの方は、会社から届く招待URLから登録できます。").waitFor({ timeout: 10000 });
  log("役職に「アルバイト」などと入れると、招待URLからの登録を案内する", psql(`select count(*) from "User" where email='${mail("top")}';`) === "0");
  await top.fill("#jobTitle", "店長");
  await top.click("button[type=submit]");
  await top.getByText("スタッフの方は、会社から届く招待URLから").waitFor({ state: "detached", timeout: 10000 });
  await top.getByText("電話番号を正しく入力してください").waitFor({ timeout: 10000 });
  log(
    "電話番号がおかしいと進めず、入れたものは消えない",
    (await top.locator("#companyName").inputValue()) === `自分で申込${s}` && (await top.locator("#email").inputValue()) === mail("top"),
  );
  await top.fill("#phoneNumber", "０３ー１２３４ー５６７８");
  from = mark();
  await top.click("button[type=submit]");
  await top.getByText("確認メールを送信しました").waitFor({ timeout: 10000 });
  await openMail(top, from);
  await top.waitForURL(`${base}/register/company`);
  log("申し込んだ会社名が、最初から入っている", (await top.locator("#name").inputValue()) === `自分で申込${s}`);
  await top.click("button[type=submit]");
  await top.waitForURL(`${base}/company`);
  log("電話番号は、半角にそろえて会社の情報に入る", psql(`select "phoneNumber" from "Company" where name='自分で申込${s}';`) === "03-1234-5678");
  log("申し込んだ人の役職が残る", psql(`select "jobTitle" from "SignupCode" where "companyName"='自分で申込${s}';`) === "店長");

  // --- スタッフ：招待URLから登録した後、参加せずに開き直した ---
  const companyId = psql(`select id from "Company" where name='営業先${s}';`);
  psql(`insert into "InviteToken" (id, token, kind, "companyId", "targetRole", "createdByUserId", "expiresAt") select gen_random_uuid()::text, 'sc-staff-${s}', 'STAFF', '${companyId}', 'STAFF', u.id, now() + interval '1 day' from "User" u where u.email='${mail("sales")}';`);
  const staff = await newPage();
  await staff.goto(`${base}/register?invite=sc-staff-${s}`);
  await fillPersonName(staff, "職員次郎");
  await staff.fill("#email", mail("staff"));
  from = mark();
  await staff.click("button[type=submit]");
  await openMail(staff, from);
  await staff.waitForURL(/\/invite\//);
  await staff.goto(`${base}/home`);
  await staff.waitForURL(`${base}/invite/sc-staff-${s}`, { timeout: 15000 });
  log("「参加する」を押さずに閉じた人は、次に開くとその招待の画面に戻る", (await staff.getByText("参加する").count()) > 0);
  await staff.goto(`${base}/register/company?invite=sc-staff-${s}`);
  log("スタッフの招待URLを付けても、会社を作る欄は出ない", (await staff.locator("#name").count()) === 0);

  // 招待URL → ログイン → 新規登録 と回り道しても、招待が消えない
  const detour = await newPage();
  await detour.goto(`${base}/invite/sc-staff-${s}`);
  await detour.getByRole("link", { name: "ログイン" }).click();
  await detour.waitForURL(/\/login/);
  await detour.getByRole("link", { name: "新規登録" }).click();
  await detour.waitForURL(`${base}/register?invite=sc-staff-${s}`);
  log("招待URLからログイン画面へ行き、「新規登録」を押しても、招待の登録に戻る", (await detour.locator("#phoneNumber").count()) === 0 && (await detour.locator("#email").count()) === 1);

  // 会社として申し込んだ直後に、招待URLから登録し直した
  const redo = await newPage();
  await redo.goto(`${base}/register`);
  await fillPersonName(redo, "直後三郎");
  await redo.fill("#email", mail("redo"));
  from = mark();
  await redo.click("button[type=submit]");
  await redo.getByText("確認メールを送信しました").waitFor({ timeout: 10000 });
  await redo.goto(`${base}/register?invite=sc-staff-${s}`);
  await fillPersonName(redo, "直後三郎");
  await redo.fill("#email", mail("redo"));
  await redo.click("button[type=submit]");
  await redo.getByText("確認メールを送信しました").waitFor({ timeout: 10000 });
  await openMail(redo, from);
  await redo.waitForURL(/\/(invite|register\/company)/, { timeout: 15000 });
  log("間違えて会社で申し込んだ直後でも、招待URLから登録し直せば、招待の画面に進む", redo.url().endsWith(`/invite/sc-staff-${s}`));

  // 期限が切れた招待
  psql(`update "InviteToken" set "expiresAt" = now() - interval '1 day' where token='sc-staff-${s}';`);
  await detour.goto(`${base}/invite/sc-staff-${s}`);
  log(
    "期限切れの招待URLでは、新しいURLをもらうよう案内し、トップページへは送らない",
    (await detour.getByText("会社の担当者に新しい招待URLをもらってください").count()) === 1 && (await detour.getByRole("link", { name: "ログイン" }).getAttribute("href")) === "/login",
  );
  await staff.goto(`${base}/home`);
  await staff.waitForURL(`${base}/register/company`);
  log("使える招待が無いスタッフにも、会社を作る欄は出ない", (await staff.locator("#name").count()) === 0 && (await staff.getByTestId("staff-guide").count()) === 1);
  await staff.goto(`${base}/register/company?code=deadbeef0000`);
  log("でたらめなコードでも、会社を作る欄は出ない", (await staff.locator("#name").count()) === 0);
  const otherCode = psql(`select code from "SignupCode" where "companyName"='自分で申込${s}';`);
  await staff.goto(`${base}/register/company?code=${otherCode}`);
  log("他の人が申し込んだコードでは、会社を作れない", (await staff.locator("#name").count()) === 0);

  // --- 画面を開いた後にURLを止められたら、送信しても作れない ---
  await staff.goto(url);
  await staff.waitForURL(/\/register\/company\?code=/);
  log("ログインしたまま登録用URLを開くと、会社を作る画面に進む", (await staff.locator("#name").count()) === 1);
  log("登録用URLを止められる", (await links({ action: "disable", code: created.url })).status === 200);
  await staff.fill("#name", `作れない会社${s}`);
  await staff.click("button[type=submit]");
  await staff.getByTestId("staff-guide").waitFor({ timeout: 10000 });
  log("止めたURLのコードを送っても、会社は作られない", companiesOf("staff") === "0");
  const late = await newPage();
  await late.goto(url);
  log("止めたURLを開くと、使えないと分かる", (await late.getByTestId("signup-code-invalid").count()) === 1 && (await late.locator("input").count()) === 0);

  // --- アカウントだけある人が、会社として申し込む ---
  await staff.getByRole("button", { name: "会社の申し込みはこちら" }).click();
  await staff.fill("#companyName", `兼業会社${s}`);
  await staff.fill("#phoneNumber", "09012345678");
  await staff.fill("#jobTitle", "代表");
  from = mark();
  await staff.getByRole("button", { name: "登録用URLをメールで受け取る" }).click();
  await staff.getByTestId("company-application-sent").waitFor({ timeout: 10000 });
  await staff.goto(`${base}/register/company`);
  log("申し込んだだけでは、まだ会社を作れない", (await staff.locator("#name").count()) === 0);
  await openMail(staff, from);
  await staff.waitForURL(/\/register\/company\?code=/);
  log("メールのURLを開くと、会社名が入った状態で会社を作れる", (await staff.locator("#name").inputValue()) === `兼業会社${s}`);
  await staff.click("button[type=submit]");
  await staff.waitForURL(`${base}/company`);

  // --- 間違えて作った会社を消した人は、また会社を作る画面には戻らない ---
  staff.on("dialog", (d) => d.accept());
  await staff.goto(`${base}/company/settings?tab=basic`);
  await staff.getByTestId("delete-own-company").getByRole("button", { name: "この会社を削除する" }).click();
  await staff.getByRole("button", { name: "削除する", exact: true }).click();
  await staff.waitForURL(`${base}/register/company`, { timeout: 15000 });
  await staff.getByTestId("staff-guide").waitFor();
  log("間違えて作った会社を消すと、スタッフ向けの案内に戻る", (await staff.locator("#name").count()) === 0 && companiesOf("staff") === "0");
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
console.log(process.exitCode ? "SIGNUP CODES SMOKE TEST FAILED" : "SIGNUP CODES SMOKE TEST PASSED");
