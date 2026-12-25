import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

function log(label, ok) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}`);
  if (!ok) process.exitCode = 1;
}
function psql(sql) {
  return execSync(
    `PGPASSWORD=postgres psql -h localhost -U postgres -d teera -t -A -c "${sql.replace(/"/g, '\\"')}"`,
  )
    .toString()
    .trim();
}

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const adminCtx = await browser.newContext();
const admin = await adminCtx.newPage();
const staffCtx = await browser.newContext();
const staff = await staffCtx.newPage();

const adminEmail = `inv-admin-${Date.now()}@example.com`;
const staffEmail = `inv-staff-${Date.now()}@example.com`;
const today = new Date().toISOString().slice(0, 10);
const thisMonth = today.slice(0, 7);

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "請求管理者");
  await admin.fill("#email", adminEmail);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", "請求テスト株式会社");
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");

  const companyId = psql(`select id from "Company" where name='請求テスト株式会社' order by "createdAt" desc limit 1;`);
  psql(
    `update "Company" set "teeBalance" = 10, "invoiceRegistrationNumber" = 'T1234567890123' where id = '${companyId}';` +
      `insert into "TeeLedgerEntry" (id, "companyId", type, amount, "balanceAfter", "createdAt") values (gen_random_uuid()::text, '${companyId}', 'ADJUSTMENT', 10, 10, now());`,
  );

  // activate agency module with a proxy client
  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=依頼主一覧");
  await admin.waitForTimeout(200);
  await admin.click("text=＋依頼主を追加");
  await admin.waitForTimeout(200);
  await admin.click("text=仮アカウントを作成");
  await admin.fill('input[placeholder="名称を入力"]', "GREEN TABLE 渋谷店");
  await admin.getByRole("button", { name: "作成", exact: true }).click();
  await admin.waitForTimeout(600);
  const companyRelationshipId = psql(
    `select id from "CompanyRelationship" where "ownerCompanyId"='${companyId}' order by "createdAt" desc limit 1;`,
  );
  log("proxy client relationship created", Boolean(companyRelationshipId));

  // placement rate for this client: 1500/hr (set via 依頼主詳細＞単価タブ)
  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=依頼主一覧");
  await admin.waitForTimeout(200);
  await admin.click("text=GREEN TABLE 渋谷店");
  await admin.waitForTimeout(300);
  const clientPanel = admin.locator("div.fixed.inset-0.z-30").last();
  await clientPanel.getByRole("button", { name: "単価", exact: true }).click();
  await clientPanel.getByRole("button", { name: "＋業務内容を追加" }).click();
  await clientPanel.locator('input[placeholder*="業務内容"]').fill("接客");
  await clientPanel.locator('input[placeholder="金額"]').fill("1500");
  await clientPanel.getByRole("button", { name: "追加", exact: true }).click();
  await admin.waitForTimeout(500);
  await clientPanel.click("text=閉じる");
  await admin.waitForTimeout(200);

  // invite + register staff
  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=＋スタッフを追加");
  await admin.click("text=本アカウントを招待");
  await admin.getByRole("button", { name: "招待URLを発行する" }).click();
  await admin.waitForSelector('input[readonly]');
  const inviteUrl = await admin.locator('input[readonly]').inputValue();

  await staff.goto(inviteUrl);
  await staff.click("text=アカウントを作成して参加する");
  await fillPersonName(staff, "請求スタッフ");
  await staff.fill("#email", staffEmail);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(400);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(new RegExp("/invite/"));
  await staff.click("text=参加する");
  await staff.waitForURL("http://localhost:3000/staff");
  const staffUserId = psql(`select id from "User" where email='${staffEmail}';`);

  // assign a CLIENT-source shift today for this staff at the client
  await admin.goto("http://localhost:3000/company/calendar");
  await admin.locator("button", { hasText: "＋" }).last().click();
  await admin.getByText("シフトを作成").click();
  const assignModal1 = admin.locator("div.fixed.inset-0.z-20").last();
  await assignModal1.getByRole("button", { name: "GREEN TABLE 渋谷店" }).click();
  await assignModal1.getByRole("button", { name: /接客/ }).click();
  await assignModal1.getByRole("button", { name: "請求スタッフ" }).click();
  await assignModal1.getByRole("button", { name: "次へ" }).click();
  await admin.waitForTimeout(300);
  await assignModal1.getByRole("button", { name: /件のシフトを作成/ }).click();
  await admin.waitForTimeout(800);

  const shiftId = psql(`select id from "Shift" where "staffUserId"='${staffUserId}' order by "createdAt" desc limit 1;`);
  const shiftSource = psql(`select source from "Shift" where id='${shiftId}';`);
  log("shift created with source=CLIENT", shiftSource === "CLIENT");

  // staff clock in/out (backdated) + submit + admin approves
  await staff.goto("http://localhost:3000/staff/timecard");
  await staff.getByRole("button", { name: "勤務開始" }).click();
  await staff.waitForTimeout(400);
  psql(`update "WorkReport" set "clockIn" = now() - interval '6 hours' where "shiftId"='${shiftId}';`);
  // 「勤務終了」を押すと、退勤と同時に業務報告が提出される
  await staff.getByRole("button", { name: "勤務終了" }).click();
  await staff.getByText("業務報告を提出しました").first().waitFor({ timeout: 15000 });
  await staff.waitForTimeout(600);

  await admin.goto("http://localhost:3000/company/settings?tab=workreports");
  let body = await admin.textContent("body");
  log("agency sees pending report for proxy-client shift (approves on their behalf)", body.includes("請求スタッフ"));
  await admin.getByRole("button", { name: "承認する" }).click();
  await admin.waitForTimeout(600);

  // open invoice
  await admin.goto(`http://localhost:3000/company/invoices?month=${thisMonth}&client=${companyRelationshipId}`);
  await admin.getByTestId("invoice-line-groups").waitFor();
  // まとめた行を開いて1件ずつ見る
  for (const b of await admin.getByRole("button", { name: "▼1件ずつ" }).all()) await b.click();
  body = await admin.textContent("body");
  const hoursInputValue = await admin.getByTestId("invoice-line-groups").locator("input[type=number]").first().inputValue();
  log(
    "invoice line auto-generated for the client's shift",
    body.includes("請求スタッフ") && hoursInputValue === "6",
  );

  // 手動で項目を追加できる（今までaddCustomLineActionはUIから呼べなかった）。
  // 相殺はマイナス金額の明細行として表現する。
  const subtotalBefore = Number((await admin.getByText(/小計 [\d,]+円/).first().textContent()).match(/[\d,]+/)[0].replace(/,/g, ""));
  await admin.getByRole("button", { name: "＋追加" }).click();
  await admin.waitForTimeout(300);
  const addLineModal = admin.locator("div.fixed.inset-0.z-40").last();
  await addLineModal.getByLabel("スタッフ名").fill("相殺");
  await addLineModal.getByLabel("内容").fill("端数調整");
  await addLineModal.getByLabel("数量").fill("1");
  await addLineModal.getByLabel("単価").fill("-1000");
  await addLineModal.getByRole("button", { name: "追加する" }).click();
  await admin.waitForTimeout(500);
  body = await admin.textContent("body");
  log("手動で明細行を追加できる（請求書側にaddCustomLineActionのUIが無かった）", body.includes("相殺") && body.includes("端数調整"));
  const subtotalAfter = Number((await admin.getByText(/小計 [\d,]+円/).first().textContent()).match(/[\d,]+/)[0].replace(/,/g, ""));
  log("マイナス金額の明細行が相殺として合計に反映される", subtotalAfter === subtotalBefore - 1000);

  // スタッフ名は任意 — 特定のスタッフに紐付かないまとめた明細行も追加できる。
  // 消費税区分「なし」も選べる。
  await admin.getByRole("button", { name: "＋追加" }).click();
  await admin.waitForTimeout(300);
  const addLineModal2 = admin.locator("div.fixed.inset-0.z-40").last();
  await addLineModal2.getByLabel("内容").fill("会場使用料");
  await addLineModal2.getByLabel("数量").fill("1");
  await addLineModal2.getByLabel("単価").fill("500");
  await addLineModal2.getByLabel("消費税区分").selectOption("0");
  await addLineModal2.getByRole("button", { name: "追加する" }).click();
  await admin.waitForTimeout(500);
  body = await admin.textContent("body");
  log(
    "スタッフ名を空欄のまま明細行を追加できる（表示に余計な／が出ない）",
    body.includes("会場使用料") && !body.includes("／会場使用料") && !body.includes("/ 会場使用料"),
  );
  log("消費税区分「なし」の明細行はサマリーに「対象外」として表示される", body.includes("対象外"));

  // 請求先（宛名）を直せる。現場の名前と違う時は「現場：◯◯」も出る
  await admin.getByTestId("edit-invoice-recipient").click();
  await admin.getByTestId("invoice-recipient-input").fill("請求用ホールディングス");
  await admin.getByTestId("invoice-recipient").getByRole("button", { name: "保存する" }).click();
  await admin.waitForTimeout(800);
  const recipientText = await admin.getByTestId("invoice-recipient").innerText();
  log("請求先の宛名を直せる（現場の名前も出る）", recipientText.includes("請求用ホールディングス") && recipientText.includes("現場："));
  log("宛名は依頼主ごとに保存される（翌月以降にも使う）", psql(`select "invoiceRecipientName" from "CompanyRelationship" where id='${companyRelationshipId}';`) === "請求用ホールディングス");

  // set due date (auto-saves onBlur, no separate 保存 button anymore)
  await admin.fill('[data-testid="invoice-due-date"]', "2026-09-30");
  await admin.locator('[data-testid="invoice-due-date"]').blur();
  await admin.waitForTimeout(500);

  // 「確定する」という中間状態は廃止され、下書きからそのまま
  // 「PDFで請求書を発行する」で発行できる（計算＝PDF発行のみに単純化）
  log(
    "下書きの段階で「PDFで請求書を発行する」ボタンが見える",
    await admin.getByRole("button", { name: "PDFで請求書を発行する", exact: true }).isVisible(),
  );

  await admin.getByRole("button", { name: "PDFで請求書を発行する", exact: true }).click();
  await admin.getByRole("button", { name: "発行する", exact: true }).click();
  await admin.waitForTimeout(1000);

  const balanceAfterFirstIssue = Number(psql(`select "teeBalance" from "Company" where id='${companyId}';`));
  log("balance charged 1 Tee (10 -> 9)", balanceAfterFirstIssue === 9);

  const invoicedShiftIds = psql(
    `select "invoicedShiftIds" from "Invoice" where "companyRelationshipId"='${companyRelationshipId}' order by "createdAt" desc limit 1;`,
  );
  log("invoicedShiftIds locked at issuance", invoicedShiftIds.includes(shiftId));
  log(
    "発行時点の宛名が発行済みの請求書に残る",
    psql(`select i.snapshot->>'clientName' from "InvoiceIssue" i join "Invoice" v on v.id=i."invoiceId" where v."companyRelationshipId"='${companyRelationshipId}' order by i."issuedAt" desc limit 1;`) === "請求用ホールディングス",
  );

  // 依頼主詳細の「作成する」ボタンも、既に請求書があれば金額表示に変わる
  // （今までは常に「作成する」のままで金額が出なかった）
  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=依頼主一覧");
  await admin.waitForTimeout(200);
  await admin.click("text=GREEN TABLE 渋谷店");
  await admin.waitForTimeout(400);
  const invoiceButtonLabel = await admin
    .locator("div.fixed.inset-0.z-30")
    .last()
    .getByRole("button", { name: /円$/ })
    .textContent();
  log("依頼主詳細の「作成する」が金額表示に変わる", Boolean(invoiceButtonLabel?.endsWith("円")));
  await admin.click("text=← 閉じる");
  await admin.waitForTimeout(200);

  // reopen for edit and re-issue -> 給料明細と同じく同月内の再発行は無料
  await admin.goto(`http://localhost:3000/company/invoices?month=${thisMonth}&client=${companyRelationshipId}`);
  await admin.getByRole("button", { name: "内容を修正する" }).click();
  await admin.waitForTimeout(600);
  // 同月内の再発行は無料なので確認ダイアログを挟まずボタン1クリックで
  // そのまま発行される。
  await admin.getByRole("button", { name: "PDFで請求書を発行する", exact: true }).click();
  await admin.waitForTimeout(1000);

  const balanceAfterSecondIssue = Number(psql(`select "teeBalance" from "Company" where id='${companyId}';`));
  log("修正して再発行しても同月内は引き続き無料（still 9）", balanceAfterSecondIssue === 9);

  // 発行済み・未編集の状態では「再発行する」ボタンは置かない（下の発行
  // 履歴から既存PDFを直接開けるため、同内容を増やすだけの重複ボタンに
  // なってしまう）。再発行したい場合は「内容を修正する」を経由する。
  log(
    "発行済み・未編集では再発行ボタンは出ない（発行履歴から開く導線のみ）",
    !(await admin.getByRole("button", { name: "PDFで請求書を再発行する（同月内は無料）", exact: true }).isVisible()),
  );

  // fetch PDF
  const pdfLink = await admin.locator('a[href*="/api/invoices/"]').first().getAttribute("href");
  const pdfResp = await admin.request.get(`http://localhost:3000${pdfLink}`);
  const pdfBuffer = await pdfResp.body();
  log("invoice PDF generated correctly", pdfResp.headers()["content-type"] === "application/pdf" && pdfBuffer.slice(0, 4).toString() === "%PDF");

  console.log(process.exitCode ? "INVOICING SMOKE TEST HAD FAILURES" : "INVOICING SMOKE TEST PASSED");
} catch (err) {
  console.error("INVOICING SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-invoicing-admin-failure.png" });
  await staff.screenshot({ path: "/tmp/smoke-invoicing-staff-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
