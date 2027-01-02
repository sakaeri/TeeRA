import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// スタッフの業務報告の画面で、会社が付けた手当が分かる：
// ・会社だけが付ける手当（スタッフが選べない）も「会社が付けた手当：帯同手当 1,000円」と読むだけで出る（自分で付け直さないように）
// ・承認済みの報告にも付いている手当が出て、「承認済みのため直せません」と出る
// ・カレンダーのその日にも同じ手当が出る。給料から引くもの（食堂など）は − を付ける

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

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const admin = await (await browser.newContext()).newPage();
const staff = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
const suffix = Date.now();

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "手当表示担当");
  await admin.fill("#email", `sca-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", `手当表示株式会社${suffix}`);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='手当表示株式会社${suffix}';`);

  await admin.goto("http://localhost:3000/company/roster");
  await admin.getByText("＋スタッフを追加").first().click();
  await admin.click("text=招待URLを送る");
  await admin.getByRole("button", { name: "招待URLを発行する" }).click();
  await admin.waitForSelector("input[readonly]");
  const inviteUrl = await admin.locator("input[readonly]").inputValue();
  await staff.goto(inviteUrl);
  await staff.click("text=アカウントを作成して参加する");
  await fillPersonName(staff, "手当表示スタッフ");
  await staff.fill("#email", `sca-staff-${suffix}@example.com`);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(400);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(new RegExp("/invite/"));
  await staff.click("text=参加する");
  await staff.waitForURL("http://localhost:3000/staff");
  const staffId = psql(`select id from "User" where email='sca-staff-${suffix}@example.com';`);

  // 会社だけが付ける帯同手当と、スタッフが自分で付けられるチップ
  const bandoId = psql(
    `insert into "Allowance" (id, "companyId", name, "amountType", "staffAmount", "billToClient", "staffCanReport", "createdAt") values (gen_random_uuid()::text, '${companyId}', '帯同手当', 'FIXED', 1000, false, false, now()) returning id;`,
  );
  psql(`insert into "Allowance" (id, "companyId", name, "amountType", "billToClient", "staffCanReport", "createdAt") values (gen_random_uuid()::text, '${companyId}', 'チップ', 'VARIABLE', false, true, now());`);
  const day = (n) => psql(`select ((now() at time zone 'Asia/Tokyo')::date - ${n})::text;`);
  const addShift = (date, status) => {
    const id = psql(
      `insert into "Shift" (id, "companyId", "staffUserId", source, date, "startTime", "endTime", "taskName", status, "createdVia", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', 'INHOUSE', '${date}', '08:00', '17:00', 'キャディ', 'CONFIRMED', 'ASSIGN', now()) returning id;`,
    );
    psql(
      `insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "approvalStatus", "clockIn", "clockOut", "breakMinutes", "computedMinutes", "submittedAt", "rejectionReason", "updatedAt") values (gen_random_uuid()::text, '${id}', '${staffId}', 'WORKED', '${status}', '${date} 08:00:00+09', '${date} 17:00:00+09', 60, 480, now(), ${status === "REJECTED" ? "'確認のため'" : "null"}, now());`,
    );
    psql(`insert into "ShiftAllowance" (id, "shiftId", "allowanceId", amount, "createdAt") values (gen_random_uuid()::text, '${id}', '${bandoId}', 1000, now());`);
    return id;
  };
  const rejectedDate = day(2);
  const approvedDate = day(3);
  addShift(rejectedDate, "REJECTED");
  const approvedId = addShift(approvedDate, "APPROVED");
  // 給料から引くもの（食堂）も付いている
  const mealId = psql(
    `insert into "Allowance" (id, "companyId", name, "amountType", "staffAmount", "isDeduction", "billToClient", "staffCanReport", "createdAt") values (gen_random_uuid()::text, '${companyId}', '食堂利用', 'FIXED', 300, true, false, false, now()) returning id;`,
  );
  psql(`insert into "ShiftAllowance" (id, "shiftId", "allowanceId", amount, "createdAt") values (gen_random_uuid()::text, '${approvedId}', '${mealId}', 300, now() + interval '1 second');`);

  await staff.goto("http://localhost:3000/staff/timecard");
  const rejectedCard = staff.locator("li", { hasText: rejectedDate }).first();
  const note = rejectedCard.getByTestId("company-allowances");
  await note.waitFor({ timeout: 15000 });
  const noteText = await note.innerText();
  log("差し戻された報告の手当の欄に「会社が付けた手当：帯同手当 1,000円」と出る", noteText.includes("帯同手当 1,000円") && noteText.includes("付け直さなくて大丈夫"));
  log("会社だけが付ける手当は、選ぶ欄には出ない（チップだけ）", (await rejectedCard.getByRole("checkbox", { name: "帯同手当" }).count()) === 0 && (await rejectedCard.getByRole("checkbox", { name: "チップ" }).count()) === 1);

  // 承認済みの報告（過去の報告の中）
  const more = staff.getByText(/過去の報告/).first();
  if (await more.count()) await more.click().catch(() => {});
  const approvedCard = staff.locator("li", { hasText: approvedDate }).first();
  await approvedCard.getByTestId("report-allowances").waitFor({ timeout: 15000 });
  log("承認済みの報告に、付いている手当が出る", (await approvedCard.getByTestId("report-allowances").innerText()).includes("帯同手当 1,000円"));
  log("承認済みの報告に「承認済みのため直せません」と出る", (await approvedCard.getByTestId("approved-locked-note").count()) === 1);

  log("給料から引くものは − を付けて出す", (await approvedCard.getByTestId("report-allowances").innerText()) === "手当：帯同手当 1,000円・食堂利用 −300円");

  // カレンダーのその日を開いても、同じ手当が出る
  const [y, m] = approvedDate.split("-").map(Number);
  await staff.goto(`http://localhost:3000/staff?y=${y}&m=${m}&day=${approvedDate}`);
  await staff.getByRole("button", { name: /手当表示株式会社.*承認済み/s }).last().click({ timeout: 30000 });
  await staff.getByTestId("shift-allowances").waitFor({ timeout: 15000 });
  if (process.env.SHOT) await staff.screenshot({ path: `${process.env.SHOT}/allowance-cal.png` });
  log("カレンダーのその日にも、同じ手当が出る", (await staff.getByTestId("shift-allowances").innerText()) === "手当：帯同手当 1,000円・食堂利用 −300円");

  // 元のシフトの時間は、決まっていた時だけ出す（「未定」とは出さない）
  const detail = () => staff.locator("li", { has: staff.getByTestId("shift-allowances") }).last().innerText();
  log("報告した後も、元のシフトの時間が見られる", (await detail()).includes("シフト：08:00〜17:00"));
  psql(`update "Shift" set "isUndecided"=true, "startTime"=null, "endTime"=null where id='${approvedId}';`);
  await staff.reload();
  await staff.getByRole("button", { name: /手当表示株式会社.*承認済み/s }).last().click({ timeout: 30000 });
  await staff.getByTestId("shift-allowances").waitFor({ timeout: 15000 });
  log("時間未定だったシフトでは「未定」と出さない", !/未定|シフト：/.test(await detail()));
  if (process.env.SHOT) await staff.screenshot({ path: `${process.env.SHOT}/allowance-cal.png` });

  console.log(process.exitCode ? "STAFF COMPANY ALLOWANCES SMOKE TEST HAD FAILURES" : "STAFF COMPANY ALLOWANCES SMOKE TEST PASSED");
} catch (err) {
  console.error("STAFF COMPANY ALLOWANCES SMOKE TEST FAILED", err);
  await staff.screenshot({ path: "/tmp/smoke-staff-company-allowances-failure.png", fullPage: true });
  process.exitCode = 1;
} finally {
  await browser.close();
}
