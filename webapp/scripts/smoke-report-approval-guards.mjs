import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 承認まわりの守り：未承認の勤務を給料明細で知らせて承認できる、仮スタッフの報告は直したら承認済みになる、
// 出勤したシフトは解除も入れ替えもされない、業務内容をまとめる前に給料の単価が変わる人を出す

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
const companyName = `承認の守り株式会社${suffix}`;
const SHOT = process.env.SHOT_DIR ?? "/tmp";

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "承認の守り管理者");
  await admin.fill("#email", `reportguard-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", companyName);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='${companyName}';`);
  psql(`update "Company" set "agencyEnabled"=true where id='${companyId}';`);

  // 先月（全部の日が過ぎている月）で確かめる
  const ym = psql(`select to_char(now() at time zone 'Asia/Tokyo' - interval '1 month', 'YYYY-MM');`);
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
  const worked = (staffId, day, status = "APPROVED", relId) => {
    const shiftId = shift(staffId, `'${ym}-${day}'`, relId);
    insert("WorkReport", { shiftId: `'${shiftId}'`, staffUserId: `'${staffId}'`, outcome: "'WORKED'", submittedAt: "now()", clockIn: `'${ym}-${day} 00:00:00'`, clockOut: `'${ym}-${day} 08:00:00'`, approvalStatus: `'${status}'`, computedMinutes: 480, updatedAt: "now()" });
    return shiftId;
  };

  const slipTotal = (id) => psql(`select coalesce(sum(l.amount),0) from "SalarySlipLine" l join "SalarySlip" s on s.id=l."salarySlipId" where s."staffUserId"='${id}';`);
  const detail = admin.getByRole("dialog", { name: "業務報告の詳細" });

  // ① 未承認の勤務が残っていることを給料明細で知らせ、そこから承認できる
  const taro = staff("未承認太郎");
  contract(taro, "時給の契約", "HOURLY", 1000, null, "ACTIVE");
  worked(taro, "10");
  worked(taro, "11", "PENDING");
  await admin.goto(`http://localhost:3000/company/payroll?month=${ym}&staff=${taro}`);
  const unapproved = admin.getByTestId("unapproved-work");
  await unapproved.waitFor({ timeout: 60000 });
  log("未承認の勤務1件を知らせる", (await unapproved.innerText()).includes("まだ承認されていない勤務が1件") && slipTotal(taro) === "8000");
  await admin.screenshot({ path: `${SHOT}/reportguard-unapproved.png` });
  await unapproved.getByRole("button", { name: "確認する" }).click();
  await detail.getByRole("button", { name: "承認する" }).click({ timeout: 30000 });
  await detail.getByText("承認しました。").waitFor({ timeout: 30000 });
  await detail.getByRole("button", { name: "閉じる" }).click().catch(() => {});
  await admin.reload();
  await admin.getByText("勤務内訳").waitFor({ timeout: 30000 });
  log("承認すると明細に入り、案内が消える", slipTotal(taro) === "16000" && (await unapproved.count()) === 0);

  // ② 仮スタッフの報告は、直したらそのまま承認済みになる（本人は確認できないため）
  const proxy = staff("仮花子");
  psql(`update "User" set "isProxy"=true where id='${proxy}';`);
  contract(proxy, "時給の契約", "HOURLY", 1000, null, "ACTIVE");
  const proxyShift = worked(proxy, "12", "PENDING");
  await admin.goto(`http://localhost:3000/company/payroll?month=${ym}&staff=${proxy}`);
  await unapproved.getByRole("button", { name: "確認する" }).click({ timeout: 60000 });
  await detail.getByRole("button", { name: "内容を直す" }).waitFor({ timeout: 30000 });
  log("仮スタッフには「スタッフに直してもらう」を出さない", (await detail.getByRole("button", { name: "スタッフに直してもらう" }).count()) === 0);
  await detail.getByRole("button", { name: "内容を直す" }).click();
  await detail.getByText("直すと、そのまま承認済みになります。").waitFor();
  await detail.screenshot({ path: `${SHOT}/reportguard-proxy.png` });
  await detail.locator('input[type="time"]').nth(1).fill("16:00");
  await detail.getByRole("button", { name: "保存して承認する" }).click();
  await detail.getByText("直して承認しました。").waitFor({ timeout: 30000 });
  log("直した時間で承認済みになる", psql(`select "approvalStatus"||':'||"computedMinutes" from "WorkReport" where "shiftId"='${proxyShift}';`) === "APPROVED:420");

  // ③ 業務内容をまとめる前に、給料の単価が変わる人を出す
  const relId = insert("CompanyRelationship", { agencyCompanyId: `'${companyId}'`, ownerCompanyId: `'${companyId}'`, proxyName: "'まとめゴルフ'", status: "'ACTIVE'" });
  for (const [name, amount] of [["キャディ業務", 12000], ["キャディー", 9000]]) {
    insert("CompanyPlacementRate", { companyId: `'${companyId}'`, companyRelationshipId: `'${relId}'`, taskName: `'${name}'` });
    const rateId = insert("StaffTaskRate", { companyId: `'${companyId}'`, staffUserId: `'${taro}'`, companyRelationshipId: `'${relId}'`, taskName: `'${name}'` });
    insert("StaffTaskRateVersion", { staffTaskRateId: `'${rateId}'`, wageType: "'DAILY'", amount, effectiveFrom: "'2025-01-01'" });
  }
  await admin.goto(`http://localhost:3000/company/roster?client=${relId}`);
  await admin.locator("div.fixed.inset-0.z-30").last().getByRole("button", { name: /単価/ }).first().click({ timeout: 60000 });
  await admin.getByRole("button", { name: "業務内容をまとめる" }).click();
  await admin.getByTestId("merge-from").selectOption("キャディ業務");
  await admin.getByTestId("merge-to").selectOption("キャディー");
  const changes = admin.getByTestId("merge-staff-rate-changes");
  await changes.waitFor({ timeout: 30000 });
  log("給料の単価が変わる人と金額を出す", (await changes.innerText()).includes("未承認太郎（キャディ業務）：日給12,000円 → 日給9,000円"));
  await admin.getByTestId("task-name-merge-modal").screenshot({ path: `${SHOT}/reportguard-merge.png` });

  // ④ 出勤したシフトは、解除も入れ替えもされない
  const today = psql(`select to_char(now() at time zone 'Asia/Tokyo', 'YYYY-MM-DD');`);
  const working = staff("勤務中次郎");
  const workingShift = shift(working, `'${today}'`);
  insert("WorkReport", { shiftId: `'${workingShift}'`, staffUserId: `'${working}'`, outcome: "'WORKED'", clockIn: "now()", updatedAt: "now()" });
  insert("ShiftRequest", { staffUserId: `'${working}'`, companyId: `'${companyId}'`, desire: "'WORK'", dates: `ARRAY['${today}']::date[]`, status: "'PENDING'" });

  await admin.goto(`http://localhost:3000/company/calendar?date=${today}`);
  await admin.getByRole("button", { name: "シフトを解除" }).first().click({ timeout: 60000 });
  const modal = admin.locator("div.fixed.inset-0.z-20").last();
  await modal.getByTestId("cancel-shift-confirm").click();
  await modal.getByText("もう出勤しているので解除できません").waitFor({ timeout: 30000 });
  await modal.screenshot({ path: `${SHOT}/reportguard-cancel.png` });
  log("出勤したシフトは解除できない", psql(`select status from "Shift" where id='${workingShift}';`) === "CONFIRMED");

  await admin.goto(`http://localhost:3000/company/calendar?date=${today}`);
  await admin.locator("li", { hasText: "勤務中次郎さん" }).getByRole("button", { name: "シフト作成" }).click({ timeout: 60000 });
  await modal.getByRole("button", { name: /社内（自社スタッフとして勤務）/ }).click();
  await modal.getByRole("button", { name: "業務内容を選ばずに次へ" }).click();
  await modal.getByText("日付を選択（複数選択可）").waitFor();
  await modal.getByRole("button", { name: "次へ" }).click();
  await modal.getByText("内容を確認してください").waitFor();
  const create = modal.getByRole("button", { name: /件のシフトを作成|シフトを作成する|作成する/ }).last();
  await create.click();
  await modal.getByText("出勤済みのため、そのまま残ります").waitFor({ timeout: 30000 });
  await modal.screenshot({ path: `${SHOT}/reportguard-conflict.png` });
  await modal.getByRole("checkbox").last().check();
  await create.click();
  await admin.waitForTimeout(3000);
  log("続けて作っても、出勤したシフトは消えない", psql(`select string_agg(status::text, ',') from "Shift" where "staffUserId"='${working}';`) === "CONFIRMED,CONFIRMED");
} catch (error) {
  console.error(error);
  process.exitCode = 1;
  await admin.screenshot({ path: `${SHOT}/reportguard-error.png` }).catch(() => {});
} finally {
  await browser.close();
}
