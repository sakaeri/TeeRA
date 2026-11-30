import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";

// 請求書の明細の順番を手で変える：
// ・「見本のPDFを見る」で、PDFと同じ見た目の見本が画面に出る（明細・合計・振込先）
// ・下書きの間は▲▼で行を動かせ、押すたびに保存され、PDFもその順になる
// ・発行するとその順で固定される（発行済みのPDFも同じ順）
// ・翌月の請求書も同じ順を引き継ぎ、その月に新しく出てきた行は一番下に付く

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

const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
async function pdfFirstPage(page, url) {
  const res = await page.request.get(url);
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await res.body()) }).promise;
  const content = await (await doc.getPage(1)).getTextContent();
  return content.items.map((it) => it.str).join("");
}
// 文字列の中で、名前が出てくる順
function orderIn(text, names) {
  return [...names].filter((n) => text.includes(n)).sort((a, b) => text.indexOf(a) - text.indexOf(b));
}

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const page = await (await browser.newContext()).newPage();
const suffix = Date.now();
const companyName = `明細並び確認株式会社${suffix}`;

const now = new Date(Date.now() + 9 * 3600e3);
const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
const month = prev.toISOString().slice(0, 7);
const thisMonth = now.toISOString().slice(0, 7);
const day = (m, d) => `${m}-${String(d).padStart(2, "0")}`;

