import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { loginViaEmail } from "./_lib/login.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 振込一覧PDF（給料明細タブの発行履歴の横）：
// ・発行済みの給料明細（差引支給額）と承認済みの請求書（請求金額）を1人1行、□・名前・種類・支払日・金額で並べ、合計と件数を出す
// ・振込先は、初めて振り込む人と、前回の支払いから変わった人だけ載せる（同じ人・前回の記録がない人は載せない）
// ・まだ発行していない明細がある人は、下に名前を出す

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
const jst = new Date(Date.now() + 9 * 3600e3);
const month = jst.toISOString().slice(0, 7);
const prev = new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
const suffix = Date.now();

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const admin = await (await browser.newContext()).newPage();
try {
  const companyName = `振込一覧株式会社${suffix}`;
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "振込担当");
  await admin.fill("#email", `tl-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", companyName);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='${companyName}';`);
  psql(`update "Company" set "planTier"='STANDARD' where id='${companyId}';`);

  const bank = (b, n) => ({ bankName: b, branchName: "本店", accountType: "普通", accountNumber: n, accountHolderName: "テスト" });
  const addStaff = (name, b) => {
    const id = psql(`insert into "User" (id, email, "passwordHash", name, "updatedAt") values (gen_random_uuid()::text, 'tl-${name}-${suffix}@example.com', 'x', '${name}', now()) returning id;`);
    psql(
      `insert into "CompanyMembership" (id, "userId", "companyId", role, "createdAt", "bankName", "branchName", "accountType", "accountNumber", "accountHolderName") values (gen_random_uuid()::text, '${id}', '${companyId}', 'STAFF', now(), '${b.bankName}', '${b.branchName}', '${b.accountType}', '${b.accountNumber}', '${b.accountHolderName}');`,
    );
    return id;
  };
  const issued = (staffId, m, snap, status = "ISSUED") => {
    const slip = psql(`insert into "SalarySlip" (id, "companyId", "staffUserId", "targetMonth", status, "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffId}', '${m}', '${status}', now()) returning id;`);
    // 明細PDFが作れるだけの中身も入れておく
    const full = { targetMonth: m, issuedAt: `${m}-28`, lines: [], deductions: [], paidLeaveDaysUsed: 0, paidLeaveDailyRate: 0, grossFromShifts: snap.net ?? 0, paidLeaveAmount: 0, gross: snap.net ?? 0, totalDeductions: 0, ...snap };
    if (status === "ISSUED") psql(`insert into "SalarySlipIssue" (id, "salarySlipId", "companyId", "targetMonth", snapshot, "chargedTee", "issuedAt") values (gen_random_uuid()::text, '${slip}', '${companyId}', '${m}', '${JSON.stringify(full)}'::jsonb, false, now());`);
  };

  // 変わった人：前の月は旧銀行、今月は新銀行
  const changed = addStaff("振込変更さん", bank("新銀行", "2222222"));
  issued(changed, prev, { staffName: "振込変更さん", net: 100000, bank: bank("旧銀行", "1111111") });
  issued(changed, month, { staffName: "振込変更さん", net: 200000, paymentDay: `${month}-25`, bank: bank("新銀行", "2222222") });
  // 同じ人：前の月も今月も同じ
  const same = addStaff("振込同じさん", bank("同じ銀行", "3333333"));
  issued(same, prev, { staffName: "振込同じさん", net: 100000, bank: bank("同じ銀行", "3333333") });
  issued(same, month, { staffName: "振込同じさん", net: 150000, paymentDay: `${month}-25`, bank: bank("同じ銀行", "3333333") });
  // 前回の記録がない人（この機能より前の明細）：比べられないので出さない
  const legacy = addStaff("振込以前さん", bank("以前銀行", "4444444"));
  issued(legacy, prev, { staffName: "振込以前さん", net: 100000 });
  issued(legacy, month, { staffName: "振込以前さん", net: 120000, paymentDay: `${month}-25`, bank: bank("以前銀行", "4444444") });
  // 初めての人
  const first = addStaff("振込初回さん", bank("初回銀行", "5555555"));
  // 発行した後に名前を直した人（PDFは今の名前で出る）
  issued(first, month, { staffName: "振込旧名さん", net: 80000, paymentDay: `${month}-25`, bank: bank("初回銀行", "5555555") });
  // 業務委託：承認済みの請求書（初めて）
  const contractor = addStaff("振込委託さん", bank("委託銀行", "6666666"));
  psql(
    `insert into "StaffInvoice" (id, "companyId", "staffUserId", "targetMonth", status, total, "submittedAt", "bankName", "branchName", "accountType", "accountNumber", "accountHolderName", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${contractor}', '${month}', 'APPROVED', 50000, now(), '委託銀行', '本店', '普通', '6666666', 'テスト', now());`,
  );
  // まだ発行していない人
  const draft = addStaff("振込下書きさん", bank("下書き銀行", "7777777"));
  issued(draft, month, {}, "DRAFT");

  await admin.goto(`http://localhost:3000/company/payroll?month=${month}`);
  log("発行履歴の横に「振込一覧PDF」がある", (await admin.getByText("振込一覧PDF").count()) === 1);
  const res = await admin.request.get(`http://localhost:3000/api/salary-slips/transfer-list?month=${month}`);
  log("PDFが返る", res.status() === 200 && res.headers()["content-type"] === "application/pdf");
  const buf = await res.body();
  (await import("node:fs")).writeFileSync("/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/transfer-list.pdf", buf);
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
  let text = "";
  for (let i = 1; i <= doc.numPages; i++) text += (await (await doc.getPage(i)).getTextContent()).items.map((it) => it.str).join("") + "\n";
  const flat = text.replace(/\s/g, "");
  log("タイトルと件数・合計（200,000+150,000+120,000+80,000+50,000=600,000円・5件）", flat.includes("振込一覧") && flat.includes("5件") && flat.includes("合計600,000円"));
  log("給料は差引支給額、請求書は請求金額で載る", flat.includes("200,000円") && flat.includes("50,000円") && flat.includes("給料") && flat.includes("請求書"));
  log("振込先が変わった人は新しい振込先が載る", flat.includes("変更：新銀行") && !flat.includes("旧銀行"));
  log("初めての人は振込先が載る（給料・請求書とも）", flat.includes("初めて：初回銀行") && flat.includes("初めて：委託銀行"));
  log("前回と同じ人・前回の記録がない人は振込先を載せない", !flat.includes("同じ銀行") && !flat.includes("以前銀行"));
  log("まだ発行していない人は下に名前が出る", flat.includes("振込下書きさんさん") && !flat.includes("下書き銀行"));
  log("名前は発行した時ではなく今の名前で出る", flat.includes("振込初回さん") && !flat.includes("振込旧名さん"));
  log("支払日が出る", flat.includes(`${Number(month.slice(5, 7))}/25`));
  log("チームを作っていない会社は1つの表のまま（小計・チームなしは出ない）", !flat.includes("小計") && !flat.includes("チームなし"));

  // --- チームのマネージャーは自分のチームの人だけ、リーダーは見られない ---
  const teamId = psql(`insert into "Team" (id, "companyId", name) values (gen_random_uuid()::text, '${companyId}', '振込Aチーム') returning id;`);
  for (const id of [changed, first]) psql(`insert into "TeamMembership" (id, "teamId", "userId", role) values (gen_random_uuid()::text, '${teamId}', '${id}', 'TEAM_MEMBER');`);
  const hash = "\\$2b\\$10\\$/mEEG3MjInUs/GTnDFsVM./2.GDR18u06dgvlLCPnc1Xz2kVQRLga"; // password123
  const teamUser = (key, role) => {
    const id = psql(`insert into "User" (id, email, "passwordHash", name, "updatedAt") values (gen_random_uuid()::text, 'tl-${key}-${suffix}@example.com', '${hash}', '${key}', now()) returning id;`);
    psql(`insert into "CompanyMembership" (id, "userId", "companyId", role) values (gen_random_uuid()::text, '${id}', '${companyId}', 'STAFF');`);
    psql(`insert into "TeamMembership" (id, "teamId", "userId", role) values (gen_random_uuid()::text, '${teamId}', '${id}', '${role}');`);
  };
  // 2つ目のチーム（振込変更さんは両方に入る → 上にあるAチームの1か所だけに載る）
  const teamB = psql(`insert into "Team" (id, "companyId", name, "createdAt") values (gen_random_uuid()::text, '${companyId}', '振込Bチーム', now() + interval '1 second') returning id;`);
  for (const id of [changed, same]) psql(`insert into "TeamMembership" (id, "teamId", "userId", role) values (gen_random_uuid()::text, '${teamB}', '${id}', 'TEAM_MEMBER');`);
  teamUser("manager", "TEAM_MANAGER");
  teamUser("leader", "TEAM_LEADER");
  const pdfTextAs = async (page, url) => {
    const r = await page.request.get(url);
    if (r.status() !== 200) return { status: r.status(), text: "" };
    const d = await pdfjs.getDocument({ data: new Uint8Array(await r.body()) }).promise;
    let t = "";
    for (let i = 1; i <= d.numPages; i++) t += (await (await d.getPage(i)).getTextContent()).items.map((it) => it.str).join("") + "\n";
    return { status: 200, text: t.replace(/\s/g, "") };
  };
  const grouped = await pdfTextAs(admin, `http://localhost:3000/api/salary-slips/transfer-list?month=${month}`);
  (await import("node:fs")).writeFileSync("/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/transfer-list-teams.pdf", await (await admin.request.get(`http://localhost:3000/api/salary-slips/transfer-list?month=${month}`)).body());
  const g = grouped.text;
  const iA = g.indexOf("振込Aチーム"), iB = g.indexOf("振込Bチーム"), iNone = g.indexOf("チームなし");
  log("チームごとに見出しが出る（A→B→チームなしの順）", iA >= 0 && iB > iA && iNone > iB);
  log("Aチーム：2件　小計280,000円", g.slice(iA, iB).includes("2件小計280,000円") && g.slice(iA, iB).includes("振込変更さん") && g.slice(iA, iB).includes("振込初回さん"));
  log("2つのチームに入っている人は上のチームの1か所だけ", g.split("振込変更さん").length === 2 && !g.slice(iB, iNone).includes("振込変更さん"));
  log("Bチーム：1件　小計150,000円（振込同じさん）", g.slice(iB, iNone).includes("振込同じさん") && g.slice(iB, iNone).includes("1件小計"));
  log("チームなしに残りの人、全体の合計は600,000円のまま", g.slice(iNone).includes("振込委託さん") && g.includes("5件合計600,000円"));
  const manager = await (await browser.newContext()).newPage();
  await loginViaEmail(manager, `tl-manager-${suffix}@example.com`, "password123");
  const mgr = await pdfTextAs(manager, `http://localhost:3000/api/salary-slips/transfer-list?month=${month}`);
  log("マネージャーは振込一覧を開ける（自分のチームの2人だけ・合計280,000円）", mgr.status === 200 && mgr.text.includes("振込変更さん") && mgr.text.includes("振込初回さん") && !mgr.text.includes("振込同じさん") && mgr.text.includes("合計280,000円"));
  const mgrBulk = await manager.request.get(`http://localhost:3000/api/salary-slips/bulk-pdf?month=${month}`);
  log("マネージャーは一括PDFも開ける", mgrBulk.status() === 200);
  const ownSlip = psql(`select id from "SalarySlip" where "staffUserId"='${changed}' and "targetMonth"='${month}';`);
  const otherSlip = psql(`select id from "SalarySlip" where "staffUserId"='${same}' and "targetMonth"='${month}';`);
  log("マネージャーは自分のチームの人の明細PDFを開ける", (await manager.request.get(`http://localhost:3000/api/salary-slips/${ownSlip}/pdf`)).status() === 200);
  log("ほかのチームの人の明細PDFは開けない", (await manager.request.get(`http://localhost:3000/api/salary-slips/${otherSlip}/pdf`)).status() === 403);
  const leader = await (await browser.newContext()).newPage();
  await loginViaEmail(leader, `tl-leader-${suffix}@example.com`, "password123");
  log("リーダーは振込一覧を開けない", (await leader.request.get(`http://localhost:3000/api/salary-slips/transfer-list?month=${month}`)).status() === 403);
  log("リーダーは一括PDFも開けない", (await leader.request.get(`http://localhost:3000/api/salary-slips/bulk-pdf?month=${month}`)).status() === 403);
} catch (err) {
  console.error("TRANSFER LIST SMOKE TEST FAILED", err);
  process.exitCode = 1;
} finally {
  console.log(process.exitCode ? "TRANSFER LIST SMOKE TEST HAD FAILURES" : "TRANSFER LIST SMOKE TEST PASSED");
  await browser.close();
}
