import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// ①名簿に他社の契約・稼働を出さない ②同じ勤務を2つの請求書で発行しない ③依頼主が承認する報告は依頼主に知らせ、
// 派遣会社のメールのリンクからは承認できない ④⑤勤務先を変えても手当が残り、業務内容を選べる ⑥夜勤も振り替えられる
// ⑦差し戻しの出し直し・「内容が違う」を会社に知らせる

const LOG = process.env.DEV_LOG_PATH ?? "/tmp/nextdev.log";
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
const insert = (table, cols) =>
  psql(`with ins as (insert into "${table}" (id, ${Object.keys(cols).map((c) => `"${c}"`).join(", ")}) values (gen_random_uuid()::text, ${Object.values(cols).join(", ")}) returning id) select id from ins;`);
const q = (v) => (v === null ? "null" : `'${v}'`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// 条件が満たされるまで待つ（満たされなければ false）
async function until(fn, ms = 12000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(250)) if (await fn()) return true;
  return false;
}
const pushedTo = (from, userId, title) => until(() => readFileSync(LOG, "utf8").slice(from).split("\n").some((l) => l.includes("[push:fallback]") && l.includes(userId) && l.includes(title)));
const logSize = () => readFileSync(LOG, "utf8").length;

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const s = Date.now();
const newPage = async () => (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
const SHOT = process.env.SHOT_DIR ?? "/tmp";
const mails = { a: `ag-a-${s}@example.com`, c: `ag-c-${s}@example.com`, st: `ag-st-${s}@example.com` };
const userIdOf = (mail) => psql(`select id from "User" where email='${mail}';`);

async function registerCompany(page, email, name) {
  await page.goto("http://localhost:3000/register");
  await fillPersonName(page, "担当者");
  await page.fill("#email", email);
  await page.click("button[type=submit]");
  await page.waitForTimeout(500);
  await page.goto(extractMagicLinkFromLog());
  await page.waitForURL("http://localhost:3000/register/company");
  await page.fill("#name", name);
  await page.click("button[type=submit]");
  await page.waitForURL("http://localhost:3000/company");
  return psql(`select id from "Company" where name='${name}';`);
}

const admin = await newPage();
const staff = await newPage();
let dialogText = "";
admin.on("dialog", (d) => { dialogText = d.message(); d.accept(); });

try {
  const A = await registerCompany(admin, mails.a, `派遣元${s}`);
  const C = await registerCompany(await newPage(), mails.c, `依頼主C${s}`);
  const B = psql(`with ins as (insert into "Company" (id, name, "updatedAt") values (gen_random_uuid()::text, '他社${s}', now()) returning id) select id from ins;`);
  psql(`update "Company" set "agencyEnabled"=true, "planTier"='STANDARD', "notificationEmail"='notif-a-${s}@example.com' where id='${A}';`);
  psql(`update "Company" set "notificationEmail"='notif-c-${s}@example.com' where id='${C}';`);

  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=＋スタッフを追加");
  await admin.click("text=招待URLを送る");
  await admin.getByRole("button", { name: "招待URLを発行する" }).click();
  const inviteUrl = await admin.locator("input[readonly]").inputValue();
  await staff.goto(inviteUrl);
  await staff.click("text=アカウントを作成して参加する");
  await fillPersonName(staff, "田中");
  await staff.fill("#email", mails.st);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(500);
  await staff.goto(extractMagicLinkFromLog());
  await staff.click("text=参加する");
  await staff.waitForURL("http://localhost:3000/staff");
  const staffId = userIdOf(mails.st);
  insert("CompanyMembership", { userId: q(staffId), companyId: q(B), role: "'STAFF'" });

  const day = (n) => psql(`select to_char((now() at time zone 'Asia/Tokyo')::date + (${n}), 'YYYY-MM-DD');`);
  const [yesterday, tomorrow] = [day(-1), day(1)];
  const rel = (client, proxy) => insert("CompanyRelationship", { ownerCompanyId: q(A), agencyCompanyId: q(A), clientCompanyId: q(client), proxyName: q(proxy), status: "'ACTIVE'" });
  const shift = (company, date, relId, extra = {}) =>
    insert("Shift", { companyId: q(company), staffUserId: q(staffId), source: relId ? "'CLIENT'" : "'INHOUSE'", companyRelationshipId: q(relId), date: q(date), startTime: "'09:00'", endTime: "'18:00'", taskName: "'作業'", status: "'CONFIRMED'", createdVia: "'ASSIGN'", updatedAt: "now()", ...extra });
  const report = (shiftId, date, status, extra = {}) =>
    insert("WorkReport", { shiftId: q(shiftId), staffUserId: q(staffId), outcome: "'WORKED'", clockIn: q(`${date} 00:00`), clockOut: q(`${date} 09:00`), breakMinutes: "60", computedMinutes: "480", taskName: "'作業'", approvalStatus: q(status), submittedAt: "now()", updatedAt: "now()", ...extra });

  // --- ① 名簿 ---
  const today = day(0);
  report(shift(B, today, null), today, "APPROVED");
  const tpl = insert("ContractTemplate", { companyId: q(B), title: "'他社だけの契約'", employmentType: "'PART_TIME'", workplaceType: "'INHOUSE'", jobDescription: "'作業'", scheduleType: "'SHIFT'", hasOvertime: "false", fixedWeekdays: "'{}'", wageType: "'HOURLY'", wageAmount: "1800", contractPeriodType: "'INDEFINITE'", contractStartDate: "'2025-01-01'", hasRenewal: "false", status: "'LOCKED'", updatedAt: "now()" });
  insert("StaffContract", { templateId: q(tpl), staffUserId: q(staffId), wageAmountSnapshot: "1800", contractStartDate: "'2025-01-01'", status: "'ACTIVE'", updatedAt: "now()" });
  await admin.goto("http://localhost:3000/company/roster");
  await admin.getByText("今月稼働 0h").first().waitFor({ timeout: 15000 }).catch(() => {});
  const roster = await admin.locator("body").innerText();
  log("名簿に他社の稼働時間は入らない", roster.includes("今月稼働 0h"));
  log("名簿に他社の契約は出ない", !roster.includes("他社だけの契約"));

  // --- ② 二重請求 ---
  const relP = rel(null, "仮の依頼主");
  const relN = rel(null, "夜勤の現場");
  const rate = insert("CompanyPlacementRate", { companyId: q(A), companyRelationshipId: q(relP), taskName: "'作業'" });
  insert("CompanyPlacementRateVersion", { placementRateId: q(rate), wageType: "'DAILY'", amount: "15000", effectiveFrom: "'2025-01-01'" });
  const [m2, m1] = [2, 1].map((n) => psql(`select to_char(now() at time zone 'Asia/Tokyo' - interval '${n} month', 'YYYY-MM');`));
  const billed = shift(A, `${m2}-10`, relP);
  report(billed, `${m2}-10`, "APPROVED");
  const editor = (m) => `http://localhost:3000/company/invoices?client=${relP}&month=${m}`;
  const issueBtn = () => admin.getByRole("button", { name: "発行する", exact: false }).last();
  const inv = (m, col) => psql(`select ${col} from "Invoice" where "companyRelationshipId"='${relP}' and "periodLabel"='${m}';`);
  await admin.goto(editor(m2));
  await issueBtn().waitFor();
  psql(`update "Invoice" set "dueDate"='${tomorrow}' where id='${inv(m2, "id")}';`);
  await admin.reload();
  await issueBtn().waitFor();
  // 画面を開いたまま、次の月の請求書で先に発行された
  insert("Invoice", { issuingCompanyId: q(A), companyRelationshipId: q(relP), periodLabel: q(m1), status: "'ISSUED'", invoicedShiftIds: `'["${billed}"]'::jsonb`, updatedAt: "now()" });
  await issueBtn().click();
  await admin.getByTestId("billed-elsewhere").waitFor({ timeout: 15000 }).catch(() => {});
  await admin.screenshot({ path: `${SHOT}/ag-billed.png` });
  log("ほかの請求書で発行済みの勤務は発行されず、知らせる", (await admin.getByTestId("billed-elsewhere").count()) === 1 && inv(m2, "status") === "DRAFT");
  log("その勤務は下書きから外れる", psql(`select count(*) from "InvoiceLine" where "shiftId"='${billed}' and "invoiceId"='${inv(m2, "id")}';`) === "0");
  // 普通に発行 → 修正中 → 次の月で請求 → 「修正をやめる」
  psql(`update "Invoice" set status='DRAFT', "invoicedShiftIds"='[]' where id='${inv(m1, "id")}';`);
  await admin.goto(editor(m2));
  await issueBtn().click();
  log("重ならなければ、これまで通り発行できる", await until(() => inv(m2, "status") === "ISSUED"));
  psql(`update "Invoice" set status='DRAFT' where id='${inv(m2, "id")}';`);
  psql(`update "Invoice" set status='ISSUED', "invoicedShiftIds"=(select "invoicedShiftIds" from "Invoice" where id='${inv(m2, "id")}') where id='${inv(m1, "id")}';`);
  await admin.goto(`http://localhost:3000/company/invoices?month=${m2}`);
  await admin.getByTestId("cancel-invoice-revision").first().click();
  await until(() => dialogText.includes("元に戻せません"));
  log("「修正をやめる」でも二重にならない", dialogText.includes("元に戻せません") && inv(m2, "status") === "DRAFT");
  psql(`update "Invoice" set status='DRAFT', "invoicedShiftIds"='[]' where id='${inv(m1, "id")}';`);
  await admin.reload();
  await admin.getByTestId("cancel-invoice-revision").first().click();
  log("重ならなければ「修正をやめる」で元に戻る", await until(() => inv(m2, "status") === "ISSUED"));

  // --- ③ 依頼主が承認する報告 ---
  const relC = rel(C, null);
  const cs = shift(A, yesterday, relC, { startTime: "'09:00'" });
  const cr = report(cs, yesterday, "PENDING");
  const clock = Date.now() + 2 * 3600e3;
  psql(`update "Company" set "workReportDigestHour"=${new Date(clock + 9 * 3600e3).getUTCHours()}, "workReportDigestSentAt"=null where id in ('${A}','${C}');`);
  await fetch(`http://localhost:3000/api/cron/notifications?job=shift-start-reminders&now=${encodeURIComponent(new Date(clock).toISOString())}`, { headers: { Authorization: "Bearer local-dev-cron-secret-not-for-production" } });
  log("まとめメールの承認リンクは依頼主だけに届く", await until(() => psql(`select string_agg("companyId", ',') from "AccountActionToken" where "workReportId"='${cr}';`) === C));
  const token = (company, name) => {
    psql(`insert into "AccountActionToken" (id, "tokenHash", kind, "workReportId", "companyId", "expiresAt") values (gen_random_uuid()::text, '${createHash("sha256").update(name).digest("hex")}', 'APPROVE_WORK_REPORT', '${cr}', ${q(company)}, now() + interval '1 day');`);
    return `http://localhost:3000/email-actions/approve-work-report/${name}`;
  };
  const mailPage = await newPage();
  await mailPage.goto(token(null, `old-${s}`));
  log("以前に派遣会社へ送ったリンクからは承認できない", (await mailPage.locator("main").innerText()).includes("リンクが無効です"));
  await mailPage.goto(token(C, `client-${s}`));
  await mailPage.getByRole("button", { name: /承認|確定/ }).click();
  log("依頼主に送ったリンクからは承認できる", await until(() => psql(`select "approvalStatus" from "WorkReport" where id='${cr}';`) === "APPROVED"));

  // --- ⑦ 「内容が違う」・出し直し ---
  psql(`update "WorkReport" set "approvalStatus"='NEEDS_CONFIRMATION', "correctedAt"=now(), "approvedAt"=null where id='${cr}';`);
  await staff.goto("http://localhost:3000/staff/timecard");
  let from = logSize();
  await staff.getByRole("button", { name: "内容が違う" }).click();
  log("「内容が違う」の返事が、承認する会社（依頼主）に届く", await pushedTo(from, userIdOf(mails.c), "内容が違う"));
  psql(`delete from "WorkReport" where id='${cr}'; delete from "Shift" where id='${cs}';`);

  // --- ④ スタッフの報告で勤務先が変わっても、会社の手当が残る（＋出し直しの通知） ---
  insert("StaffPlacement", { staffUserId: q(staffId), companyRelationshipId: q(relP) });
  const allow = insert("Allowance", { companyId: q(A), name: "'帯同手当'", amountType: "'FIXED'", staffAmount: "3000", staffCanReport: "false" });
  const own = shift(A, yesterday, null);
  report(own, yesterday, "REJECTED", { rejectionReason: "'時間を直してください'" });
  insert("ShiftAllowance", { shiftId: q(own), allowanceId: q(allow), amount: "3000" });
  await staff.goto("http://localhost:3000/staff/timecard");
  await staff.waitForTimeout(1500);
  await staff.screenshot({ path: `${SHOT}/ag-staff.png`, fullPage: true });
  const wp = staff.locator("select", { has: staff.locator("option", { hasText: "仮の依頼主" }) }).first();
  if ((await wp.count()) === 0) await staff.getByRole("button", { name: /直して|報告/ }).first().click();
  await wp.selectOption({ label: "仮の依頼主" });
  await staff.screenshot({ path: `${SHOT}/ag-staff2.png`, fullPage: true });
  from = logSize();
  await staff.getByRole("button", { name: /提出/ }).last().click();
  log("差し戻した報告の出し直しが会社に届く", await pushedTo(from, userIdOf(mails.a), "直した業務報告が届きました"));
  log("勤務先を変えて報告しても、会社が付けた手当が残る", psql(`select s."companyRelationshipId" || ':' || a.amount from "ShiftAllowance" a join "Shift" s on s.id=a."shiftId" where a."allowanceId"='${allow}';`) === `${relP}:3000`);

  // --- ⑤⑥ 夜勤の振り替え ---
  for (const t of ["夜間清掃", "警備"]) insert("CompanyPlacementRate", { companyId: q(A), companyRelationshipId: q(relN), taskName: q(t) });
  const night = shift(A, tomorrow, relP, { startTime: "'22:00'", endTime: "'05:00'" });
  insert("ShiftAllowance", { shiftId: q(night), allowanceId: q(allow), amount: "3000" });
  await admin.goto(`http://localhost:3000/company/calendar?date=${tomorrow}`);
  await admin.getByRole("button", { name: "シフトを解除" }).first().click();
  await admin.getByLabel("自社都合").check();
  await admin.getByTestId("transfer-radio").check();
  await admin.getByTestId("transfer-to").selectOption({ label: "夜勤の現場" });
  await admin.getByTestId("transfer-task").selectOption("夜間清掃");
  await admin.screenshot({ path: `${SHOT}/ag-transfer.png` });
  await admin.getByTestId("cancel-shift-confirm").click();
  log("夜勤も振り替えられて、業務内容と手当が付く", await until(() => psql(`select s."startTime" || s."endTime" || s."taskName" || a.amount from "Shift" s join "ShiftAllowance" a on a."shiftId"=s.id where s."companyRelationshipId"='${relN}';`) === "22:0005:00夜間清掃3000"));

  console.log(process.exitCode ? "AUDIT GUARDS SMOKE TEST HAD FAILURES" : "AUDIT GUARDS SMOKE TEST PASSED");
} catch (e) {
  console.error(e);
  await admin.screenshot({ path: `${SHOT}/ag-fail-admin.png` }).catch(() => {});
  await staff.screenshot({ path: `${SHOT}/ag-fail-staff.png` }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
}
