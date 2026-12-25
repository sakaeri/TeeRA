import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

function log(label, ok, extra = "") {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok ? "" : ` ${extra}`}`);
  if (!ok) process.exitCode = 1;
}
function psql(sql) {
  return execSync(`PGPASSWORD=postgres psql -h localhost -U postgres -d teera -t -A -c "${sql.replace(/"/g, '\\"')}"`)
    .toString()
    .trim();
}
const insertId = (sql) => psql(`with ins as (${sql} returning id) select id from ins;`);

// 収支タブの検証:
// - 売上は依頼主の担当チームへ（担当なしは本部）。下書きの請求書は「未発行あり」
// - 人件費は勤務のチームへ。勤務に結びつかない行はその明細でいちばん多いチームへ
// - 同じ月にスタッフの請求書（提出済み）があるスタッフは給料明細を数えない
// - 経費を追加・直す・削除でき、一覧は「経費名・金額・✕」の1行、行を押すと詳細（写真）と「直す」
// - よく使う項目をチームごとに保存して、押すと名前と金額が入る・✕で外せる
// - 利益から◯％を引く項目（利益は引いた額だけを出す・詳細・赤字のチームからは引かない）・説明と設定は「その他の設定」
// - 会社負担の社会保険料を人件費に入れる（選べる）
// - 人件費は1行（名前・小さくチーム・金額）、押すと詳細でチームを変えられる
// - 年間表示に切り替えられる
// - 勤務の無い管理職の月給は本部に入り、横の詳細で「月給などのチーム」を選ぶとその月から（最初は過去にも）そのチームへ

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const today = new Date(Date.now() + JST_OFFSET_MS).toISOString().slice(0, 10);
const thisMonth = today.slice(0, 7);
const shiftMonth = (m, d) => {
  const [y, mo] = m.split("-").map(Number);
  const dt = new Date(Date.UTC(y, mo - 1 + d, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
};
const prevMonth = shiftMonth(thisMonth, -1);
const nextMonth = shiftMonth(thisMonth, 1);
const stamp = Date.now();

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const page = await (await browser.newContext()).newPage();
const companyName = `収支確認株式会社${stamp}`;

try {
  await page.goto("http://localhost:3000/register");
  await fillPersonName(page, "収支確認管理者");
  await page.fill("#email", `tf-admin-${stamp}@example.com`);
  await page.click("button[type=submit]");
  await page.waitForTimeout(400);
  await page.goto(extractMagicLinkFromLog());
  await page.waitForURL("http://localhost:3000/register/company");
  await page.fill("#name", companyName);
  await page.click("button[type=submit]");
  await page.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='${companyName}';`);
  psql(`update "Company" set "agencyEnabled" = true where id = '${companyId}';`);

  const teamA = insertId(`insert into "Team" (id, "companyId", name, "createdAt") values (gen_random_uuid()::text, '${companyId}', 'Aチーム', now() - interval '1 minute')`);
  const teamB = insertId(`insert into "Team" (id, "companyId", name, "createdAt") values (gen_random_uuid()::text, '${companyId}', 'Bチーム', now())`);

  // 売上：Aチーム担当の依頼主（下書き 100,000円）と、担当なしの依頼主（発行済み 20,000円 → 本部）
  const relA = insertId(
    `insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "proxyName", status, "createdAt") values (gen_random_uuid()::text, '${companyId}', '${companyId}', 'A担当の依頼主', 'ACTIVE', now())`,
  );
  psql(`insert into "TeamClientRelationship" (id, "teamId", "companyRelationshipId", "createdAt") values (gen_random_uuid()::text, '${teamA}', '${relA}', now());`);
  const relHq = insertId(
    `insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "proxyName", status, "createdAt") values (gen_random_uuid()::text, '${companyId}', '${companyId}', '担当なしの依頼主', 'ACTIVE', now())`,
  );
  const invA = insertId(
    `insert into "Invoice" (id, "issuingCompanyId", "companyRelationshipId", "periodLabel", status, "createdAt", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${relA}', '${thisMonth}', 'DRAFT', now(), now())`,
  );
  const invHq = insertId(
    `insert into "Invoice" (id, "issuingCompanyId", "companyRelationshipId", "periodLabel", status, "createdAt", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${relHq}', '${thisMonth}', 'ISSUED', now(), now())`,
  );
  for (const [inv, amount] of [[invA, 60000], [invA, 40000], [invHq, 20000]]) {
    psql(
      `insert into "InvoiceLine" (id, "invoiceId", "staffName", description, hours, rate, amount, "taxRatePercent") values (gen_random_uuid()::text, '${inv}', 'x', 'x', 1, ${amount}, ${amount}, 10);`,
    );
  }

  const newStaff = (name) => {
    const id = insertId(`insert into "User" (id, email, "passwordHash", name, "updatedAt") values (gen_random_uuid()::text, 'tf-${name}-${stamp}@example.com', 'x', '${name}', now())`);
    psql(`insert into "CompanyMembership" (id, "userId", "companyId", role, "createdAt") values (gen_random_uuid()::text, '${id}', '${companyId}', 'STAFF', now());`);
    return id;
  };
  const newShift = (staff, team, rel = null) =>
    insertId(
      `insert into "Shift" (id, "companyId", "teamId", "staffUserId", source, "companyRelationshipId", date, "startTime", "endTime", "createdVia", "updatedAt") values (gen_random_uuid()::text, '${companyId}', ${team ? `'${team}'` : "null"}, '${staff}', '${rel ? "CLIENT" : "INHOUSE"}', ${rel ? `'${rel}'` : "null"}, '${today}', '09:00', '18:00', 'ASSIGN', now())`,
    );

  // 人件費：給料スタッフ（Bチームの勤務 30,000円 ＋ 手で足した行 5,000円 → どちらもBチーム）
  const s1 = newStaff("収支給料スタッフ");
  const shift1 = newShift(s1, teamB);
  const slip1 = insertId(
    `insert into "SalarySlip" (id, "companyId", "staffUserId", "targetMonth", status, "createdAt", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${s1}', '${thisMonth}', 'ISSUED', now(), now())`,
  );
  psql(`insert into "SalarySlipLine" (id, "salarySlipId", "shiftId", kind, description, hours, rate, amount) values (gen_random_uuid()::text, '${slip1}', '${shift1}', 'SHIFT', 'x', 8, 30000, 30000);`);
  psql(`insert into "SalarySlipLine" (id, "salarySlipId", kind, description, hours, rate, amount) values (gen_random_uuid()::text, '${slip1}', 'CUSTOM', 'x', 1, 5000, 5000);`);
  psql(`insert into "SalarySlipIssue" (id, "salarySlipId", snapshot, "chargedTee", "issuedAt") values (gen_random_uuid()::text, '${slip1}', '{}'::jsonb, true, now());`);

  // 請求書スタッフ：同じ月の給料明細（9,999円）は数えず、提出済みの請求書（Aチームの勤務 12,000円）を数える
  const s2 = newStaff("収支請求書スタッフ");
  const shift2 = newShift(s2, teamA);
  const slip2 = insertId(
    `insert into "SalarySlip" (id, "companyId", "staffUserId", "targetMonth", status, "createdAt", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${s2}', '${thisMonth}', 'DRAFT', now(), now())`,
  );
  psql(`insert into "SalarySlipLine" (id, "salarySlipId", "shiftId", kind, description, hours, rate, amount) values (gen_random_uuid()::text, '${slip2}', '${shift2}', 'SHIFT', 'x', 1, 9999, 9999);`);
  psql(
    `insert into "StaffInvoice" (id, "companyId", "staffUserId", "targetMonth", status, "workLines", "workSubtotal", total, "createdAt", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${s2}', '${thisMonth}', 'SUBMITTED', jsonb_build_array(jsonb_build_object('shiftId', '${shift2}', 'amount', 12000)), 12000, 12000, now(), now());`,
  );

  // チームの無い依頼主の勤務：シフトにチームが無くても、依頼主の担当チーム（A）の人件費になる
  const s3 = newStaff("収支依頼主勤務スタッフ");
  const shift3 = newShift(s3, null, relA);
  const slip3 = insertId(
    `insert into "SalarySlip" (id, "companyId", "staffUserId", "targetMonth", status, "createdAt", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${s3}', '${thisMonth}', 'ISSUED', now(), now())`,
  );
  psql(`insert into "SalarySlipLine" (id, "salarySlipId", "shiftId", kind, description, hours, rate, amount) values (gen_random_uuid()::text, '${slip3}', '${shift3}', 'SHIFT', 'x', 8, 7000, 7000);`);
  psql(`insert into "SalarySlipIssue" (id, "salarySlipId", snapshot, "chargedTee", "issuedAt") values (gen_random_uuid()::text, '${slip3}', '{}'::jsonb, true, now());`);

  await page.goto(`http://localhost:3000/company/finance?month=${thisMonth}`);
  await page.waitForSelector("tbody >> text=Aチーム");
  const rowText = async (name) => (await page.locator("tbody tr", { hasText: name }).textContent()).replace(/\s+/g, "");
  log("収支タブが選ばれている", (await page.locator("a", { hasText: "収支" }).first().getAttribute("class")).includes("border-accent"));
  let a = await rowText("Aチーム");
  log("Aチーム：売上100,000・人件費19,000（請求書12,000＋依頼主の勤務7,000、給料明細9,999は数えない）", a.includes("¥100,000") && a.includes("¥19,000") && !a.includes("9,999"), a);
  log("Aチーム：下書きの請求書があるので「未発行あり」", a.includes("未発行あり"), a);
  const b = await rowText("Bチーム");
  log("Bチーム：人件費35,000で赤字", b.includes("¥35,000") && b.includes("−¥35,000"), b);
  const hq = await rowText("本部（チームなし）");
  log("担当なしの依頼主は本部（チームの無い依頼主の勤務は本部に入らない）", hq.includes("¥20,000") && !hq.includes("7,000"), hq);

  // 経費を追加（Aチームの横の詳細から）
  await page.locator("tbody tr", { hasText: "Aチーム" }).click();
  const panel = page.locator("aside");
  await panel.waitFor();
  const panelText = (await panel.textContent()).replace(/\s+/g, "");
  log("詳細：依頼主・スタッフの内訳", panelText.includes("A担当の依頼主") && panelText.includes("収支請求書スタッフ（請求書）"), panelText);
  await panel.locator("button", { hasText: "＋経費を追加" }).click();
  const form = page.locator("form[aria-label='経費を追加']");
  await form.locator("input[inputmode=numeric]").fill("3,000");
  await form.locator("input[placeholder='例：駐車場代']").fill("駐車場代");
  log(
    "入力した文字は濃い色（ラベルの薄い色を引き継がない）",
    (await form.locator("input[placeholder='例：駐車場代']").evaluate((el) => getComputedStyle(el).color)) !==
      (await form.locator("label", { hasText: "名前" }).evaluate((el) => getComputedStyle(el).color)),
  );
  // よく使う項目に保存
  await form.getByRole("button", { name: /よく使う項目」に保存/ }).click();
  await form.getByRole("button", { name: "よく使う項目から駐車場代を外す" }).waitFor();
  log("よく使う項目に保存できる", psql(`select name || '=' || amount || '=' || coalesce("teamId", 'hq') from "ExpensePreset" where "companyId"='${companyId}';`) === `駐車場代=3000=${teamA}`);
  log("チームは開いていたAチームが選ばれている", (await form.locator("select").inputValue()) === teamA);
  await form.locator("textarea").fill("現場の近くのコインパーキング");
  await form.locator("button[type=submit]").click();
  await form.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.querySelector("aside")?.textContent?.includes("駐車場代"));
  a = await rowText("Aチーム");
  log("経費を足すと利益が減る（100,000−19,000−3,000＝78,000）", a.includes("¥3,000") && a.includes("¥78,000"), a);

  // 写真（ローカルではBlobが使えないのでDBに入れる）が詳細に出る
  const expenseId = psql(`select id from "TeamExpense" where "companyId"='${companyId}' and name='駐車場代';`);
  psql(
    `insert into "NoteAttachment" (id, "teamExpenseId", url, "fileName", "contentType", size, "createdAt") values (gen_random_uuid()::text, '${expenseId}', 'https://example.invalid/x.png', 'レシート.png', 'image/png', 100, now());`,
  );
  await page.reload();
  await page.locator("tbody tr", { hasText: "Aチーム" }).click();
  const rowLi = page.locator("aside li", { has: page.getByRole("button", { name: "駐車場代の詳細" }) });
  log("経費は1行（直す・削除の段が無い）", !(await rowLi.textContent()).includes("直す") && (await rowLi.getByRole("button", { name: "駐車場代を削除" }).count()) === 1);
  await page.getByRole("button", { name: "駐車場代の詳細" }).click();
  const detailDialog = page.getByRole("dialog", { name: "経費の詳細" });
  await detailDialog.locator("img[alt='レシート.png']").waitFor();
  log("行を押すと詳細が開き、写真とメモが出る", (await detailDialog.textContent()).includes("現場の近くのコインパーキング"));

  // 直す（金額とチームを変える）→ Bチームへ移る
  await detailDialog.getByRole("button", { name: "直す" }).click();
  const edit = page.locator("form[aria-label='経費を直す']");
  log("写真は直す画面にも残っている", (await edit.textContent()).includes("レシート.png"));
  await edit.locator("input[inputmode=numeric]").fill("4000");
  await edit.locator("select").selectOption(teamB);
  await edit.locator("button[type=submit]").click();
  await edit.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.querySelector("tbody")?.textContent?.includes("−¥39,000"));
  const att = psql(`select count(*) from "NoteAttachment" where "teamExpenseId"='${expenseId}';`);
  log("直すとBチームの経費になり、写真も残る", att === "1");

  // 年間表示
  await page.locator("aside button[aria-label='閉じる']").click();
  await page.locator("a", { hasText: "年間" }).click();
  await page.waitForURL(/year=/);
  await page.waitForSelector(`text=${thisMonth.slice(0, 4)}年`);
  const yb = await rowText("Bチーム");
  log("年間表示でも同じ月の分が入る", yb.includes("¥4,000") && yb.includes("¥35,000"), yb);

  // 年度初めを変える（その他の設定）→ 年間は年度初めの月から12か月
  await page.getByRole("button", { name: "その他の設定" }).click();
  await page.getByTestId("fiscal-start-month").selectOption("4");
  await page.waitForTimeout(1000);
  log("年度初めを保存できる", psql(`select "financeFiscalStartMonth" from "Company" where id='${companyId}';`) === "4");
  await page.keyboard.press("Escape").catch(() => {});
  const fyStartYear = Number(thisMonth.slice(5, 7)) >= 4 ? Number(thisMonth.slice(0, 4)) : Number(thisMonth.slice(0, 4)) - 1;
  await page.goto(`http://localhost:3000/company/finance?month=${thisMonth}`);
  await page.locator("a", { hasText: "年間" }).click();
  await page.waitForURL(new RegExp(`year=${fyStartYear}`));
  const periodText = await page.getByTestId("finance-period").locator("..").innerText();
  log("年間は年度で出る（4月〜翌3月）", periodText.includes(`${fyStartYear}年度`) && periodText.includes(`${fyStartYear}年4月〜${fyStartYear + 1}年3月`), periodText);
  const yb2 = await rowText("Bチーム");
  log("年度の集計に今月の分が入る", yb2.includes("¥4,000") && yb2.includes("¥35,000"), yb2);
  psql(`update "Company" set "financeFiscalStartMonth"=1 where id='${companyId}';`);
  await page.goto(`http://localhost:3000/company/finance?year=${thisMonth.slice(0, 4)}`);
  await page.waitForSelector(`text=${thisMonth.slice(0, 4)}年`);

  // 削除
  await page.locator("tbody tr", { hasText: "Bチーム" }).click();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "駐車場代を削除" }).click();
  await page.waitForFunction(() => document.querySelector("aside")?.textContent?.includes("まだ経費はありません"));
  log(
    "削除すると経費も写真も消える",
    psql(`select count(*) from "TeamExpense" where id='${expenseId}';`) === "0" && psql(`select count(*) from "NoteAttachment" where "teamExpenseId"='${expenseId}';`) === "0",
  );

  // よく使う項目を押すと名前と金額が入る → ✕で外す
  await page.locator("aside button", { hasText: "＋経費を追加" }).click();
  const form2 = page.locator("form[aria-label='経費を追加']");
  log("よく使う項目はチームごと（BチームにはAチームの項目が出ない）", (await form2.getByRole("button", { name: /^駐車場代/ }).count()) === 0);
  await form2.locator("select").selectOption(teamA);
  await form2.getByRole("button", { name: /^駐車場代/ }).click();
  log(
    "よく使う項目を押すと名前と金額が入る",
    (await form2.locator("input[placeholder='例：駐車場代']").inputValue()) === "駐車場代" && (await form2.locator("input[inputmode=numeric]").inputValue()) === "3000",
  );
  await form2.getByRole("button", { name: "よく使う項目から駐車場代を外す" }).click();
  await form2.getByRole("button", { name: "よく使う項目から駐車場代を外す" }).waitFor({ state: "detached" });
  log("✕でよく使う項目から外せる", psql(`select count(*) from "ExpensePreset" where "companyId"='${companyId}';`) === "0");
  await form2.getByRole("button", { name: "やめる" }).click();

  // 管理職：勤務が無く月給だけ（先月・今月・来月）→ 最初は本部
  const boss = newStaff("収支管理職");
  for (const m of [prevMonth, thisMonth, nextMonth]) {
    const slip = insertId(
      `insert into "SalarySlip" (id, "companyId", "staffUserId", "targetMonth", status, "createdAt", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${boss}', '${m}', 'DRAFT', now(), now())`,
    );
    psql(`insert into "SalarySlipLine" (id, "salarySlipId", kind, description, hours, rate, amount) values (gen_random_uuid()::text, '${slip}', 'CUSTOM', '月給', 1, 300000, 300000);`);
  }
  const openMonth = async (m) => {
    await page.goto(`http://localhost:3000/company/finance?month=${m}`);
    await page.waitForSelector("tbody tr");
  };
  await openMonth(thisMonth);
  log("勤務の無い管理職の月給は本部", (await rowText("本部（チームなし）")).includes("¥20,000¥300,000"), await rowText("本部（チームなし）"));
  await page.locator("tbody tr", { hasText: "本部（チームなし）" }).click();
  const bossRow = page.getByRole("button", { name: "収支管理職の人件費の詳細" });
  const bossRowText = (await bossRow.textContent()).replace(/\s+/g, "");
  log("人件費は「名前・金額」の1行（チーム名は出さない）", !bossRowText.includes("月給など") && bossRowText.includes("¥300,000") && (await page.locator("aside select").count()) === 0, bossRowText);
  await bossRow.click();
  const staffDialog = page.getByRole("dialog", { name: "人件費の詳細" });
  log("行を押すと詳細が開き、チームごとの金額が出る", (await staffDialog.textContent()).includes("本部（チームなし）"), await staffDialog.textContent());
  await staffDialog.getByLabel("収支管理職の月給などのチーム").selectOption({ label: "Bチーム" });
  await page.waitForFunction(() => !document.querySelector("aside")?.textContent?.includes("収支管理職"));
  log("Bチームを選ぶと今月の月給はBチームへ", (await rowText("Bチーム")).includes("¥335,000"), await rowText("Bチーム"));
  await openMonth(prevMonth);
  log("最初に選んだチームは先月にもさかのぼる", (await rowText("Bチーム")).includes("¥300,000"), await rowText("Bチーム"));
  // 来月からAチームへ
  await openMonth(nextMonth);
  await page.locator("tbody tr", { hasText: "Bチーム" }).click();
  await page.getByRole("button", { name: "収支管理職の人件費の詳細" }).click();
  log("詳細に「Bチーム（◯月から）」が出る", (await page.getByRole("dialog", { name: "人件費の詳細" }).textContent()).includes("Bチーム（"));
  await page.getByRole("dialog", { name: "人件費の詳細" }).getByLabel("収支管理職の月給などのチーム").selectOption({ label: "Aチーム" });
  await page.waitForFunction(() => !document.querySelector("aside")?.textContent?.includes("収支管理職"));
  log("来月はAチームへ", (await rowText("Aチーム")).includes("¥300,000"), await rowText("Aチーム"));
  await openMonth(thisMonth);
  log("今月はBチームのまま（月が固定される）", (await rowText("Bチーム")).includes("¥335,000"), await rowText("Bチーム"));
  log(
    "記録は適用開始月ごとに1件",
    psql(`select string_agg("fromMonth" || '=' || (case when target='${teamA}' then 'A' when target='${teamB}' then 'B' else target end), ',' order by "fromMonth") from "StaffFinanceTeam" where "staffUserId"='${boss}';`) ===
      `${thisMonth}=B,${nextMonth}=A`,
  );

  // 利益から◯％を引く項目（会社ごとに名前と率）
  log("説明や設定は表の下に出さない", !(await page.locator("main").textContent()).includes("売上は依頼主への請求書"));
  await page.getByRole("button", { name: "その他の設定" }).click();
  const dd = page.getByRole("dialog", { name: "その他の設定" });
  log("その他の設定に説明が入っている", (await dd.textContent()).includes("売上は依頼主への請求書"));
  log("その他の設定は右上の✕で閉じる（下の「閉じる」ボタンはない）", (await dd.getByRole("button", { name: "閉じる" }).textContent()).trim() === "✕" && !(await dd.textContent()).includes("閉じる"));
  if (process.env.SHOT_PATH) await page.screenshot({ path: process.env.SHOT_PATH });
  await dd.getByPlaceholder("例：積立").fill("積立");
  await dd.getByPlaceholder("10").fill("10");
  await dd.getByRole("button", { name: "追加" }).click();
  await dd.getByRole("button", { name: "積立を外す" }).waitFor();
  log("利益から引く項目を保存できる（10%＝1000）", psql(`select name || '=' || "rateBp" from "ProfitDeduction" where "companyId"='${companyId}';`) === "積立=1000");
  await dd.getByRole("button", { name: "閉じる" }).click();
  const aRow = await rowText("Aチーム");
  log("利益は差し引いた額だけを出す：Aチーム81,000から10%を引いて72,900", !aRow.includes("¥81,000") && aRow.includes("¥72,900"), aRow);
  log("差し引き後の列・カードは別に出さない", !(await page.locator("main").textContent()).includes("差し引き後"));
  const bRow = await rowText("Bチーム");
  const bTds = await page.locator("tbody tr", { hasText: "Bチーム" }).locator("td").allTextContents();
  log("赤字のBチームからは引かない", bTds[4].startsWith("−¥335,000"), bRow);
  await page.locator("tbody tr", { hasText: "Aチーム" }).click();
  const dpanel = (await page.locator("aside").textContent()).replace(/\s+/g, "");
  log("詳細に引く前の利益と「積立（10%）−¥8,100」が出る", dpanel.includes("積立（10%）−¥8,100") && dpanel.includes("引く前の利益¥81,000") && dpanel.includes("¥72,900"), dpanel);
  await page.locator("aside button[aria-label='閉じる']").click();
  await page.getByRole("button", { name: "その他の設定" }).click();
  await dd.getByRole("button", { name: "積立を外す" }).click();
  await dd.getByRole("button", { name: "積立を外す" }).waitFor({ state: "detached" });
  log("✕で外せる", psql(`select count(*) from "ProfitDeduction" where "companyId"='${companyId}';`) === "0");
  await dd.getByRole("button", { name: "閉じる" }).click();

  // 会社負担の社会保険料（選んだときだけ、給料明細の社会保険料・厚生年金の控除と同額を人件費に足す）
  psql(
    `update "SalarySlip" set deductions = jsonb_build_array(jsonb_build_object('label','社会保険料','amount',15000), jsonb_build_object('label','厚生年金','amount',27000), jsonb_build_object('label','所得税','amount',5000)) where "staffUserId"='${boss}' and "targetMonth"='${thisMonth}';`,
  );
  await page.reload();
  log("最初は社会保険料を入れない", (await rowText("Bチーム")).includes("¥335,000"), await rowText("Bチーム"));
  await page.getByRole("button", { name: "その他の設定" }).click();
  await dd.getByLabel("会社負担の社会保険料を人件費に入れる").check();
  await page.waitForFunction(() => document.querySelector("tbody")?.textContent?.includes("¥377,000"));
  await dd.getByRole("button", { name: "閉じる" }).click();
  log("入れると社会保険料15,000＋厚生年金27,000を足す（所得税は足さない）", (await rowText("Bチーム")).includes("¥377,000"), await rowText("Bチーム"));
  await page.locator("tbody tr", { hasText: "Bチーム" }).click();
  log(
    "人件費の行に「うち会社負担の社会保険料」が出る",
    (await page.getByRole("button", { name: "収支管理職の人件費の詳細" }).textContent()).replace(/\s+/g, "").includes("うち会社負担の社会保険料¥42,000"),
  );
  await page.locator("aside button[aria-label='閉じる']").click();
  await page.getByRole("button", { name: "その他の設定" }).click();
  await dd.getByLabel("会社負担の社会保険料を人件費に入れる").uncheck();
  await page.waitForFunction(() => document.querySelector("tbody")?.textContent?.includes("¥335,000"));
  await dd.getByRole("button", { name: "閉じる" }).click();
  log("外すと元に戻る", psql(`select "financeEmployerSocialInsurance" from "Company" where id='${companyId}';`) === "f");

  // 給料明細タブからも収支タブに行ける
  await page.goto(`http://localhost:3000/company/payroll?month=${thisMonth}`);
  await page.locator("a[href='/company/finance']", { hasText: "収支" }).first().waitFor();
  log("給料明細ページにも収支タブがある", true);

  // スマホ：チームはカードで並び、横にはみ出さない。詳細の✕が押せる
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`http://localhost:3000/company/finance?month=${thisMonth}`);
  const cards = page.getByRole("list", { name: "チーム別の収支" });
  await cards.waitFor();
  log("スマホではチームがカードで並ぶ", (await cards.locator("li").count()) >= 2 && !(await page.locator("table").isVisible()));
  log(
    "スマホで横にはみ出さない",
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  );
  log("利益に「◯◯を引いた額」の説明を出さない", !(await page.locator("body").innerText()).includes("を引いた額）"));
  await cards.locator("li", { hasText: "Aチーム" }).getByRole("button").click();
  const close = page.locator("aside button[aria-label='閉じる']");
  const box = await close.boundingBox();
  log("詳細の✕が押せる大きさ", box && box.width >= 40 && box.height >= 40, JSON.stringify(box));
  await close.click();
  await page.locator("aside").waitFor({ state: "detached" });
  log("✕で詳細を閉じられる", true);
  await page.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/finance-mobile.png", fullPage: true });
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  await browser.close();
}
