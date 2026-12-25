import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 勤務時間・権限の穴ふさぎ：
// ・古い画面の「勤務開始」「提出」で、承認済み・取消済みの勤務は変わらない
// ・夜勤を会社が直しても0時間にならない／日をまたいだ退勤を前日の時刻に直しても1日多くならない
// ・過去の勤務は同じ時間に二重に登録できない／過去の報告は予定の時刻が最初から入っている
// ・マネージャーは自分のチームの依頼主の請求書PDFを開ける。リーダーのシフト表PDFは自分のチームだけ
// ・ログインコードは、間違いが1日20回を超えたら新しいコードでも試せない
// ・新しい会社のホームに「はじめの3ステップ」が出る

const U = "http://localhost:3000";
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
const newId = () => "rg" + Math.random().toString(36).slice(2);
const x = Date.now();
const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const phone = { viewport: { width: 390, height: 844 } };
const admin = await (await browser.newContext()).newPage();
const staffContext = await browser.newContext(phone);
const staff = await staffContext.newPage();
for (const p of [admin, staff]) p.setDefaultTimeout(15000);
const shots = process.env.SHOTS;
const shot = (p, name) => (shots ? p.screenshot({ path: `${shots}/${name}.png`, fullPage: true }) : null);

try {
  await admin.goto(U + "/register");
  await fillPersonName(admin, "穴担当");
  await admin.fill("#email", `rg-a${x}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(500);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL(U + "/register/company");
  await admin.fill("#name", `穴ふさぎ会社${x}`);
  await admin.click("button[type=submit]");
  await admin.waitForURL(U + "/company");
  await admin.waitForSelector("[data-testid=start-guide]");
  log("新しい会社に「はじめの3ステップ」が出て、最初はスタッフの追加", (await admin.locator("[data-testid=start-guide] a").innerText()).includes("スタッフを追加"));
  await admin.setViewportSize({ width: 390, height: 844 });
  await shot(admin, "guide");
  await admin.setViewportSize({ width: 1280, height: 800 });
  const cid = psql(`select id from "Company" where name='穴ふさぎ会社${x}'`);

  await admin.goto(U + "/company/roster");
  await admin.getByText("＋スタッフを追加").first().click();
  await shot(admin, "menu");
  await admin.click("text=招待URLを送る");
  await admin.getByRole("button", { name: "招待URLを発行する" }).click();
  await admin.waitForSelector("input[readonly]");
  await staff.goto(await admin.locator("input[readonly]").inputValue());
  await staff.click("text=アカウントを作成して参加する");
  await fillPersonName(staff, "佐藤太郎");
  await staff.fill("#email", `rg-s${x}@example.com`);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(500);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(/invite/);
  await staff.click("text=参加する");
  await staff.waitForURL(U + "/staff");
  const sid = psql(`select id from "User" where email='rg-s${x}@example.com'`);
  const D = psql(`select (now() at time zone 'Asia/Tokyo')::date`);

  const shift = (off, st, et, team) => {
    const id = newId();
    psql(
      `insert into "Shift"(id,"companyId","teamId","staffUserId",source,date,"startTime","endTime","taskName",status,"createdVia","updatedAt") values('${id}','${cid}',${team ? `'${team}'` : "null"},'${sid}','INHOUSE','${D}'::date+(${off}),'${st}','${et}','夜間警備','CONFIRMED','ASSIGN',now())`,
    );
    return id;
  };
  const report = (sh, inDay, inTime, outDay, outTime, status, submitted = true) =>
    psql(
      `insert into "WorkReport"(id,"shiftId","staffUserId",outcome,"approvalStatus","clockIn","clockOut","breakMinutes","computedMinutes","submittedAt","updatedAt") values('${newId()}','${sh}','${sid}','WORKED','${status}',('${D}'::date+(${inDay})+time '${inTime}') at time zone 'Asia/Tokyo',('${D}'::date+(${outDay})+time '${outTime}') at time zone 'Asia/Tokyo',0,1,${submitted ? "now()" : "null"},now())`,
    );
  const minutes = (sh) => psql(`select "computedMinutes" from "WorkReport" where "shiftId"='${sh}'`);

  // 1 古い画面の「勤務開始」
  const today = shift(0, "00:00", "23:59");
  const stale = await staffContext.newPage();
  stale.setDefaultTimeout(15000);
  await stale.goto(U + "/staff/timecard");
  await stale.locator(`#shift-${today}`).getByRole("button", { name: "勤務開始" }).waitFor();
  report(today, 0, "00:00", 0, "08:00", "APPROVED");
  const before = psql(`select "clockIn","clockOut","approvalStatus","computedMinutes" from "WorkReport" where "shiftId"='${today}'`);
  await stale.locator(`#shift-${today}`).getByRole("button", { name: "勤務開始" }).click();
  await stale.getByText("提出済みです").waitFor();
  log("承認済みの勤務は、古い画面の「勤務開始」で変わらず理由が出る", psql(`select "clockIn","clockOut","approvalStatus","computedMinutes" from "WorkReport" where "shiftId"='${today}'`) === before);

  // 2 夜勤を会社が直す
  const night = shift(-3, "22:00", "05:00");
  report(night, -3, "22:00", -2, "05:00", "PENDING");
  await admin.goto(U + "/company/settings?tab=workreports");
  await admin.getByRole("button", { name: "内容を直す" }).first().click();
  await admin.waitForTimeout(600);
  await admin.locator("input[type=number]:visible").first().fill("60");
  await admin.getByRole("button", { name: "保存してスタッフに確認してもらう" }).click();
  await admin.waitForTimeout(1500);
  log(`夜勤 22:00〜5:00 の休憩を60分に直すと6時間（${minutes(night)}分）`, minutes(night) === "360");

  // 3 日をまたいだ退勤を前日の時刻に直す
  const cross = shift(-5, "18:00", "23:30");
  report(cross, -5, "18:00", -4, "00:30", "PENDING", false);
  await staff.goto(U + "/staff/timecard");
  const card = staff.locator(`#shift-${cross}`).first();
  await staff.waitForTimeout(1000);
  await card.locator("input[type=time]").nth(1).fill("23:30");
  log("画面の実働も5.5時間", (await card.innerText()).includes("実働 5.5 時間"));
  await card.getByRole("button", { name: "業務報告を提出する" }).click();
  await staff.waitForTimeout(1500);
  log(`18:00〜0:30 を 23:30 終わりに直すと5.5時間（${minutes(cross)}分）`, minutes(cross) === "330");

  // 4 過去の報告：予定の時刻が入っている。夜勤もそのまま出せる
  const planned = shift(-7, "22:00", "05:00");
  await staff.goto(U + "/staff/timecard");
  const pc = staff.locator(`#shift-${planned}`).first();
  const times = await pc.locator("input[type=time]").evaluateAll((els) => els.map((e) => e.value));
  log(`予定の時刻が最初から入っている（${times}）`, times.join() === "22:00,05:00");
  await shot(staff, "past-form");
  await pc.getByRole("button", { name: "業務報告を提出する" }).click();
  await staff.waitForTimeout(1500);
  log("そのまま提出して7時間", minutes(planned) === "420");

  // 4b 長すぎる勤務は、出す前に確かめる（退勤の午前・午後の入れ間違い）
  const long = shift(-9, "06:30", "14:30");
  await staff.goto(U + "/staff/timecard");
  const lc = staff.locator(`#shift-${long}`).first();
  await staff.waitForTimeout(1000);
  await lc.locator("input[type=time]").nth(1).fill("02:30");
  await lc.getByRole("button", { name: "業務報告を提出する" }).click();
  await staff.getByText("退勤が翌日の2:30で、20時間の勤務になります。合っていますか？").waitFor();
  if (shots) await staff.screenshot({ path: `${shots}/long.png` });
  await staff.getByRole("button", { name: "時刻を直す" }).click();
  await staff.waitForTimeout(500);
  log("「時刻を直す」では提出されない", minutes(long) === "");
  await lc.getByRole("button", { name: "業務報告を提出する" }).click();
  await staff.getByRole("button", { name: "合っています", exact: true }).click();
  await staff.waitForTimeout(1500);
  log("「合っています」で提出される", minutes(long) === "1200");
  const duty = shift(-13, "08:00", "02:00");
  await staff.goto(U + "/staff/timecard");
  await staff.waitForTimeout(1000);
  await staff.locator(`#shift-${duty}`).getByRole("button", { name: "業務報告を提出する" }).click();
  await staff.waitForTimeout(1500);
  log("予定からして長い勤務は聞かずに提出できる", minutes(duty) === "1080");

  // 5 取り消されたシフトを古い画面から報告
  const cancelled = shift(-8, "09:00", "12:00");
  await staff.goto(U + "/staff/timecard");
  await staff.locator(`#shift-${cancelled}`).waitFor();
  psql(`update "Shift" set status='CANCELLED' where id='${cancelled}'`);
  await staff.locator(`#shift-${cancelled}`).getByRole("button", { name: "業務報告を提出する" }).click();
  await staff.getByText("取り消されています").waitFor();
  log("取り消されたシフトは報告できない", psql(`select count(*) from "WorkReport" where "shiftId"='${cancelled}'`) === "0");

  // 6 夜勤のまとめて報告
  const n1 = shift(-10, "22:00", "05:00");
  const n2 = shift(-11, "21:00", "04:00");
  await staff.goto(U + "/staff/timecard");
  await staff.click("[data-testid=bulk-report-open]");
  const lastOut = staff.locator("[data-testid=bulk-report-row]").last().locator("input[type=time]").nth(1);
  await lastOut.fill("17:00");
  await staff.click("[data-testid=bulk-report-submit]");
  await staff.getByText(/退勤が翌日の17:00で、19時間の勤務/).waitFor();
  await staff.getByRole("button", { name: "時刻を直す" }).click();
  log("まとめて報告でも長すぎる勤務を確かめ、直すと一覧に戻る", await lastOut.isVisible());
  await lastOut.fill("05:00");
  await staff.click("[data-testid=bulk-report-submit]");
  await staff.waitForTimeout(3000);
  log("夜勤もまとめて報告できる", minutes(n1) === "420" && minutes(n2) === "420");

  // 7 過去の勤務の二重登録
  await admin.goto(U + "/company/roster");
  await admin.getByText("佐藤太郎").first().click();
  await admin.getByRole("button", { name: "過去の勤務を追加" }).first().click();
  const modal = admin.locator("[data-testid=past-work-modal]");
  await modal.waitFor();
  await admin.waitForTimeout(800);
  const pastDate = psql(`select '${D}'::date-6`);
  await modal.locator("input[type=time]").nth(0).fill("03:00");
  await modal.locator("input[type=time]").nth(1).fill("06:00");
  const month = Number(pastDate.slice(5, 7));
  for (let i = 0; i < 2 && !(await modal.innerText()).includes(`${month}月`); i++) await modal.getByRole("button", { name: /前|‹|＜|←/ }).first().click();
  await modal.getByRole("button", { name: new RegExp(`^${Number(pastDate.slice(8))}(\\D|$)`) }).first().click();
  await modal.getByRole("button", { name: /追加/ }).last().click();
  await admin.waitForTimeout(2000);
  log(
    "前の晩からの夜勤（22:00〜5:00）と重なる勤務は追加できない",
    (await modal.innerText()).includes("同じ時間に勤務があります") && psql(`select count(*) from "Shift" where "companyId"='${cid}' and date='${pastDate}'`) === "0",
  );

  // 8 権限
  const [T1, T2] = [newId(), newId()];
  psql(`insert into "Team"(id,"companyId",name,"createdAt") values('${T1}','${cid}','A',now()),('${T2}','${cid}','B',now())`);
  psql(`insert into "TeamMembership"(id,"teamId","userId",role,"createdAt") values('${newId()}','${T1}','${sid}','TEAM_MANAGER',now())`);
  const [mine, others] = [newId(), newId()];
  for (const [r, t] of [[mine, T1], [others, T2]]) {
    psql(`insert into "CompanyRelationship"(id,"ownerCompanyId","agencyCompanyId","proxyName",status,"createdAt") values('${r}','${cid}','${cid}','倶楽部${r}','ACTIVE',now())`);
    psql(`insert into "TeamClientRelationship"(id,"teamId","companyRelationshipId") values('${newId()}','${t}','${r}')`);
  }
  const ym = D.slice(0, 7);
  const invoice = (rel) => {
    const id = newId();
    psql(`insert into "Invoice"(id,"issuingCompanyId","companyRelationshipId","periodLabel",status,"updatedAt") values('${id}','${cid}','${rel}','${ym}','DRAFT',now())`);
    return id;
  };
  const status = async (url) => (await staff.request.get(U + url)).status();
  const [i1, i2] = [invoice(mine), invoice(others)];
  log("マネージャーは自分のチームの請求書PDFを開ける", (await status(`/api/invoices/${i1}/pdf`)) === 200);
  log("別のチームの依頼主の請求書PDFは開けない", (await status(`/api/invoices/${i2}/pdf`)) === 403);
  psql(`update "TeamMembership" set role='TEAM_LEADER' where "userId"='${sid}'`);
  log("リーダーは請求書PDFを開けない", (await status(`/api/invoices/${i1}/pdf`)) === 403 && (await status(`/api/invoices/bulk-pdf?month=${ym}`)) === 403);
  psql(`update "Shift" set "teamId"='${T2}' where "companyId"='${cid}'`);
  const size = async (q) => (await staff.request.get(`${U}/api/calendar/pdf?y=${ym.slice(0, 4)}&m=${Number(ym.slice(5))}${q}`)).body().then((b) => b.length);
  const [all, asked] = [await size(""), await size(`&team=${T2}`)];
  psql(`update "Shift" set "teamId"='${T1}' where "companyId"='${cid}'`);
  log("リーダーのシフト表PDFに別のチームのシフトは入らない", all === asked && all < (await size("")));

  // 9 ログインコード
  const token = (attempts) =>
    psql(`insert into "AccountActionToken"(id,"tokenHash",kind,"userId","codeHash","codeAttempts","expiresAt") values('${newId()}','${newId()}','MAGIC_LINK','${sid}','x',${attempts},now()+interval '10 minutes')`);
  for (let i = 0; i < 4; i++) token(5);
  const login = await (await browser.newContext(phone)).newPage();
  await login.goto(U + "/login");
  await login.locator("input[type=email]").first().fill(`rg-s${x}@example.com`);
  await login.locator("button[type=submit]").first().click();
  const code = login.locator("input[inputmode=numeric]").first();
  await code.waitFor();
  await code.fill("000000");
  await login.getByRole("button", { name: /ログイン/ }).last().click();
  await login.getByText("間違いが続いた").waitFor();
  log("間違いが1日20回に達したら、送り直した新しいコードでも試せない", true);
} catch (e) {
  console.log("FAIL 途中で止まりました", e.message);
  await shot(admin, "err-admin");
  await shot(staff, "err-staff");
  process.exitCode = 1;
} finally {
  await browser.close();
}