try {
  await page.goto("http://localhost:3000/register");
  await page.fill("#name", "並び替え管理者");
  await page.fill("#email", `order-admin-${suffix}@example.com`);
  await page.click("button[type=submit]");
  await page.waitForTimeout(400);
  await page.goto(extractMagicLinkFromLog());
  await page.waitForURL("http://localhost:3000/register/company");
  await page.fill("#name", companyName);
  await page.click("button[type=submit]");
  await page.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='${companyName}';`);
  psql(
    `update "Company" set "agencyEnabled" = true, "teeBalance" = 10 where id = '${companyId}';` +
      `insert into "TeeLedgerEntry" (id, "companyId", type, amount, "balanceAfter", "createdAt") values (gen_random_uuid()::text, '${companyId}', 'ADJUSTMENT', 10, 10, now());`,
  );
  const relId = psql(
    `with ins as (insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "proxyName", status, "createdAt") values (gen_random_uuid()::text, '${companyId}', '${companyId}', '並び替えゴルフ場', 'ACTIVE', now()) returning id) select id from ins;`,
  );
  for (const [task, wageType, amount] of [
    ["キャディ", "HOURLY", 1500],
    ["清掃", "DAILY", 8000],
    ["受付", "DAILY", 7000],
  ]) {
    const rateId = psql(
      `with ins as (insert into "CompanyPlacementRate" (id, "companyId", "companyRelationshipId", "taskName", "createdAt") values (gen_random_uuid()::text, '${companyId}', '${relId}', '${task}', now()) returning id) select id from ins;`,
    );
    psql(
      `insert into "CompanyPlacementRateVersion" (id, "placementRateId", "wageType", amount, "effectiveFrom", "createdAt") values (gen_random_uuid()::text, '${rateId}', '${wageType}', ${amount}, '2020-01-01', now());`,
    );
  }
  const staffId = psql(
    `with ins as (insert into "User" (id, email, name, "createdAt", "updatedAt") values (gen_random_uuid()::text, 'order-s-${suffix}@example.com', '並びスタッフ', now(), now()) returning id) select id from ins;`,
  );
  const addWork = (date, task) => {
    const id = psql(
      `with ins as (insert into "Shift" (id, "companyId", "staffUserId", "companyRelationshipId", source, date, "startTime", "endTime", "taskName", "createdVia", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', '${relId}', 'CLIENT', '${date}', '08:00', '17:00', '${task}', 'ASSIGN', now()) returning id) select id from ins;`,
    );
    psql(
      `insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "computedMinutes", "approvalStatus", "submittedAt", "clockIn", "clockOut", "updatedAt") values (gen_random_uuid()::text, '${id}', '${staffId}', 'WORKED', 300, 'APPROVED', now(), '${date} 00:00:00', '${date} 05:00:00', now());`,
    );
  };
  addWork(day(month, 5), "キャディ");
  addWork(day(month, 6), "清掃");

  const invoiceUrl = `http://localhost:3000/company/invoices?month=${month}&client=${relId}`;
  await page.goto(invoiceUrl);
  await page.waitForTimeout(1200);
  const invoiceId = psql(`select id from "Invoice" where "companyRelationshipId"='${relId}' and "periodLabel"='${month}';`);
  psql(
    `insert into "InvoiceLine" (id, "invoiceId", "staffName", description, hours, rate, amount, "taxRatePercent", "sortOrder") values (gen_random_uuid()::text, '${invoiceId}', '', '交通費', 2, 500, 1000, 10, 99);` +
      `update "Invoice" set "dueDate"='${day(month, 28)}', "bankName"='並び銀行', "accountNumber"='1234567', "accountHolderName"='ナラビ' where id='${invoiceId}';`,
  );
  await page.goto(invoiceUrl);

  // 見本を開く
  await page.getByRole("button", { name: "見本のPDFを見る" }).click();
  const preview = page.getByTestId("invoice-preview");
  await preview.waitFor({ timeout: 15000 });
  const text = await preview.innerText();
  log("見本にPDFと同じ内容（宛名・明細・合計・振込先・見本の透かし）が出る", text.includes("並び替えゴルフ場 御中") && text.includes("合計金額") && text.includes("並び銀行") && text.includes("TeeRA見本"));
  const names = ["キャディ", "清掃", "交通費"];
  const descs = () => preview.getByTestId("invoice-preview-description").allInnerTexts();
  log("最初は元の順（業務の行→手で足した行）", JSON.stringify(orderIn((await descs()).join("|"), names)) === JSON.stringify(["キャディ", "清掃", "交通費"]));
  const rows = preview.getByTestId("invoice-preview-row");
  log("一番上の▲と一番下の▼は押せない", (await rows.first().getByRole("button", { name: "上へ" }).isDisabled()) && (await rows.last().getByRole("button", { name: "下へ" }).isDisabled()));

  // 交通費を一番上へ、キャディを一番下へ → 交通費・清掃・キャディ
  await rows.nth(2).getByRole("button", { name: "上へ" }).click();
  await page.waitForTimeout(400);
  await rows.nth(1).getByRole("button", { name: "上へ" }).click();
  await page.waitForTimeout(400);
  await rows.nth(1).getByRole("button", { name: "下へ" }).click();
  await page.waitForTimeout(1200);
  const expected = ["交通費", "清掃", "キャディ"];
  log("▲▼で行が動く", JSON.stringify(orderIn((await descs()).join("|"), names)) === JSON.stringify(expected));
  log("並び順が保存される", psql(`select jsonb_array_length("lineOrder") from "Invoice" where id='${invoiceId}';`) === "3");
  const pdfUrl = `http://localhost:3000/api/invoices/${invoiceId}/pdf`;
  log("見本のPDFも同じ順になる", JSON.stringify(orderIn(await pdfFirstPage(page, pdfUrl), names)) === JSON.stringify(expected));
  log("見本の下に「PDFで見る（印刷用）」がある", (await page.getByRole("link", { name: "PDFで見る（印刷用）" }).count()) === 1);

  // 閉じて開き直しても同じ順
  await page.getByRole("button", { name: "閉じる" }).first().click();
  await page.getByRole("button", { name: "見本のPDFを見る" }).click();
  await preview.waitFor();
  await page.waitForTimeout(500);
  log("開き直しても保存した順", JSON.stringify(orderIn((await descs()).join("|"), names)) === JSON.stringify(expected));
  await page.getByRole("button", { name: "閉じる" }).first().click();

  // 発行
  await page.getByRole("button", { name: "PDFで請求書を発行する", exact: true }).click();
  const confirm = page.getByRole("button", { name: "発行する", exact: true });
  if (await confirm.isVisible({ timeout: 1500 }).catch(() => false)) await confirm.click();
  await page.waitForTimeout(1500);
  const issueId = psql(`select id from "InvoiceIssue" where "invoiceId"='${invoiceId}' order by "issuedAt" desc limit 1;`);
  log("発行時の並び順がスナップショットに入る", psql(`select jsonb_array_length(snapshot->'lineOrder') from "InvoiceIssue" where id='${issueId}';`) === "3");
  log("発行済みのPDFも同じ順", JSON.stringify(orderIn(await pdfFirstPage(page, `${pdfUrl}?issueId=${issueId}`), names)) === JSON.stringify(expected));
  log("発行済みは並び順を変えられない（見本のボタンが出ない）", (await page.getByRole("button", { name: "見本のPDFを見る" }).count()) === 0);

  // 翌月：同じ順を引き継ぎ、新しい「受付」は一番下
  addWork(day(thisMonth, 1), "キャディ");
  addWork(day(thisMonth, 1), "清掃");
  addWork(day(thisMonth, 1), "受付");
  await page.goto(`http://localhost:3000/company/invoices?month=${thisMonth}&client=${relId}`);
  await page.waitForTimeout(1200);
  const nextId = psql(`select id from "Invoice" where "companyRelationshipId"='${relId}' and "periodLabel"='${thisMonth}';`);
  log("翌月の請求書に並び順を引き継ぐ", psql(`select jsonb_array_length("lineOrder") from "Invoice" where id='${nextId}';`) === "3");
  await page.getByRole("button", { name: "見本のPDFを見る" }).click();
  await preview.waitFor({ timeout: 15000 });
  await page.waitForTimeout(500);
  const nextOrder = orderIn((await descs()).join("|"), [...names, "受付"]);
  log(`翌月も同じ順で、新しく出てきた行は一番下（${nextOrder.join("→")}）`, JSON.stringify(nextOrder) === JSON.stringify([...expected, "受付"]));

  console.log(process.exitCode ? "INVOICE LINE ORDER SMOKE TEST HAD FAILURES" : "INVOICE LINE ORDER SMOKE TEST PASSED");
} catch (err) {
  console.error("INVOICE LINE ORDER SMOKE TEST FAILED", err);
  await page.screenshot({ path: "/tmp/smoke-invoice-line-order-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
