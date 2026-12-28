import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { requestSlipToStaff } from "./_lib/companyStaffInvoice.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 週払い（業務委託の人）：
// ・支払明細の「〜◯/◯までの勤務 ▾」で最後の日を選ぶと、それより後の勤務は入らない
// ・スタッフに確認を依頼した後、一覧の「＋次の分を作る」で2枚目（残りの勤務）ができる
// ・後から承認した前の週の勤務は、まだ明細に入っていなければ次の明細に入る
// ・Teeは同じ人・同じ月で1回分だけ。請求書は2枚目として作られ、対象期間が入る
// ・一覧に「（2枚目）◯/8〜◯/15」と出る
// ・勤務内訳の見出しの下に「〜月末までの勤務 ▾」。押した時の画面で日付を選ぶ。途中までにすると「〜◯/7までの勤務」
// ・月をまたぐ週：前の月を途中までにすると、残りは次の月の1枚目に「前の月の残り」として出て、入れると請求書の対象期間が「◯/28〜」になる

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
async function waitDb(sql, expected, ms = 8000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (psql(sql) === expected) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}
function monthAgo(n) {
  const d = new Date(Date.now() + 9 * 3600e3);
  const p = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - n, 1));
  return `${p.getUTCFullYear()}-${String(p.getUTCMonth() + 1).padStart(2, "0")}`;
}

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const admin = await (await browser.newContext()).newPage();
const suffix = Date.now();
const companyName = `週払い株式会社${suffix}`;
const m = monthAgo(1);
const mm = Number(m.slice(5, 7));
const m0 = monthAgo(0);
const mm0 = Number(m0.slice(5, 7));

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "給与担当");
  await admin.fill("#email", `weekly-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", companyName);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='${companyName}';`);
  psql(`update "Company" set "teeBalance"=5 where id='${companyId}';`);

  const tpl = psql(
    `insert into "ContractTemplate" (id, "companyId", title, "employmentType", "workplaceType", "jobDescription", "scheduleType", "wageType", "wageAmount", "contractPeriodType", "contractStartDate", status, "updatedAt") values (gen_random_uuid()::text, '${companyId}', '業務委託契約', 'CONTRACTOR', 'INHOUSE', 'キャディ', 'SHIFT', 'HOURLY', 1000, 'INDEFINITE', '2026-01-01', 'LOCKED', now()) returning id;`,
  );
  const addStaff = (key, name) => {
    const id = psql(
      `with ins as (insert into "User" (id, email, name, "updatedAt") values (gen_random_uuid()::text, 'weekly-${key}-${suffix}@example.com', '${name}', now()) returning id) select id from ins;`,
    );
    psql(`insert into "CompanyMembership" (id, "userId", "companyId", role) values (gen_random_uuid()::text, '${id}', '${companyId}', 'STAFF');`);
    const contractId = psql(
      `insert into "StaffContract" (id, "templateId", "staffUserId", "wageAmountSnapshot", "contractStartDate", status, "consentedAt", "partyName", "partyAddress", "updatedAt") values (gen_random_uuid()::text, '${tpl}', '${id}', 1000, '2026-01-01', 'ACTIVE', now(), '${name}', '東京都', now()) returning id;`,
    );
    psql(`insert into "StaffContractWageVersion" (id, "staffContractId", "wageAmount", "effectiveFrom") values (gen_random_uuid()::text, '${contractId}', 1000, '2026-01-01');`);
    return id;
  };
  const staffId = addStaff("staff", "週払太郎");
  const addShiftFor = (sid, date, minutes) => {
    const shiftId = psql(
      `insert into "Shift" (id, "companyId", "staffUserId", source, "taskName", date, "startTime", "endTime", "isAllDay", "isUndecided", status, "createdVia", "createdAt", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${sid}', 'INHOUSE', 'キャディ', '${date}', '08:00', '17:00', false, false, 'CONFIRMED', 'ASSIGN', now(), now()) returning id;`,
    );
    psql(
      `insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "approvalStatus", "computedMinutes", "submittedAt", "createdAt", "updatedAt") values (gen_random_uuid()::text, '${shiftId}', '${sid}', 'WORKED', 'APPROVED', ${minutes}, now(), now(), now());`,
    );
    return shiftId;
  };
  const addShift = (day, minutes) => addShiftFor(staffId, `${m}-${day}`, minutes);
  // 「〜◯/◯までの勤務 ▾」→ 日付を選んで「この日までにする」
  const setEnd = async (date) => {
    await admin.getByTestId("slip-period-open").click();
    await admin.getByTestId("slip-period-end").fill(date);
    if (process.env.SHOT) {
      await admin.setViewportSize({ width: 390, height: 700 });
      await admin.screenshot({ path: `${process.env.SHOT}/period.png` });
      await admin.setViewportSize({ width: 1280, height: 720 });
    }
    await admin.getByTestId("slip-period-save").click();
    await admin.getByTestId("slip-period-dialog").waitFor({ state: "detached" });
  };
  const d03 = addShift("03", 60);
  const d10 = addShift("10", 120);
  const d20 = addShift("20", 180);
  const slipOf = (seq) => psql(`select id from "SalarySlip" where "staffUserId"='${staffId}' and "targetMonth"='${m}' and sequence=${seq};`);
  const shiftLines = (slipId) => psql(`select coalesce(string_agg("shiftId", ',' order by description), '') from "SalarySlipLine" where "salarySlipId"='${slipId}' and kind='SHIFT';`);

  // 1枚目：7日までにする
  await admin.goto(`http://localhost:3000/company/payroll?month=${m}&staff=${staffId}`);
  await admin.getByRole("heading", { name: "勤務内訳" }).waitFor();
  const bar = admin.getByTestId("slip-period");
  log(
    "1か月分のままの時は勤務内訳の下に「〜月末までの勤務 ▾」だけ出て、日付の欄は出ない",
    (await admin.getByTestId("slip-period-open").innerText()) === `〜${mm}/${new Date(Date.UTC(Number(m.slice(0, 4)), mm, 0)).getUTCDate()}までの勤務 ▾` &&
      (await admin.getByTestId("slip-period-end").count()) === 0,
  );
  const slip1 = slipOf(1);
  log("最初は月の全部の勤務が入る", shiftLines(slip1).split(",").length === 3);
  await setEnd(`${m}-07`);
  await waitDb(`select "periodEnd" from "SalarySlip" where id='${slip1}';`, `${m}-07`);
  await admin.reload();
  await admin.getByRole("heading", { name: "勤務内訳" }).waitFor();
  log("7日までにすると、8日以降の勤務は入らない", shiftLines(slip1) === d03);
  log("途中までにすると「〜◯/7までの勤務」と出る（始まりの日は書かない）", (await bar.innerText()).includes(`〜${mm}/7までの勤務`) && !(await bar.innerText()).includes(`${mm}/1〜`));

  // 確認を依頼（1Tee）
  await requestSlipToStaff(admin);
  log("依頼で1Tee減る", psql(`select "teeBalance" from "Company" where id='${companyId}';`) === "4");
  log("請求書の対象期間が「◯/1〜◯/7」", psql(`select "periodRangeLabel" from "StaffInvoice" where "sourceSalarySlipId"='${slip1}';`) === `${mm}/1〜${mm}/7`);
  log("依頼した後は「＋次の分を作る」が明細にも出る", (await admin.getByTestId("slip-create-next").innerText()).includes(`${mm}/8〜`));

  // 一覧から「＋次の分を作る」
  await admin.goto(`http://localhost:3000/company/payroll?month=${m}`);
  const nextBtn = admin.getByTestId("list-create-next");
  log("一覧の行に「＋次の分を作る（◯/8〜）」が出る", (await nextBtn.innerText()).includes(`${mm}/8〜`));
  // 後から前の週の勤務を承認した（1枚目は依頼済み）→ 2枚目に入る
  const d05 = addShift("05", 240);
  await nextBtn.click();
  await admin.waitForURL(/seq=2/);
  await admin.getByRole("heading", { name: "勤務内訳" }).waitFor();
  const slip2 = slipOf(2);
  log("2枚目ができて、残りの勤務と後から承認した勤務が入る", shiftLines(slip2).split(",").sort().join(",") === [d05, d10, d20].sort().join(","));
  const lastDayM = new Date(Date.UTC(Number(m.slice(0, 4)), mm, 0)).getUTCDate();
  log("2枚目は「2枚目・〜月末までの勤務」", (await bar.innerText()).includes(`2枚目・〜${mm}/${lastDayM}までの勤務`));

  // 2枚目を15日まで → 依頼（Teeはかからない）
  await setEnd(`${m}-15`);
  await waitDb(`select "periodEnd" from "SalarySlip" where id='${slip2}';`, `${m}-15`);
  await admin.reload();
  await admin.getByRole("heading", { name: "勤務内訳" }).waitFor();
  log("2枚目を15日までにすると、20日の勤務は入らない", shiftLines(slip2).split(",").sort().join(",") === [d05, d10].sort().join(","));
  await admin.getByTestId("slip-request").click();
  const dialog = await admin.locator(".fixed").filter({ hasText: "確認を依頼しますか" }).first().innerText();
  log("2枚目の依頼はTeeを使うと出ない", !dialog.includes("Tee"));
  await admin.getByRole("button", { name: "確認を依頼する" }).click();
  await admin.getByTestId("slip-request-pending").waitFor();
  log("2枚目の依頼ではTeeは減らない", psql(`select "teeBalance" from "Company" where id='${companyId}';`) === "4");
  log(
    "2枚目の請求書は2番・対象期間は「◯/8〜◯/15」",
    psql(`select sequence || '|' || "periodRangeLabel" from "StaffInvoice" where "sourceSalarySlipId"='${slip2}';`) === `2|${mm}/8〜${mm}/15`,
  );

  // 共有の時に一緒に届く文字は「請求書 2026年11月 週払太郎 2枚目」（ファイル名は英語のまま。LINEで送れるように）
  const pdfHeaders = (await admin.request.get(`http://localhost:3000/api/salary-slips/${slip2}/pdf`)).headers();
  log("PDFの共有の文字に月・名前・何枚目かが入る", decodeURIComponent(pdfHeaders["x-pdf-title"] ?? "") === `請求書 ${m.slice(0, 4)}年${mm}月 週払太郎 2枚目`);
  log("PDFのファイル名は英語のまま", pdfHeaders["content-disposition"] === `inline; filename="invoice-${m}.pdf"`);
  // 「保存・共有」で、共有にこの文字とPDFが渡る
  await admin.addInitScript(() => {
    navigator.canShare = () => true;
    navigator.share = async (d) => {
      window.__shared = { title: d.title, names: (d.files ?? []).map((f) => f.name) };
    };
  });
  await admin.goto(`http://localhost:3000/pdf-view?src=${encodeURIComponent(`/api/salary-slips/${slip2}/pdf`)}`);
  await admin.getByRole("button", { name: "保存・共有" }).click();
  await admin.waitForFunction(() => window.__shared);
  const shared = await admin.evaluate(() => window.__shared);
  log("共有には「請求書 ◯年◯月 名前 2枚目」の文字と英語の名前のPDFが渡る", shared.title === `請求書 ${m.slice(0, 4)}年${mm}月 週払太郎 2枚目` && shared.names[0] === `invoice-${m}.pdf`);

  // 一覧の表示
  await admin.goto(`http://localhost:3000/company/payroll?month=${m}`);
  const labels = await admin.getByTestId("slip-part-label").allInnerTexts();
  log("一覧に「（2枚目）〜◯/15」と出る", labels.includes(`（2枚目）〜${mm}/15`) && labels.includes(`〜${mm}/7`));
  log("「＋次の分を作る」はいちばん後の明細にだけ出る", (await admin.getByTestId("list-create-next").count()) === 1 && (await admin.getByTestId("list-create-next").innerText()).includes(`${mm}/16〜`));
  await admin.waitForTimeout(1500);
  await admin.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/weekly-list.png", fullPage: true });

  // 3枚目：月の終わりまで。「＋新しく作成」で名前を選んでも、次の分を作れる
  await admin.getByRole("button", { name: "＋新しく作成" }).click();
  const option = admin.getByRole("button", { name: /週払太郎.*次の分/ });
  log("「＋新しく作成」に、明細がある人も「次の分 ◯/16〜」と出る", (await option.innerText()).includes(`次の分 ${mm}/16〜`));
  await option.click();
  if (process.env.SHOT) {
    await admin.setViewportSize({ width: 390, height: 700 });
    await admin.screenshot({ path: `${process.env.SHOT}/create-next.png` });
    await admin.setViewportSize({ width: 1280, height: 720 });
  }
  await admin.getByRole("button", { name: "次の分を作る", exact: true }).click();
  await admin.waitForURL(/seq=3/);
  await admin.getByRole("heading", { name: "勤務内訳" }).waitFor();
  log("3枚目には20日の勤務だけ", shiftLines(slipOf(3)) === d20);
  await admin.waitForTimeout(1500);
  await admin.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/weekly-slip3.png" });
  await requestSlipToStaff(admin);
  log("月の終わりまでの明細は依頼しても「＋次の分を作る」が出ない", (await admin.getByTestId("slip-create-next").count()) === 0);
  log("Teeは月に1回分だけ", psql(`select "teeBalance" from "Company" where id='${companyId}';`) === "4");

  // 日付を選び間違えて月末までにしたまま発行した後に、その後の勤務が入った → 「＋次の分を作る（◯/21〜）」で4枚目を作れる
  const d25 = addShift("25", 60);
  await admin.reload();
  await admin.getByRole("heading", { name: "勤務内訳" }).waitFor();
  log("月末までの明細でも、後に勤務があれば「＋次の分を作る（最後の勤務日の次の日〜）」が出る", (await admin.getByTestId("slip-create-next").innerText()).includes(`${mm}/21〜`));
  await admin.waitForTimeout(1500);
  await admin.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/weekly-slip3-next.png` : "/tmp/weekly-slip3-next.png" });
  await admin.getByTestId("slip-create-next").click();
  await admin.waitForURL(/seq=4/);
  await admin.getByRole("heading", { name: "勤務内訳" }).waitFor();
  log("4枚目には25日の勤務だけ入る", shiftLines(slipOf(4)) === d25);
  log("3枚目は入っている最後の勤務日（20日）までに直る", psql(`select "periodEnd" from "SalarySlip" where id='${slipOf(3)}';`) === `${m}-20`);
  log("3枚目には20日の勤務が残る", shiftLines(slipOf(3)) === d20);
  log("4枚目は「4枚目・〜月末までの勤務」", (await bar.innerText()).includes(`4枚目・〜${mm}/${lastDayM}までの勤務`));
  await admin.waitForTimeout(1500);
  await admin.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/weekly-slip4.png` : "/tmp/weekly-slip4.png" });

  // 月をまたぐ週：先月を25日までにして依頼 → 今月の1枚目に「前の月の残り」として出る
  const crossId = addStaff("cross", "月跨花子");
  addShiftFor(crossId, `${m}-20`, 60);
  const late = addShiftFor(crossId, `${m}-28`, 120);
  addShiftFor(crossId, `${m0}-02`, 180);
  await admin.goto(`http://localhost:3000/company/payroll?month=${m}&staff=${crossId}`);
  await admin.getByRole("heading", { name: "勤務内訳" }).waitFor();
  await setEnd(`${m}-25`);
  await admin.reload();
  await admin.getByRole("heading", { name: "勤務内訳" }).waitFor();
  await requestSlipToStaff(admin);
  await admin.goto(`http://localhost:3000/company/payroll?month=${m0}&staff=${crossId}`);
  await admin.getByRole("heading", { name: "勤務内訳" }).waitFor();
  const leftover = admin.getByTestId("leftover-shifts");
  log("今月の1枚目に「前の月の残り」として28日の勤務が出る（入れ忘れには出ない）", (await leftover.innerText()).includes(`前の月の残り（1件）`) && (await admin.getByTestId("missed-shifts").count()) === 0);
  await admin.goto(`http://localhost:3000/company/payroll?month=${m0}`);
  log("一覧には「前の月の残りあり」と出る", (await admin.locator("[data-testid=missed-shifts-chip]").allInnerTexts()).includes("前の月の残りあり"));
  await admin.goto(`http://localhost:3000/company/payroll?month=${m0}&staff=${crossId}`);
  await leftover.getByRole("button", { name: "入れる" }).click();
  const crossSlip = psql(`select id from "SalarySlip" where "staffUserId"='${crossId}' and "targetMonth"='${m0}';`);
  await waitDb(`select count(*) from "SalarySlipLine" where "salarySlipId"='${crossSlip}' and "shiftId"='${late}';`, "1");
  await admin.reload();
  await admin.getByRole("heading", { name: "勤務内訳" }).waitFor();
  const lastDay0 = new Date(Date.UTC(Number(m0.slice(0, 4)), mm0, 0)).getUTCDate();
  log("入れると画面には「〜月末までの勤務」と出る", (await admin.getByTestId("slip-period").innerText()).includes(`〜${mm0}/${lastDay0}までの勤務`));
  await requestSlipToStaff(admin);
  log(
    "請求書の対象期間は「前の月の28日〜」になる",
    psql(`select "periodRangeLabel" from "StaffInvoice" where "sourceSalarySlipId"='${crossSlip}';`) === `${mm}/28〜${mm0}/${lastDay0}`,
  );
  await admin.waitForTimeout(1000);
  await admin.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/weekly-cross.png" });
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
