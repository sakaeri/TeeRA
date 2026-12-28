import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 発行履歴の記録（給料明細＝振込済み、依頼主への請求書＝入金済み）：
// ・使っていない間は、見出しの下の「振込済みを記録する」だけで、行には何も出ない。押すと「未振込」のボタンと残りが出る
// ・使った会社は、その月から先は最初からボタンが出る（前の月には出ない）
// ・「未振込」を押すと「済 ◯/◯」。もう一度押すと取り消せる
// ・付けた後に金額が変わったら差額を出し、押すと今の金額で済みにできる
// ・並び順は画面を開いた時だけ変わる（差額・期限切れ → 残り → 済み）。押した時は動かない
// ・期限切れの請求書は、使い始めた月からの分だけ赤く出て、ほかの月の分も案内する

function log(label, ok, detail) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${!ok && detail !== undefined ? ` — ${detail}` : ""}`);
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
const jst = new Date(Date.now() + 9 * 3600e3);
const monthAgo = (n) => new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth() - n, 1)).toISOString().slice(0, 7);
const dayFrom = (n) => new Date(jst.getTime() + n * 86400e3).toISOString().slice(0, 10);
const today = `${jst.getUTCMonth() + 1}/${jst.getUTCDate()}`;
const [m0, m1, m2] = [monthAgo(0), monthAgo(1), monthAgo(2)];
const suffix = Date.now();

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const admin = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
admin.setDefaultTimeout(15000);
const dialogs = [];
admin.on("dialog", (d) => {
  dialogs.push(d.message());
  d.accept();
});
const shot = async (name) => {
  if (!process.env.SHOT) return;
  await admin.waitForTimeout(500);
  await admin.screenshot({ path: `${process.env.SHOT}/${name}.png` });
};
try {
  const companyName = `入金確認株式会社${suffix}`;
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "経理担当");
  await admin.fill("#email", `paid-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.getByText("確認メールを送信しました").waitFor({ timeout: 30000 });
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", companyName);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='${companyName}';`);
  psql(`update "Company" set "agencyEnabled"=true where id='${companyId}';`);

  const addStaff = (name) => {
    const id = psql(`insert into "User" (id, email, name, "updatedAt") values (gen_random_uuid()::text, '${name}-${suffix}@example.com', '${name}', now()) returning id;`);
    psql(`insert into "CompanyMembership" (id, "userId", "companyId", role) values (gen_random_uuid()::text, '${id}', '${companyId}', 'STAFF');`);
    return id;
  };
  const addSlip = (name, amount) => {
    const slip = psql(`insert into "SalarySlip" (id, "companyId", "staffUserId", "targetMonth", status, "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${addStaff(name)}', '${m1}', 'ISSUED', now()) returning id;`);
    psql(`insert into "SalarySlipLine" (id, "salarySlipId", kind, description, hours, rate, amount) values (gen_random_uuid()::text, '${slip}', 'CUSTOM', '確認', 1, ${amount}, ${amount});`);
    psql(`insert into "SalarySlipIssue" (id, "salarySlipId", "companyId", "targetMonth", snapshot, "chargedTee", "issuedAt") values (gen_random_uuid()::text, '${slip}', '${companyId}', '${m1}', '{}'::jsonb, false, now());`);
    return slip;
  };
  const slipA = addSlip("山田花子", 100000);
  const slipB = addSlip("佐藤太郎", 80000);
  const sinv = psql(
    `insert into "StaffInvoice" (id, "companyId", "staffUserId", "targetMonth", status, total, "submittedAt", "chargeSettledAt", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${addStaff("鈴木一郎")}', '${m1}', 'APPROVED', 50000, now(), now(), now()) returning id;`,
  );
  const row = (name) => admin.getByTestId("issued-row").filter({ hasText: name });
  const names = async () => (await admin.getByTestId("issued-row").getByRole("link").allInnerTexts()).map((t) => t.split("\n")[0]).filter((t) => t !== "PDF").join("・");
  const summary = admin.getByTestId("paid-summary");

  // --- 給料：振込済み ---
  await admin.goto(`http://localhost:3000/company/payroll?month=${m1}`);
  await row("山田花子").waitFor();
  log("使っていない間は、行のボタンも残りの金額も出ない", (await summary.count()) === 0 && (await admin.getByTestId("paid-check").count()) === 0);
  await shot("paid-off");
  await admin.getByRole("button", { name: "振込済みを記録する" }).click();
  await summary.waitFor();
  log("押すと「未振込」のボタンと、全員の残りが出る", (await admin.getByTestId("paid-check").allInnerTexts()).join() === "未振込,未振込,未振込" && (await summary.innerText()).includes("未振込 3人・230,000円") && (await summary.innerText()).includes("全員を振込済みにする"), await summary.innerText());
  log("使っていない間は今まで通りの順", (await names()) === "鈴木一郎・山田花子・佐藤太郎", await names());
  await row("山田花子").getByTestId("paid-check").click();
  await summary.getByText("残りも振込済みにする").waitFor();
  log("押した時は行が動かない", (await names()) === "鈴木一郎・山田花子・佐藤太郎", await names());
  log("押すと「済 ◯/◯」になる", (await row("山田花子").innerText()).includes(`済 ${today}`));
  log("残りは2人・130,000円", (await summary.innerText()).includes("未振込 2人・130,000円"), await summary.innerText());
  log("付けた時の金額と人が残る", psql(`select "paidAmount" || '|' || ("paidByUserId" is not null)::text from "SalarySlip" where id='${slipA}';`) === "100000|true");
  await admin.reload();
  await summary.waitFor();
  log("開き直すと、残りが上・振込済みが下になる", (await names()) === "鈴木一郎・佐藤太郎・山田花子", await names());
  await shot("paid-payroll");

  await row("山田花子").getByTestId("paid-check").click();
  await summary.getByText("全員を振込済みにする").waitFor();
  log("もう一度押すと取り消せて、画面を開いている間はボタンが残る", psql(`select count(*) from "SalarySlip" where id='${slipA}' and "paidAt" is null and "paidAmount" is null;`) === "1");

  await admin.reload();
  await row("山田花子").waitFor();
  log("全部取り消して開き直すと、何も出ない見た目に戻る", (await admin.getByTestId("paid-check").count()) === 0 && (await admin.getByTestId("paid-start").count()) === 1);
  await admin.getByTestId("paid-start").click();
  await row("鈴木一郎").getByTestId("paid-check").click();
  await summary.getByText("残りも振込済みにする").waitFor();
  log("業務委託の請求書にも付けられる", psql(`select "paidAmount" from "StaffInvoice" where id='${sinv}';`) === "50000");
  const before = psql(`select "paidAt" from "StaffInvoice" where id='${sinv}';`);
  await admin.getByTestId("mark-all-paid").click();
  await summary.getByText("すべて振込済み").waitFor();
  log("確認の文に残りの人数と金額が出る", dialogs.at(-1) === "未振込の2人・180,000円を、振込済みにしますか？", dialogs.at(-1));
  log("残りをまとめて振込済みにできる", psql(`select string_agg("paidAmount"::text, ',' order by "paidAmount") from "SalarySlip" where id in ('${slipA}','${slipB}');`) === "80000,100000");
  log("先に付けた✓の日時は変わらない", psql(`select "paidAt" from "StaffInvoice" where id='${sinv}';`) === before);

  psql(`update "SalarySlipLine" set amount=103000, rate=103000 where "salarySlipId"='${slipA}';`);
  await admin.reload();
  await admin.getByTestId("paid-diff").waitFor();
  log("振込の後に金額が増えたら差額が出て、「すべて振込済み」にはしない", (await row("山田花子").innerText()).includes("差額 +3,000円") && !(await summary.innerText()).includes("すべて振込済み"));
  log("差額がある人は一番上に出る", (await names()).startsWith("山田花子"), await names());
  await shot("paid-diff");
  await admin.getByTestId("paid-diff").click();
  await summary.getByText("すべて振込済み").waitFor();
  log("差額を押すと今の金額で振込済みになる", psql(`select "paidAmount" from "SalarySlip" where id='${slipA}';`) === "103000");

  // --- 週払いで何枚もある人：スマホでも名前・期間・金額が重ならずに見える ---
  const weekly = addStaff("アレクサン　マリア");
  for (const [seq, d1, d2, total] of [[1, "10", "13", 1170000], [2, "16", "19", 70000]]) {
    const work = JSON.stringify([d1, d2].map((d) => ({ shiftId: `x${d}`, description: `${m1}-${d} 確認`, hours: 1, rate: 1, amount: 1 })));
    psql(
      `insert into "StaffInvoice" (id, "companyId", "staffUserId", "targetMonth", sequence, status, total, "workLines", "submittedAt", "chargeSettledAt", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${weekly}', '${m1}', ${seq}, 'APPROVED', ${total}, '${work}'::jsonb, now(), now(), now());`,
    );
  }
  await admin.reload();
  await row("アレクサン").first().waitFor();
  const boxes = await row("アレクサン").evaluateAll((els) =>
    els.map((el) => {
      const name = el.querySelector("a span").getBoundingClientRect();
      const link = el.querySelector("a");
      const amount = [...el.children].find((c) => /円(請求書)?$/.test(c.textContent) && c.tagName === "SPAN").getBoundingClientRect();
      const right = Math.max(...[...link.querySelectorAll("span")].map((x) => x.getBoundingClientRect().right));
      return { name: name.width, gap: amount.left - right, range: link.textContent, height: el.getBoundingClientRect().height };
    }),
  );
  log("何枚もある人の名前と期間が見えて、金額と重ならない", boxes.length === 2 && boxes.every((b) => b.name >= 70 && b.gap >= 0 && b.range.includes("〜")), JSON.stringify(boxes));
  log("何枚もある人の行は2段に収まる", boxes.every((b) => b.height <= 66), JSON.stringify(boxes.map((b) => b.height)));
  await shot("paid-weekly");

  // --- 請求書：入金済み ---
  const addInvoice = (name, month, amount, due) => {
    const rel =
      psql(`select id from "CompanyRelationship" where "ownerCompanyId"='${companyId}' and "proxyName"='${name}';`) ||
      psql(`insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "proxyName", "createdAt") values (gen_random_uuid()::text, '${companyId}', '${companyId}', '${name}', now()) returning id;`);
    const inv = psql(`insert into "Invoice" (id, "issuingCompanyId", "companyRelationshipId", "periodLabel", status, "dueDate", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${rel}', '${month}', 'ISSUED', '${due}', now()) returning id;`);
    psql(`insert into "InvoiceLine" (id, "invoiceId", "staffName", description, hours, rate, amount, "taxRatePercent") values (gen_random_uuid()::text, '${inv}', '', '確認', 1, ${amount}, ${amount}, 0);`);
    psql(`insert into "InvoiceIssue" (id, "invoiceId", "issuingCompanyId", "periodLabel", snapshot, "issuedAt") values (gen_random_uuid()::text, '${inv}', '${companyId}', '${month}', '{}'::jsonb, now());`);
    return inv;
  };
  const paidInv = addInvoice("みどりゴルフ場", m1, 300000, dayFrom(-1));
  addInvoice("あおぞら商事", m1, 200000, dayFrom(-1));
  addInvoice("さくら物流", m1, 100000, dayFrom(0));
  addInvoice("みどりゴルフ場", m2, 90000, dayFrom(-30));
  await admin.goto(`http://localhost:3000/company/invoices?month=${m1}`);
  await row("みどりゴルフ場").waitFor();
  log("入金の✓を使っていない間は、期限を過ぎていても赤い表示は出ない", (await admin.getByTestId("invoice-overdue").count()) === 0 && (await admin.getByTestId("paid-check").count()) === 0 && (await admin.getByTestId("overdue-months").count()) === 0);
  await admin.getByRole("button", { name: "入金済みを記録する" }).click();
  await row("みどりゴルフ場").getByTestId("paid-check").click();
  await summary.getByText("未入金 2件").waitFor();
  log("入金済みと残りが出る", (await row("みどりゴルフ場").innerText()).includes(`済 ${today}`) && (await summary.innerText()) === "未入金 2件・300,000円", await summary.innerText());
  log("期限を過ぎた分だけ赤く出る（今日が期限の分は出ない）", (await admin.getByTestId("invoice-overdue").count()) === 1 && (await row("あおぞら商事").getByTestId("invoice-overdue").count()) === 1);
  await admin.goto(`http://localhost:3000/company/invoices?month=${m2}`);
  await row("みどりゴルフ場").waitFor();
  log("使い始める前の月には、ボタンを出さない", (await admin.getByTestId("paid-check").count()) === 0);
  await admin.goto(`http://localhost:3000/company/invoices?month=${m1}`);
  await summary.waitFor();
  log("使い始める前の月の分は、期限切れとして案内しない", (await admin.getByTestId("overdue-months").count()) === 0);
  await admin.reload();
  await summary.waitFor();
  log("開き直すと、期限切れ → 残り → 入金済みの順", (await names()) === "あおぞら商事・さくら物流・みどりゴルフ場", await names());
  await shot("paid-invoices");
  await admin.goto(`http://localhost:3000/company/invoices?month=${m0}`);
  const other = admin.getByTestId("overdue-months");
  log("ほかの月を見ていても、期限切れの未入金が分かる", (await other.innerText()).includes(`期限切れの未入金 ${Number(m1.slice(5))}月分 1件`), await other.innerText());
  await other.getByRole("link").click();
  await row("あおぞら商事").getByTestId("paid-check").click();
  await summary.getByText("未入金 1件・100,000円").waitFor();
  log("押すとその月が開き、入金済みにすると赤い表示が消える", (await admin.getByTestId("invoice-overdue").count()) === 0);
  log("入金の金額が残る", psql(`select "paidAmount" from "Invoice" where id='${paidInv}';`) === "300000");
} catch (err) {
  console.error("PAID CHECK SMOKE TEST FAILED", err);
  process.exitCode = 1;
} finally {
  console.log(process.exitCode ? "PAID CHECK SMOKE TEST HAD FAILURES" : "PAID CHECK SMOKE TEST PASSED");
  await browser.close();
}
