import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 依頼主への請求書：手で足した「スタッフ名 / 同じ内容」の行が何行もある時、1行の数量を入れて保存しても
// ほかの人の数字と入れ替わって見えない（入れ替わったまま次を保存して、別の人の行を書き換えない）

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
const suffix = Date.now();

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "手入力担当");
  await admin.fill("#email", `icl-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", `手入力株式会社${suffix}`);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='手入力株式会社${suffix}';`);
  psql(`update "Company" set "agencyEnabled"=true where id='${companyId}';`);
  const relId = psql(
    `insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "proxyName", status, "createdAt") values (gen_random_uuid()::text, '${companyId}', '${companyId}', '手入力ゴルフ', 'ACTIVE', now()) returning id;`,
  );
  const month = psql(`select to_char(now() at time zone 'Asia/Tokyo', 'YYYY-MM');`);
  const url = `http://localhost:3000/company/invoices?month=${month}&client=${relId}`;
  await admin.goto(url);
  await admin.waitForTimeout(1200);
  const invoiceId = psql(`select id from "Invoice" where "companyRelationshipId"='${relId}';`);
  // 動画と同じ：同じ内容「キャディ業務」の行が4人分（1人は数量0のまま）
  for (const [name, hours] of [["星野", 7], ["松木", 0], ["藤原", 20], ["古屋", 7.5]]) {
    psql(
      `insert into "InvoiceLine" (id, "invoiceId", "staffName", description, hours, rate, amount, "taxRatePercent", "sortOrder") values (gen_random_uuid()::text, '${invoiceId}', '${name}', 'キャディ業務', ${hours}, 17000, ${Math.round(hours * 17000)}, 10, 0);`,
    );
  }
  await admin.goto(url);
  const groups = admin.getByTestId("invoice-line-group");
  await groups.first().waitFor({ timeout: 15000 });
  const shown = async () => {
    const out = {};
    for (const g of await groups.all()) {
      const text = await g.innerText();
      const name = ["星野", "松木", "藤原", "古屋"].find((n) => text.includes(`${n} / キャディ業務`));
      if (name) out[name] = await g.locator("input[type=number]").first().inputValue();
    }
    return out;
  };
  // 保存した時に行の並びが変わることがある（同じ並び順の行どうし）。並びが変わっても入れ替わらないかを見るため、先に並びを変えておく
  psql(`update "InvoiceLine" set "sortOrder" = case "staffName" when '星野' then 0 when '藤原' then 1 when '松木' then 2 else 3 end where "invoiceId"='${invoiceId}';`);
  // 松木さんの数量に9を入れて、欄から外れる（保存）
  const matsuki = groups.filter({ hasText: "松木 / キャディ業務" }).first();
  await matsuki.locator("input[type=number]").first().fill("9");
  await admin.getByRole("button", { name: "＋追加" }).hover();
  await matsuki.locator("input[type=number]").first().blur();
  await admin.waitForTimeout(2000);
  const after = await shown();
  log(`保存した後も、名前と数字が入れ替わらない（${JSON.stringify(after)}）`, after["星野"] === "7" && after["松木"] === "9" && after["藤原"] === "20" && after["古屋"] === "7.5");
  const db = psql(`select string_agg("staffName"||':'||hours, ',' order by "staffName") from "InvoiceLine" where "invoiceId"='${invoiceId}';`);
  log(`保存されたのは松木さんの行だけ（${db}）`, db === "古屋:7.5,星野:7,松木:9,藤原:20");
  // もう一度ほかの人を直しても、その人の行だけが変わる
  const fujiwara = groups.filter({ hasText: "藤原 / キャディ業務" }).first();
  await fujiwara.locator("input[type=number]").first().fill("21");
  await fujiwara.locator("input[type=number]").first().blur();
  await admin.waitForTimeout(2000);
  const db2 = psql(`select string_agg("staffName"||':'||hours, ',' order by "staffName") from "InvoiceLine" where "invoiceId"='${invoiceId}';`);
  log(`続けて藤原さんを直しても、藤原さんの行だけが変わる（${db2}）`, db2 === "古屋:7.5,星野:7,松木:9,藤原:21");
  await admin.reload();
  await groups.first().waitFor();
  const reloaded = await shown();
  log("開き直しても同じ", reloaded["松木"] === "9" && reloaded["藤原"] === "21" && reloaded["星野"] === "7");

  console.log(process.exitCode ? "INVOICE CUSTOM LINES EDIT SMOKE TEST HAD FAILURES" : "INVOICE CUSTOM LINES EDIT SMOKE TEST PASSED");
} catch (err) {
  console.error("INVOICE CUSTOM LINES EDIT SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-invoice-custom-lines-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
