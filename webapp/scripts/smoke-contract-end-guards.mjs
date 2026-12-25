import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 契約が終わった人・依頼主の解除まわり：終了後の勤務の案内、月の途中で終わった月給、この先の予定の取り消し、
// 終わった人のテンプレートの編集・削除、オーダーがある依頼主の削除、自分の会社の招待URL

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

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const admin = await (await browser.newContext({ viewport: { width: 1280, height: 1000 } })).newPage();
admin.on("dialog", (d) => d.accept());
const suffix = Date.now();
const companyName = `契約終了確認株式会社${suffix}`;
const SHOT = process.env.SHOT_DIR ?? "/tmp";

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "契約終了確認管理者");
  await admin.fill("#email", `contractend-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", companyName);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='${companyName}';`);
  psql(`update "Company" set "agencyEnabled"=true where id='${companyId}';`);
  const adminId = psql(`select id from "User" where email='contractend-admin-${suffix}@example.com';`);

  // 先月（全部の日が過ぎている月）で確かめる
  const ym = psql(`select to_char(now() at time zone 'Asia/Tokyo' - interval '1 month', 'YYYY-MM');`);
  const [, m] = ym.split("-").map(Number);
  const staff = (name) => {
    const id = insert("User", { email: `'${name}-${suffix}@example.com'`, name: `'${name}'`, updatedAt: "now()" });
    insert("CompanyMembership", { userId: `'${id}'`, companyId: `'${companyId}'`, role: "'STAFF'" });
    return id;
  };
  const contract = (staffId, title, wageType, wage, end, status) => {
    const templateId = insert("ContractTemplate", {
      companyId: `'${companyId}'`, title: `'${title}'`, employmentType: "'PART_TIME'", workplaceType: "'INHOUSE'", jobDescription: "'キャディ'", scheduleType: "'SHIFT'",
      hasOvertime: "false", fixedWeekdays: "'{}'", wageType: `'${wageType}'`, wageAmount: wage, contractPeriodType: "'INDEFINITE'", contractStartDate: "'2025-01-01'", hasRenewal: "false", status: "'LOCKED'", updatedAt: "now()",
    });
    const id = insert("StaffContract", {
      templateId: `'${templateId}'`, staffUserId: `'${staffId}'`, wageAmountSnapshot: wage, contractStartDate: "'2025-01-01'", contractEndDate: end ? `'${end}'` : "null", status: `'${status}'`, consentedAt: "now()", updatedAt: "now()",
    });
    insert("StaffContractWageVersion", { staffContractId: `'${id}'`, wageAmount: wage, effectiveFrom: "'2025-01-01'" });
    return { templateId, id };
  };
  const shift = (staffId, date, relId) =>
    insert("Shift", {
      companyId: `'${companyId}'`, staffUserId: `'${staffId}'`, source: relId ? "'CLIENT'" : "'INHOUSE'", companyRelationshipId: relId ? `'${relId}'` : "null", taskName: relId ? "null" : "'キャディ'",
      date, startTime: "'09:00'", endTime: "'17:00'", status: "'CONFIRMED'", createdVia: "'ASSIGN'", updatedAt: "now()",
    });
  const worked = (staffId, day) => {
    const shiftId = shift(staffId, `'${ym}-${day}'`);
    insert("WorkReport", { shiftId: `'${shiftId}'`, staffUserId: `'${staffId}'`, outcome: "'WORKED'", submittedAt: "now()", approvalStatus: "'APPROVED'", computedMinutes: 480, updatedAt: "now()" });
  };

  // ① 契約が終わった後の勤務：案内が出て、終了日を直すと給料に入る
  const hourly = staff("満了太郎");
  const hourlyContract = contract(hourly, "時給の契約", "HOURLY", 1000, `${ym}-15`, "ACTIVE");
  for (const d of ["10", "16", "17"]) worked(hourly, d);
  await admin.goto(`http://localhost:3000/company/payroll?month=${ym}&staff=${hourly}`);
  const notice = admin.getByTestId("salary-contract-notice");
  await notice.waitFor({ timeout: 60000 });
  log("契約が終わった後の勤務2件を知らせる", (await notice.innerText()).includes(`契約は${m}/15で終わっています。その後の${m}/16〜${m}/17の勤務（2件）`));
  await notice.screenshot({ path: `${SHOT}/contractend-after.png` });
  const total = (id) => psql(`select coalesce(sum(l.amount),0) from "SalarySlipLine" l join "SalarySlip" s on s.id=l."salarySlipId" where s."staffUserId"='${id}' and s."targetMonth"='${ym}';`);
  log("まだ1日分だけ", total(hourly) === "8000");
  await admin.getByTestId("move-contract-end").click();
  await notice.waitFor({ state: "detached", timeout: 30000 });
  log("終了日を直すと3日分になる", total(hourly) === "24000" && psql(`select "contractEndDate" from "StaffContract" where id='${hourlyContract.id}';`).startsWith(`${ym}-17`));

  // ② 月の途中で終わった月給：満額で入り、日割りの案内が出る
  const monthly = staff("月給花子");
  contract(monthly, "月給の契約", "MONTHLY", 250000, `${ym}-20`, "ENDED");
  worked(monthly, "10");
  await admin.goto(`http://localhost:3000/company/payroll?month=${ym}&staff=${monthly}`);
  await notice.waitFor({ timeout: 60000 });
  log("月給が満額で入り、日割りの案内が出る", total(monthly) === "250000" && (await notice.innerText()).includes("月給は満額で入れている"));
  await notice.screenshot({ path: `${SHOT}/contractend-monthly.png` });

  // ③ 契約を終了する時：この先の予定をまとめて取り消せる
  const leaving = staff("退職次郎");
  const leavingContract = contract(leaving, "退職する人の契約", "HOURLY", 1000, null, "ACTIVE");
  for (const n of [5, 6]) shift(leaving, `((now() at time zone 'Asia/Tokyo')::date + ${n})`);
  await admin.goto(`http://localhost:3000/company/roster?staff=${leaving}&tab=contracts`);
  await admin.getByRole("button", { name: "終了する" }).first().click({ timeout: 60000 });
  const future = admin.getByTestId("future-shifts-note");
  await future.waitFor({ timeout: 20000 });
  log("この先の予定2件を知らせる", (await future.innerText()).includes("この先のシフトが2件あります"));
  await admin.screenshot({ path: `${SHOT}/contractend-end.png` });
  await future.getByRole("checkbox").check();
  await admin.getByRole("button", { name: "終了する", exact: true }).last().click();
  await future.waitFor({ state: "detached", timeout: 30000 });
  log("契約が終了し、予定も取り消される", psql(`select (select status from "StaffContract" where id='${leavingContract.id}') || ':' || count(*) from "Shift" where "staffUserId"='${leaving}' and status='CANCELLED';`) === "ENDED:2");
  log("スタッフへのお知らせは1通", psql(`select count(*) from "StaffNotice" where "staffUserId"='${leaving}' and message like '%シフトはなくなりました%';`) === "1");

  // ④ 終わった人だけのテンプレート：編集は複製になり、削除しても契約の記録は残る
  await admin.goto("http://localhost:3000/company/settings?tab=contracts");
  const card = admin.locator("li", { hasText: "退職する人の契約" });
  await card.waitFor({ timeout: 60000 });
  log("「以前に使用（編集は複製されます）」と出る", (await card.innerText()).includes("以前に使用（編集は複製されます）"));
  await card.getByRole("button", { name: "削除", exact: true }).click();
  await card.getByRole("button", { name: "削除する" }).click();
  await card.waitFor({ state: "detached", timeout: 30000 });
  log("一覧から消えても、契約の記録は残る", psql(`select count(*) from "StaffContract" where id='${leavingContract.id}';`) === "1");

  // ⑤ 配属解除：その依頼主の現場の予定だけを知らせて取り消す
  const relId = insert("CompanyRelationship", { ownerCompanyId: `'${companyId}'`, agencyCompanyId: `'${companyId}'`, proxyName: "'確認ゴルフ場'" });
  const placed = staff("配属三郎");
  insert("StaffPlacement", { staffUserId: `'${placed}'`, companyRelationshipId: `'${relId}'` });
  const clientShift = shift(placed, "((now() at time zone 'Asia/Tokyo')::date + 5)", relId);
  const ownShift = shift(placed, "((now() at time zone 'Asia/Tokyo')::date + 6)");
  await admin.goto(`http://localhost:3000/company/roster?client=${relId}`);
  await admin.locator("div.fixed.inset-0.z-30").last().getByRole("button", { name: "スタッフ一覧" }).click({ timeout: 60000 });
  await admin.getByRole("button", { name: "配属解除", exact: true }).first().click();
  await future.waitFor({ timeout: 20000 });
  log("その依頼主の予定1件だけを知らせる", (await future.innerText()).includes("この先のシフトが1件あります"));
  await admin.screenshot({ path: `${SHOT}/contractend-unplace.png` });
  await future.getByRole("checkbox").check();
  await admin.getByRole("button", { name: "配属解除する" }).click();
  await admin.waitForTimeout(3000);
  log("その依頼主の予定だけ取り消される", psql(`select (select status from "Shift" where id='${clientShift}') || ':' || (select status from "Shift" where id='${ownShift}');`) === "CANCELLED:CONFIRMED");

  // ⑥ 自分の会社の招待URLは使えない
  const token = `selfinvite${suffix}`;
  insert("InviteToken", { token: `'${token}'`, kind: "'CLIENT_UPGRADE'", companyId: `'${companyId}'`, createdByUserId: `'${adminId}'`, expiresAt: "now() + interval '1 day'" });
  await admin.goto(`http://localhost:3000/invite/${token}`);
  await admin.locator("form button[type=submit]").first().click();
  await admin.getByText("これは自分の会社の招待URLです").waitFor({ timeout: 30000 });
  log("自分の会社の招待URLは断る", psql(`select count(*) from "CompanyRelationship" where "clientCompanyId"='${companyId}';`) === "0");
} catch (error) {
  console.error(error);
  process.exitCode = 1;
  await admin.screenshot({ path: `${SHOT}/contractend-error.png` }).catch(() => {});
} finally {
  await browser.close();
}
