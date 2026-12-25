import { execSync } from "node:child_process";
import { chromium } from "playwright-core";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { openContractSignStep, submitContractConsent } from "./_lib/contractConsent.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 身分証・振込先の必須化（既定でオン）とは関係ない確認なので、この確認で作った会社では必須を外す
// （外すと、以前と同じく「契約内容の確認 → 身分証 → 振込先」の順になる）
function disableRequiredDocuments() {
  execSync(
    `PGPASSWORD=postgres psql -h localhost -U postgres -d teera -c "update \\"ContractTemplate\\" set \\"requireIdDocument\\"=false, \\"requireBankInfo\\"=false where \\"createdAt\\" > now() - interval '30 minutes';"`,
  );
}

function log(label, ok) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}`);
  if (!ok) process.exitCode = 1;
}

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const adminCtx = await browser.newContext();
const admin = await adminCtx.newPage();
// 未設定の項目が残る契約書を送る時の確認は「OK」で進める
admin.on("dialog", (d) => d.accept());
const staffCtx = await browser.newContext();
const staff = await staffCtx.newPage();

const adminEmail = `ct-admin-${Date.now()}@example.com`;
const staffEmail = `ct-staff-${Date.now()}@example.com`;

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "契約管理者");
  await admin.fill("#email", adminEmail);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", "契約テスト株式会社");
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");

  await admin.click("text=スタッフ名簿");
  await admin.click("text=＋スタッフを追加");
  await admin.click("text=本アカウントを招待");
  await admin.getByRole("button", { name: "招待URLを発行する" }).click();
  await admin.waitForSelector('input[readonly]');
  const inviteUrl = await admin.locator('input[readonly]').inputValue();

  await staff.goto(inviteUrl);
  await staff.click("text=アカウントを作成して参加する");
  await fillPersonName(staff, "契約スタッフ");
  await staff.fill("#email", staffEmail);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(400);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(new RegExp("/invite/"));
  await staff.click("text=参加する");
  await staff.waitForURL("http://localhost:3000/staff");

  // admin: create a template
  await admin.goto("http://localhost:3000/company/settings?tab=contracts");
  await admin.getByRole("button", { name: "＋テンプレートを作成" }).click();
  await admin.getByText("業務内容", { exact: true }).locator("xpath=..").locator("input").fill("倉庫内軽作業");
  await admin.getByText("賃金", { exact: true }).locator("xpath=..").locator("input[type=number]").fill("1200");
  await admin.getByRole("button", { name: "テンプレートを生成" }).click();
  await admin.waitForTimeout(600);
  let body = await admin.textContent("body");
  log("template created and editable", body.includes("アルバイト・倉庫内軽作業") && body.includes("編集可能"));

  // admin: generate a contract for this specific staff (self-service picking
  // was removed — staff can only consent to a contract an admin prepared)
  await admin.goto("http://localhost:3000/company/roster");
  await admin.reload();
  await admin.waitForTimeout(500);
  await admin.locator("tbody tr", { hasText: "契約スタッフ" }).click();
  await admin.waitForTimeout(300);
  const panel = admin.locator("div.fixed.inset-0.z-30").first();
  await panel.getByRole("button", { name: "契約書管理" }).click();
  await panel.getByRole("button", { name: "＋契約書を追加" }).click();
  await panel.getByRole("button", { name: "契約書を生成" }).click();
  await admin.waitForTimeout(200);
  const choose = admin.locator("div.fixed.inset-0.z-30").last();
  await choose.locator("select").selectOption({ index: 1 });
  await choose.getByRole("button", { name: "次へ" }).click();
  await admin.waitForTimeout(300);
  const assign = admin.locator("div.fixed.inset-0.z-30").last();
  await assign.getByRole("button", { name: "このテンプレートのまま契約する" }).click();
  await admin.waitForTimeout(700);

  // staff: review and consent to the contract (via the affiliations list ->
  // per-company detail page)
  disableRequiredDocuments();
  await staff.goto("http://localhost:3000/staff/contracts");
  await staff.getByRole("link", { name: /契約テスト株式会社/ }).click();
  await staff.getByText("新しい契約書があります").waitFor({ timeout: 5000 }).catch(() => {});
  body = await staff.textContent("body");
  log("staff sees the contract prepared for them, awaiting consent", body.includes("新しい契約書があります") && body.includes("1200円"));

  const consentModal = await openContractSignStep(staff);
  await consentModal.locator('label:has-text("氏名") input').fill("契約スタッフ");
  await consentModal.locator('label:has-text("住所") input').fill("東京都渋谷区5-5-5");
  await consentModal.locator('label:has-text("電話番号") input').fill("090-9999-0000");
  await submitContractConsent(staff, consentModal);
  await staff.waitForTimeout(600);
  body = await staff.textContent("body");
  log("staff now shows contract as 契約中", body.includes("契約中") && body.includes("1,200円"));

  // admin: template should now be locked
  await admin.goto("http://localhost:3000/company/settings?tab=contracts");
  body = await admin.textContent("body");
  log("template locked after staff contracted", body.includes("使用中（編集は複製されます）") && body.includes("契約中（1件）"));
  await admin.getByRole("button", { name: /契約中（1件）/ }).click();
  await admin.waitForTimeout(150);
  body = await admin.textContent("body");
  log("契約中の▼を開くと契約したスタッフ名が見える", body.includes("契約スタッフ"));

  console.log(process.exitCode ? "CONTRACTS SMOKE TEST HAD FAILURES" : "CONTRACTS SMOKE TEST PASSED");
} catch (err) {
  console.error("CONTRACTS SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-contracts-admin-failure.png" });
  await staff.screenshot({ path: "/tmp/smoke-contracts-staff-failure.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
