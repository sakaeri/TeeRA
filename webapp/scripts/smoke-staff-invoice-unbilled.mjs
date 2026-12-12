import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";

// スタッフの請求書は「請求に使ったかどうか」で判断する：
// ・前の月に請求し忘れた承認済みの勤務も、次の請求書に自動で入る（「前月以前の分を含む」）
// ・✅を外して途中の日までにして出し（対象期間は✅を付けた最後の日まで）、残りは「次の請求書を作る」で2枚目に（週払い）
// ・一度請求に使った勤務は、ほかの請求書（前の月の分を後から作っても）に入らない
// ・同じ人・同じ月の請求書は、何枚届いても開くのは1回分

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
function prevMonth() {
  const d = new Date(Date.now() + 9 * 3600e3);
  const p = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
  return `${p.getUTCFullYear()}-${String(p.getUTCMonth() + 1).padStart(2, "0")}`;
}

async function registerCompany(page, name, email) {
  await page.goto("http://localhost:3000/register");
  await page.fill("#name", "請求本部");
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
const admin = await (await browser.newContext()).newPage();
const staff = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
const other = await (await browser.newContext()).newPage();
const suffix = Date.now();
const companyName = `未請求確認株式会社${suffix}`;
const month = prevMonth();

try {
  const companyId = await registerCompany(admin, companyName, `sinvu-admin-${suffix}@example.com`);
  psql(`update "Company" set "teeBalance"=5 where id='${companyId}';`); // 無料プラン（無料枠0）＋5Tee

  // スタッフを招待して登録
  await admin.goto("http://localhost:3000/company/roster");
  await admin.getByText("＋スタッフを追加").first().click();
  await admin.click("text=本アカウントを招待");
  await admin.getByRole("button", { name: "招待URLを発行する" }).click();
  await admin.waitForSelector("input[readonly]");
  const inviteUrl = await admin.locator("input[readonly]").inputValue();
  await staff.goto(inviteUrl);
  await staff.click("text=アカウントを作成して参加する");
  await staff.fill("#name", "委託太郎");
  await staff.fill("#email", `sinvu-staff-${suffix}@example.com`);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(400);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(new RegExp("/invite/"));
  await staff.click("text=参加する");
  await staff.waitForURL("http://localhost:3000/staff");
  const staffId = psql(`select id from "User" where email='sinvu-staff-${suffix}@example.com';`);

  // 業務委託ではない間は、メニューに請求書が出ない
  await staff.goto("http://localhost:3000/staff/contracts");
  log("業務委託の契約が無い人には「請求書」が出ない", (await staff.locator('a[href="/staff/invoices"]').count()) === 0);

  // 業務委託の契約（同意済み・時給1,200円）と、先月の承認済みの勤務2件（8時間・4時間30分）
  const tpl = psql(
    `insert into "ContractTemplate" (id, "companyId", title, "employmentType", "workplaceType", "jobDescription", "scheduleType", "wageType", "wageAmount", "contractPeriodType", "contractStartDate", status, "updatedAt") values (gen_random_uuid()::text, '${companyId}', '業務委託契約', 'CONTRACTOR', 'INHOUSE', 'キャディ', 'SHIFT', 'HOURLY', 1200, 'INDEFINITE', '2026-01-01', 'LOCKED', now()) returning id;`,
  );
  const contractId = psql(
    `insert into "StaffContract" (id, "templateId", "staffUserId", "wageAmountSnapshot", "contractStartDate", status, "consentedAt", "partyName", "partyAddress", "updatedAt") values (gen_random_uuid()::text, '${tpl}', '${staffId}', 1200, '2026-01-01', 'ACTIVE', now(), '委託 太郎', '東京都千代田区1-1', now()) returning id;`,
  );
  psql(`insert into "StaffContractWageVersion" (id, "staffContractId", "wageAmount", "effectiveFrom") values (gen_random_uuid()::text, '${contractId}', 1200, '2026-01-01');`);
  psql(`update "CompanyMembership" set "bankName"='テスト銀行', "branchName"='本店', "accountType"='普通', "accountNumber"='1234567', "accountHolderName"='イタク タロウ' where "userId"='${staffId}';`);
  const addShift = (date, minutes) => {
    const shiftId = psql(
      `insert into "Shift" (id, "companyId", "staffUserId", source, "taskName", date, "startTime", "endTime", "isAllDay", "isUndecided", status, "createdVia", "createdAt", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'INHOUSE', 'キャディ', '${date}', '08:00', '17:00', false, false, 'CONFIRMED', 'ASSIGN', now(), now()) returning id;`,
    );
    psql(
      `insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "approvalStatus", "computedMinutes", "submittedAt", "createdAt", "updatedAt") values (gen_random_uuid()::text, '${shiftId}', '${staffId}', 'WORKED', 'APPROVED', ${minutes}, now(), now(), now());`,
    );
    return shiftId;
  };
  const [my, mm] = month.split("-").map(Number);
  const earlierDate = new Date(Date.UTC(my, mm - 2, 25)).toISOString().slice(0, 10); // 前の月（請求し忘れ）
  const earlierMonth = earlierDate.slice(0, 7);
  const forgotten = addShift(earlierDate, 60);
  addShift(`${month}-05`, 60);
  addShift(`${month}-12`, 60);
  const late = addShift(`${month}-20`, 60);

  // --- 1枚目：前の月の分も自動で入る。12日までの分だけにして提出 ---
  await staff.goto(`http://localhost:3000/staff/invoices?month=${month}&newFor=${companyId}`);
  const editor = staff.getByTestId("staff-invoice-editor");
  await editor.waitFor();
  const earlierBox = editor.getByTestId("staff-invoice-earlier-box");
  log("前の月に請求し忘れた勤務は、別の枠「前の月以前で、まだ請求していない勤務が1件あります」に出る", (await earlierBox.count()) === 1 && (await earlierBox.innerText()).includes("まだ請求していない勤務が1件あります"));
  log("「この日までの分だけにする」の欄は無い", (await staff.getByTestId("staff-invoice-until").count()) === 0);
  const checks = editor.getByTestId("staff-invoice-line-check");
  const earlierCheck = earlierBox.getByTestId("staff-invoice-line-check");
  log("その月の勤務（3件）は最初から✅、前の月の分は最初は✅なし", (await checks.count()) === 4 && (await checks.nth(1).isChecked()) && (await checks.nth(3).isChecked()) && !(await earlierCheck.isChecked()));
  // 「全部入れる」で前の月の分に✅、「全部外す」で外れる
  await earlierBox.getByRole("button", { name: "全部入れる" }).click();
  log("「全部入れる」で前の月の分に✅が付く", await earlierCheck.isChecked());
  await earlierBox.getByRole("button", { name: "全部外す" }).click();
  log("「全部外す」で✅が外れる", !(await earlierCheck.isChecked()));
  // 行（日付・業務のあたり）を押しても✅を付け外しできる
  await earlierBox.getByTestId("staff-invoice-line-row").first().click({ position: { x: 120, y: 10 } });
  log("勤務の行を押すと✅が付く", await earlierCheck.isChecked());
  await earlierBox.getByTestId("staff-invoice-line-row").first().click({ position: { x: 120, y: 10 } });
  log("もう一度押すと✅が外れる", !(await earlierCheck.isChecked()));
  await staff.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/invoice-earlier-box.png" });
  // 20日は✅を押して外す（未請求のまま残る）
  await checks.last().click();
  log("20日の✅を外せる", !(await checks.last().isChecked()));
  staff.on("dialog", (d) => d.accept());
  await editor.getByRole("button", { name: /提出/ }).last().click();
  await staff.getByText("請求書を提出しました").waitFor();
  const first = psql(`select "workLines"::text||'|'||jsonb_array_length("workLines") from "StaffInvoice" where "staffUserId"='${staffId}' and sequence=1;`).split("|");
  log("✅を外した前の月の分と20日は入らず、2件で提出される", first[1] === "2" && !first[0].includes(forgotten) && !first[0].includes(late));
  const firstRange = psql(`select "periodRangeLabel" from "StaffInvoice" where "staffUserId"='${staffId}' and sequence=1;`);
  log("対象期間は✅を付けた最後の勤務の日（12日）まで", firstRange.endsWith(`〜${mm}/12`));

  // --- 2枚目：残りの勤務だけ ---
  await staff.goto(`http://localhost:3000/staff/invoices?month=${month}&company=${companyId}&seq=1`);
  await staff.getByTestId("staff-invoice-next").click();
  await editor.waitFor();
  const secondText = await editor.innerText();
  log("「次の請求書を作る」で2枚目になり、残り（20日と、✅を外した前の月の分）だけが出る", secondText.includes(`${mm}/20`) && !secondText.includes(`${mm}/5 `) && (await editor.getByTestId("staff-invoice-line-check").count()) === 2);
  // 前の月の分は2枚目でもまた「どうしますか」の枠に出る。今回は入れる
  await editor.getByTestId("staff-invoice-earlier-box").getByRole("button", { name: "全部入れる" }).click();
  await editor.getByRole("button", { name: /提出/ }).last().click();
  await staff.getByText("請求書を提出しました").waitFor();
  const second = psql(`select "workLines"::text||'|'||"periodRangeLabel" from "StaffInvoice" where "staffUserId"='${staffId}' and sequence=2;`);
  log("2枚目には1枚目の勤務が入らず、前の月の分を含むと残る", second.includes(late) && second.includes(forgotten) && second.includes("前月以前の分を含む"));

  // --- 前の月の請求書を後から作っても、もう使った勤務は入らない ---
  await staff.goto(`http://localhost:3000/staff/invoices?month=${earlierMonth}&newFor=${companyId}`);
  await editor.waitFor();
  log("前の月の請求書を後から作っても、請求済みの勤務は入らない", (await editor.innerText()).includes("まだ請求していない承認済みの勤務はありません"));

  // --- 会社：同じ人・同じ月の請求書は、何枚届いても開くのは1回分 ---
  admin.on("dialog", (d) => d.accept());
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}`);
  const list = admin.getByTestId("received-staff-invoices");
  await list.waitFor();
  log("届いた請求書の一覧に2枚目と対象期間が出る", (await list.innerText()).includes("（2枚目）") && (await list.innerText()).includes("前月以前の分を含む"));
  await list.getByRole("button", { name: /委託太郎/ }).filter({ hasNotText: "2枚目" }).click();
  await admin.waitForURL(/staffInvoice=/);
  const afterFirst = Number(psql(`select "teeBalance" from "Company" where id='${companyId}';`));
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}`);
  await admin.getByTestId("received-staff-invoices").getByRole("button", { name: /2枚目/ }).click();
  await admin.waitForURL(/staffInvoice=/);
  const afterSecond = Number(psql(`select "teeBalance" from "Company" where id='${companyId}';`));
  log("1枚目を開くと1Tee、同じ月の2枚目は無料", afterFirst === 4 && afterSecond === 4);

  // 2枚とも承認すると、発行履歴に同じ名前が2行並ぶので、どの期間の分かを添える
  psql(`update "StaffInvoice" set status='APPROVED', "reviewedAt"=now() where "staffUserId"='${staffId}';`);
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}`);
  const ranges = await admin.getByTestId("invoice-work-range").allInnerTexts();
  log("同じ人の請求書が2枚ある時は、名前の横に期間が出る（2行とも）", ranges.length === 2 && ranges.every((r) => /\d+\/\d+/.test(r)) && ranges[0] !== ranges[1]);

  // 支払明細（給料明細）には、請求書に入れた勤務を載せない（二重払いにしない）
  const staffUserIdForSlip = staffId;
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}&staff=${staffUserIdForSlip}`);
  await admin.getByTestId("invoiced-shift-note").waitFor({ timeout: 15000 });
  // この人のこの月の勤務は全部請求書に入っているので「すべて受け取り済み」（支払明細は要らない等の余計な一言は付けない）
  const noteText = await admin.getByTestId("invoiced-shift-note").innerText();
  log("支払明細の画面に「この月の勤務は、すべてスタッフの請求書で受け取り済みです。」と出る", noteText === "この月の勤務は、すべてスタッフの請求書で受け取り済みです。");
  log("「この月は…承認済みです（支払明細の発行は要りません）」の案内は出ない", !(await admin.textContent("body")).includes("支払明細の発行は要りません"));
  const invoicedIds = psql(
    `select string_agg(l->>'shiftId', ',') from "StaffInvoice" s, jsonb_array_elements(s."workLines") l where s."staffUserId"='${staffId}';`,
  ).split(",");
  const slipShiftIds = psql(
    `select coalesce(string_agg(l."shiftId", ','), '') from "SalarySlipLine" l join "SalarySlip" s on s.id=l."salarySlipId" where s."staffUserId"='${staffId}' and s."targetMonth"='${month}' and l.kind='SHIFT';`,
  ).split(",").filter(Boolean);
  log("請求書に入れた勤務は、支払明細の勤務の行に入らない", slipShiftIds.every((id) => !invoicedIds.includes(id)));
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
console.log(process.exitCode ? "STAFF INVOICE UNBILLED SMOKE TEST FAILED" : "STAFF INVOICE UNBILLED SMOKE TEST PASSED");
