import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import bcrypt from "bcryptjs";

// ログイン周りの守り：
// ・ログインの後に外のサイトへ移さない／開こうとした画面（月の指定も）へ戻る
// ・メールのリンクは、開かれただけでは使い切らない。メールアドレスの変更はボタンで確定する
// ・パスワードを変えると、申し込み中の再設定は無くなる。設定画面でも続けて間違えるとロックする
// ・メールアドレスを変えると、前のアドレスのリンクは使えず、前のアドレスへ知らせる
// ・ログアウトすると、この端末（すべての端末からログアウトなら全部）への通知が止まり、ログインすると戻る

const B = "http://localhost:3000";
const LOG = "/tmp/nextdev.log";
const suffix = Date.now();
let n = 0;

function log(label, ok) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}`);
  if (!ok) process.exitCode = 1;
}
function psql(sql) {
  return execSync("PGPASSWORD=postgres psql -h localhost -U postgres -d teera -t -A -q", { input: sql }).toString().trim();
}
function makeUser(password) {
  const id = `lg-${suffix}-${n++}`;
  const hash = password ? `'${bcrypt.hashSync(password, 4)}'` : "null";
  psql(`
    insert into "User"(id, email, name, "emailVerified", "passwordHash", "createdAt", "updatedAt") values ('${id}', '${id}@example.com', '確認 太郎', true, ${hash}, now(), now());
    insert into "Company"(id, name, "createdAt", "updatedAt") values ('co-${id}', '確認会社', now(), now());
    insert into "CompanyMembership"(id, "userId", "companyId", role, "createdAt") values ('m-${id}', '${id}', 'co-${id}', 'COMPANY_ADMIN', now());`);
  return { id, email: `${id}@example.com` };
}
function makeToken(userId, kind, { to, newEmail } = {}) {
  const token = `lgt${suffix}${n++}`;
  const text = (v) => (v ? `'${v}'` : "null");
  psql(`insert into "AccountActionToken"(id, "tokenHash", kind, "userId", "redirectTo", "newEmail", "expiresAt", "createdAt")
    values ('${token}', '${createHash("sha256").update(token).digest("hex")}', '${kind}', '${userId}', ${text(to)}, ${text(newEmail)}, now() + interval '1 hour', now());`);
  return token;
}
const isUsed = (token) => psql(`select "usedAt" is not null from "AccountActionToken" where id='${token}';`) === "t";

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
async function newPage() {
  const page = await (await browser.newContext()).newPage();
  page.setDefaultTimeout(15000);
  page.on("dialog", (d) => d.accept());
  return page;
}
async function loginTo(userId, path) {
  const page = await newPage();
  await page.goto(`${B}/magic-link/${makeToken(userId, "MAGIC_LINK", { to: path })}`);
  await page.waitForURL(`${B}${path}`);
  return page;
}
async function openPasswordForm(page) {
  await page.getByTestId("password-row-toggle").click();
  const form = page.locator("form", { has: page.locator("[name=newPassword]") }).first();
  return async (current, next) => {
    await form.locator("[name=currentPassword]").fill(current);
    await form.locator("[name=newPassword]").fill(next);
    await form.locator("button[type=submit]").click();
    return form;
  };
}

try {
  // --- 戻る先 ---
  const a = makeUser();
  for (const from of ["https://example.org/x", "//example.org/x", "/\\example.org", "/..//example.org"]) {
    const page = await newPage();
    psql(`update "AccountActionToken" set "createdAt"=now()-interval '5 minutes' where "userId"='${a.id}';`);
    await page.goto(`${B}/login?from=${encodeURIComponent(from)}`);
    await page.fill("#email", a.email);
    await page.click("button[type=submit]");
    await page.getByText("ログインコード").first().waitFor();
    log(`外のサイトは戻る先として受け付けない（${from}）`, psql(`select coalesce("redirectTo", '') from "AccountActionToken" where "userId"='${a.id}' order by "createdAt" desc limit 1;`) === "");
    await page.context().close();
  }
  const outside = await newPage();
  await outside.goto(`${B}/magic-link/${makeToken(a.id, "MAGIC_LINK", { to: "https://example.org/x" })}`);
  await outside.waitForURL(`${B}/company`);
  log("直す前に出したリンクでも、外のサイトへは移らない", true);

  const deep = await newPage();
  await deep.goto(`${B}/company/payroll?month=2026-11`);
  await deep.waitForURL(/\/login\?from=/);
  await deep.fill("#email", a.email);
  psql(`update "AccountActionToken" set "createdAt"=now()-interval '5 minutes' where "userId"='${a.id}';`);
  await deep.click("button[type=submit]");
  await deep.getByText("ログインコード").first().waitFor();
  const link = [...readFileSync(LOG, "utf8").matchAll(/\/magic-link\/([\w-]+)/g)].at(-1)[1];
  await deep.goto(`${B}/magic-link/${link}`);
  await deep.waitForURL(`${B}/company/payroll?month=2026-11`);
  log("開こうとした画面へ、月の指定ごと戻る", true);

  // --- 先に開かれても使える ---
  const scanned = makeToken(a.id, "MAGIC_LINK", { to: "/account" });
  await fetch(`${B}/magic-link/${scanned}`, { method: "HEAD" });
  await fetch(`${B}/magic-link/${scanned}`);
  log("メールの安全確認が先に開いても、リンクは使い切られない", !isUsed(scanned));
  const afterScan = await newPage();
  await afterScan.goto(`${B}/magic-link/${scanned}`);
  await afterScan.waitForURL(`${B}/account`);
  log("その後で本人が開くと、そのままログインできる", isUsed(scanned));
  const again = await newPage();
  await again.goto(`${B}/magic-link/${scanned}`);
  await again.waitForURL(/\/login\?magicLink=error/);
  log("一度使ったリンクは、もう使えない", true);

  // --- 申し込み中の再設定 ---
  const c = makeUser("oldpass11");
  const reset = makeToken(c.id, "PASSWORD_RESET");
  psql(`update "User" set "pendingPasswordHash"='${bcrypt.hashSync("someone111", 4)}', "pendingPasswordEffectiveAt"=now()+interval '20 hours' where id='${c.id}';`);
  const change = await loginTo(c.id, "/account").catch(() => null);
  log("パスワードがある人は、リンクだけではログインできない", change === null);
  const viaMail = async (id) => {
    const page = await newPage();
    await page.goto(`${B}/email-login/${makeToken(id, "EMAIL_LOGIN", { to: "/account" })}`);
    await page.waitForURL(`${B}/account`);
    return page;
  };
  const cPage = await viaMail(c.id);
  await (await openPasswordForm(cPage))("oldpass11", "mynewpass1");
  await cPage.waitForURL(/passwordChanged=1/);
  log("パスワードを変えると、申し込み中の再設定は無くなる", psql(`select "pendingPasswordHash" is null from "User" where id='${c.id}';`) === "t");
  log("使っていない再設定リンクも使えなくなる", isUsed(reset));

  // --- 設定画面でもロック ---
  const d = makeUser("oldpass11");
  const dPage = await viaMail(d.id);
  const tryChange = await openPasswordForm(dPage);
  for (let i = 1; i <= 5; i++) {
    const form = await tryChange(`wrong${i}`, "mynewpass1");
    await form.getByText(i < 5 ? "正しくありません" : "ロックしています").waitFor();
    while (i < 5 && Number(psql(`select "failedPasswordAttempts" from "User" where id='${d.id}';`)) < i) await dPage.waitForTimeout(100);
    // 回数は返事より先に増える。返事が届くと欄が空に戻るので、届いてから次を入れる
    await form.getByRole("button", { name: "パスワードを変更する" }).and(dPage.locator(":enabled")).waitFor();
  }
  const locked = await tryChange("oldpass11", "mynewpass1");
  await dPage.waitForTimeout(1500);
  log("設定画面でも5回間違えるとロックし、正しいパスワードでも変えられない", (await locked.innerText()).includes("ロックしています") && dPage.url() === `${B}/account`);

  // --- メールアドレスの変更 ---
  const e = makeUser("oldpass11");
  const newEmail = `new-${e.email}`;
  const oldButton = makeToken(e.id, "EMAIL_LOGIN", { to: "/account" });
  const oldReset = makeToken(e.id, "PASSWORD_RESET");
  const confirm = makeToken(e.id, "EMAIL_CHANGE", { newEmail });
  const ePage = await viaMail(e.id);
  await ePage.goto(`${B}/confirm-email-change/${confirm}`);
  log("リンクを開いただけでは、メールアドレスは変わらない", psql(`select email from "User" where id='${e.id}';`) === e.email);
  const before = readFileSync(LOG, "utf8").length;
  await ePage.getByRole("button", { name: "変更を確定する" }).click();
  await ePage.waitForURL(/emailChange=success/);
  log("「変更を確定する」で変わる", psql(`select email from "User" where id='${e.id}';`) === newEmail);
  log("前のアドレスへ知らせる", readFileSync(LOG, "utf8").slice(before).includes(`宛先=${e.email} 件名=【TeeRA】メールアドレスが変更されました`));
  const old = await newPage();
  await old.goto(`${B}/email-login/${oldButton}`);
  log("前のアドレスに届いていたボタンでは、もう入れない", old.url().startsWith(`${B}/login`));
  log("前のアドレスに届いていた再設定リンクも使えない", isUsed(oldReset));

  // --- 通知 ---
  const p = makeUser();
  const rows = () => psql(`select count(*) from "PushSubscription" where "userId"='${p.id}';`);
  const endpoint = `https://example.org/push/${p.id}`;
  const phone = await newPage();
  // 通知をオンにした端末のふりをする（テスト用のブラウザは本物の購読を作れない）
  await phone.addInitScript((url) => {
    const sub = { endpoint: url, toJSON: () => ({ endpoint: url, keys: { p256dh: "a", auth: "b" } }) };
    Object.defineProperty(Notification, "permission", { get: () => "granted" });
    ServiceWorkerContainer.prototype.getRegistration = async () => ({ pushManager: { getSubscription: async () => sub } });
  }, endpoint);
  const loginPhone = async () => {
    await phone.goto(`${B}/magic-link/${makeToken(p.id, "MAGIC_LINK", { to: "/company" })}`);
    await phone.waitForURL(`${B}/company`);
    for (let i = 0; i < 50 && rows() !== "1"; i++) await phone.waitForTimeout(100);
  };
  await loginPhone();
  log("通知をオンにした端末は、ログインすると通知が届く", rows() === "1");
  await phone.getByTestId("welcome-later").click({ timeout: 3000 }).catch(() => {});
  await phone.click('button[aria-label="プロフィールメニュー"]');
  await phone.getByRole("button", { name: "ログアウト" }).click();
  await phone.waitForURL(`${B}/login`);
  log("ログアウトすると、この端末への通知が止まる", rows() === "0");
  await loginPhone();
  log("ログインし直すと、通知が戻る", rows() === "1");
  const pc = await loginTo(p.id, "/account");
  await pc.getByRole("button", { name: "すべての端末からログアウトする" }).click();
  await pc.waitForURL(/loggedOutAll=1/);
  log("「すべての端末からログアウト」で、ほかの端末への通知も止まる", rows() === "0");

  console.log(process.exitCode ? "LOGIN GUARDS SMOKE TEST HAD FAILURES" : "LOGIN GUARDS SMOKE TEST PASSED");
} catch (err) {
  console.error("LOGIN GUARDS SMOKE TEST FAILED", err);
  process.exitCode = 1;
} finally {
  await browser.close();
}
