import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 依頼主への請求書の「作成中」の行の右端（給料明細と同じ）：
// ・下書きは✕で削除できる（依頼主はまた「新しく作成」に出る）
// ・発行後に「内容を修正する」で下書きに戻したものは「修正をやめる」で前に発行した内容に戻せる
// ・発行日を手で決められる（空なら発行した日）。PDF・発行履歴に出て、修正をやめると前の発行日に戻る
// ・修正中のものも✕で請求書ごと削除でき、発行の記録は無料枠の数え方のために残る

function log(label, ok, detail) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${!ok && detail !== undefined ? ` — ${detail}` : ""}`);
  if (!ok) process.exitCode = 1;
}
function psql(sql) {
  return execSync(`PGPASSWORD=postgres psql -h localhost -U postgres -d teera -t -A -c "${sql.replace(/"/g, '\\"')}"`)
    .toString()
    .trim();
}

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const admin = await (await browser.newContext()).newPage();
admin.on("dialog", (d) => d.accept());
const suffix = Date.now();
const thisMonth = new Date().toISOString().slice(0, 7);

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "請求書削除管理者");
  await admin.fill("#email", `draftinv-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.getByText("確認メールを送信しました").waitFor({ timeout: 30000 });
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", `請求書削除株式会社${suffix}`);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='請求書削除株式会社${suffix}';`);
  psql(
    `update "Company" set "teeBalance" = 10 where id = '${companyId}';` +
      `insert into "TeeLedgerEntry" (id, "companyId", type, amount, "balanceAfter", "createdAt") values (gen_random_uuid()::text, '${companyId}', 'ADJUSTMENT', 10, 10, now());`,
  );

  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=依頼主一覧");
  await admin.click("text=＋依頼主を追加");
  await admin.click("text=仮アカウントを作成");
  await admin.fill('input[placeholder="名称を入力"]', "削除確認取引先");
  await admin.getByRole("button", { name: "作成", exact: true }).click();
  await admin.waitForTimeout(600);
  const relId = psql(`select id from "CompanyRelationship" where "ownerCompanyId"='${companyId}' order by "createdAt" desc limit 1;`);
  const editorUrl = `http://localhost:3000/company/invoices?month=${thisMonth}&client=${relId}`;
  const listUrl = `http://localhost:3000/company/invoices?month=${thisMonth}`;
  const invoiceCount = () => psql(`select count(*) from "Invoice" where "companyRelationshipId"='${relId}';`);

  async function addLine(text, price) {
    await admin.getByRole("button", { name: "＋追加" }).click();
    const modal = admin.locator("div.fixed.inset-0.z-40").last();
    await modal.getByLabel("内容").fill(text);
    await modal.getByLabel("数量").fill("1");
    await modal.getByLabel("単価").fill(String(price));
    await modal.getByRole("button", { name: "追加する" }).click();
    await admin.waitForTimeout(600);
  }

  // --- 下書きを✕で削除 ---
  await admin.goto(editorUrl);
  await addLine("下書きの行", 1000);
  log("請求書の下書きができる", invoiceCount() === "1");
  await admin.goto(listUrl);
  const row = admin.getByTestId("draft-invoice-row").filter({ hasText: "削除確認取引先" });
  log("下書きの行に「修正をやめる」は出ない", (await row.getByTestId("cancel-invoice-revision").count()) === 0);
  await row.getByRole("button", { name: "削除確認取引先の請求書の下書きを削除" }).click();
  await row.waitFor({ state: "detached" });
  log("下書きを✕で削除できる", invoiceCount() === "0");

  // --- 発行 → 内容を修正する → 修正をやめる ---
  await admin.goto(editorUrl);
  await addLine("発行した行", 5000);
  await admin.fill('[data-testid="invoice-due-date"]', `${thisMonth}-28`);
  await admin.locator('[data-testid="invoice-due-date"]').blur();
  await admin.waitForTimeout(400);
  // 発行日を手で決める
  await admin.getByTestId("invoice-issue-date").fill(`${thisMonth}-05`);
  await admin.waitForTimeout(600);
  log("発行日を手で入れられる", psql(`select "issueDate" from "Invoice" where "companyRelationshipId"='${relId}';`) === `${thisMonth}-05`);
  await admin.getByRole("button", { name: "発行日を空にする" }).click();
  await admin.waitForTimeout(600);
  log("✕で発行日を空に戻せる", psql(`select coalesce("issueDate", 'null') from "Invoice" where "companyRelationshipId"='${relId}';`) === "null");
  await admin.getByTestId("invoice-issue-date").fill(`${thisMonth}-05`);
  await admin.waitForTimeout(600);
  await admin.getByRole("button", { name: "PDFで請求書を発行する", exact: true }).click();
  await admin.getByRole("button", { name: "発行する", exact: true }).click();
  await admin.waitForTimeout(1000);
  const invoiceId = psql(`select id from "Invoice" where "companyRelationshipId"='${relId}';`);
  log("発行できる", psql(`select status from "Invoice" where id='${invoiceId}';`) === "ISSUED");
  log("発行したPDFの発行日は手で入れた日になる", psql(`select snapshot->>'issuedAt' from "InvoiceIssue" where "invoiceId"='${invoiceId}';`) === `${thisMonth}-05`);
  {
    const m = Number(thisMonth.slice(5, 7));
    log("発行履歴にも手で入れた発行日が出る", (await admin.getByTestId("slip-issue-history").innerText()).includes(`PDF（${m}/5発行）`));
  }
  log("発行済みのあいだは発行日を変えられない", await admin.getByTestId("invoice-issue-date").isDisabled());
  log("発行の記録に会社と対象月が入る", psql(`select ("issuingCompanyId"='${companyId}' and "periodLabel"='${thisMonth}')::text from "InvoiceIssue" where "invoiceId"='${invoiceId}';`) === "true");

  await admin.getByRole("button", { name: "内容を修正する" }).click();
  await admin.waitForTimeout(600);
  await addLine("修正中に足した行", 777);
  await admin.getByTestId("invoice-issue-date").fill(`${thisMonth}-10`);
  await admin.waitForTimeout(600);
  log("修正中は発行日を変えられる", psql(`select "issueDate" from "Invoice" where id='${invoiceId}';`) === `${thisMonth}-10`);
  await admin.goto(listUrl);
  const revisingRow = admin.getByTestId("draft-invoice-row").filter({ hasText: "削除確認取引先" });
  await revisingRow.getByTestId("cancel-invoice-revision").click();
  await revisingRow.waitFor({ state: "detached" });
  log("「修正をやめる」で発行日も前に発行した日に戻る", psql(`select "issueDate" from "Invoice" where id='${invoiceId}';`) === `${thisMonth}-05`);
  log("「修正をやめる」で発行済みに戻る", psql(`select status from "Invoice" where id='${invoiceId}';`) === "ISSUED");
  log(
    "修正中に足した行は消え、前に発行した行に戻る",
    psql(`select string_agg(description, ',') from "InvoiceLine" where "invoiceId"='${invoiceId}';`) === "発行した行",
    psql(`select string_agg(description, ',') from "InvoiceLine" where "invoiceId"='${invoiceId}';`),
  );

  // --- 修正中のものを✕で請求書ごと削除 ---
  await admin.goto(editorUrl);
  await admin.getByRole("button", { name: "内容を修正する" }).click();
  await admin.waitForTimeout(600);
  await admin.goto(listUrl);
  const row2 = admin.getByTestId("draft-invoice-row").filter({ hasText: "削除確認取引先" });
  await row2.getByRole("button", { name: "削除確認取引先の請求書を削除" }).click();
  await row2.waitFor({ state: "detached" });
  log("修正中の請求書を✕で削除できる", invoiceCount() === "0");
  log(
    "発行の記録は残る（無料枠の数え方に使う）",
    psql(`select count(*) from "InvoiceIssue" where "invoiceId" is null and "issuingCompanyId"='${companyId}' and "periodLabel"='${thisMonth}';`) === "1",
  );
  await admin.goto(listUrl);
  log("発行履歴からも消える", !(await admin.locator("main").innerText()).includes("発行した行"));
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
console.log(process.exitCode ? "DRAFT INVOICE ACTIONS SMOKE TEST FAILED" : "DRAFT INVOICE ACTIONS SMOKE TEST PASSED");
