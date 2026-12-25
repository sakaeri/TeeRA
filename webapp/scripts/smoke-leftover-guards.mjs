import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { welcomeGuide } from "./_lib/closeWelcomeGuide.mjs";
import { openRecruitmentDay } from "./_lib/recruitmentCalendar.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 残り物の穴ふさぎ：
// ・登録直後はポップアップで全体の流れを見せ、帯は1つ終わるごとに次へ進む。帯は✕で消せて、開き直しても出ない
// ・仮アカウントを本アカウントと連携しても、対象を絞った手当・収支のチームが本人に付いてくる
// ・給料明細の「修正をやめる」「削除」で、有給の残日数も戻る
// ・開いたままの募集一覧から、同じ時間のシフトがある募集には応募できない
// ・まだ送っていない注文がある販促品は消せない。交換ポイントは1以上だけ
// ・2つの画面から同じ給料明細を発行しても、発行は1回だけ

const U = "http://localhost:3000";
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
const newId = () => "rg" + Math.random().toString(36).slice(2);
const x = Date.now();
welcomeGuide.keep = true;
const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const phone = { viewport: { width: 390, height: 844 } };
const admin = await (await browser.newContext()).newPage();
const staffContext = await browser.newContext(phone);
const staff = await staffContext.newPage();
for (const p of [admin, staff]) p.setDefaultTimeout(15000);
const shots = process.env.SHOTS;
const shot = (p, name) => (shots ? p.screenshot({ path: `${shots}/${name}.png`, fullPage: true }) : null);

try {
  await admin.goto(U + "/register");
  await fillPersonName(admin, "穴担当二");
  await admin.fill("#email", `lg-a${x}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(500);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL(U + "/register/company");
  await admin.fill("#name", `穴ふさぎ会社${x}`);
  await admin.click("button[type=submit]");
  await admin.waitForURL(U + "/company");
  const guide = admin.locator("[data-testid=start-guide]");
  await guide.waitFor();
  await admin.setViewportSize({ width: 390, height: 844 });
  const welcome = admin.getByTestId("welcome-guide");
  await welcome.waitFor();
  await shot(admin, "welcome");
  const wt = await welcome.innerText();
  log("登録するとポップアップで全体の流れが出る", ["依頼主・スタッフ・契約書", "シフトを作る", "業務報告を承認する", "まず、依頼主を追加する"].every((t) => wt.includes(t)));
  await admin.getByTestId("welcome-later").click();
  await welcome.waitFor({ state: "detached" });
  await shot(admin, "guide-band");
  await admin.reload();
  await admin.waitForTimeout(1500);
  log("ポップアップは1回だけ。閉じても帯は残る", (await welcome.count()) === 0 && (await guide.isVisible()));
  await admin.setViewportSize({ width: 1280, height: 800 });
  log("「はじめに」は次にやる1つだけ", (await guide.innerText()).includes("依頼主を追加する"));
  {
    // 1つ終わるごとに、帯が次へ進む（行き先も開けるか確かめる）
    const c = psql(`select id from "Company" where name='穴ふさぎ会社${x}'`);
    const [rel, st, tpl, sh] = [newId(), newId(), newId(), newId()];
    const next = async (label, visible) => {
      await admin.goto(U + "/company");
      await guide.waitFor();
      const text = await guide.innerText();
      await guide.locator("a").click();
      await admin.waitForURL((u) => u.pathname !== "/company");
      const opened = await admin.getByText(visible).first().waitFor().then(() => true, () => false);
      await shot(admin, `step-${label}`);
      log(`帯：「${label}」→ 行き先が開く`, text.includes(label) && opened);
    };
    await next("依頼主を追加する", "名前だけ登録する");
    psql(`insert into "CompanyRelationship"(id,"ownerCompanyId","agencyCompanyId","proxyName",status,"createdAt") values('${rel}','${c}','${c}','青空物流','ACTIVE',now())`);
    psql(`update "Company" set "agencyEnabled"=true where id='${c}'`); // 依頼主を追加すると立つ
    await next("依頼主の単価を登録する", "＋業務内容を追加");
    psql(`insert into "CompanyPlacementRate"(id,"companyId","companyRelationshipId","taskName") values('${newId()}','${c}','${rel}','倉庫作業')`);
    await next("スタッフを追加する", "名前だけ登録する");
    psql(`insert into "User"(id,email,name,"isProxy","updatedAt") values('${st}','${st}@proxy.teera.internal','案内 花子',true,now())`);
    psql(`insert into "CompanyMembership"(id,"userId","companyId",role) values('${newId()}','${st}','${c}','STAFF')`);
    await next("契約書を作る", "＋契約書を追加");
    psql(`insert into "ContractTemplate"(id,"companyId",title,"employmentType","jobDescription","wageType","wageAmount","contractStartDate","updatedAt") values('${tpl}','${c}','案内用','PART_TIME','倉庫作業','HOURLY',1200,'2026-01-01',now())`);
    psql(`insert into "StaffContract"(id,"templateId","staffUserId","wageAmountSnapshot","updatedAt") values('${newId()}','${tpl}','${st}',1200,now())`);
    await next("シフトを作成する", "シフトを作成");
    psql(`insert into "Shift"(id,"companyId","staffUserId",source,date,"startTime","endTime",status,"createdVia","updatedAt") values('${sh}','${c}','${st}','INHOUSE',current_date-1,'09:00','12:00','CONFIRMED','ASSIGN',now())`);
    await next("業務報告を承認する", "業務報告");
    psql(`insert into "WorkReport"(id,"shiftId","staffUserId",outcome,"approvalStatus","computedMinutes","submittedAt","updatedAt") values('${newId()}','${sh}','${st}','WORKED','APPROVED',180,now(),now())`);
    await next("給料明細・請求書を作る", "＋新しく作成");
    log("給料の画面から、請求書のタブにも行ける", await admin.getByRole("link", { name: "請求書", exact: true }).isVisible());
    psql(`insert into "Invoice"(id,"issuingCompanyId","companyRelationshipId","periodLabel",status,"updatedAt") values('${newId()}','${c}','${rel}','2026-12','DRAFT',now())`);
    await admin.goto(U + "/company");
    await admin.waitForSelector("[data-dashboard-tabs]");
    log("請求書か給料明細を作ったら、帯は出なくなる", (await guide.count()) === 0);
    for (const [t, w] of [["Invoice", `"issuingCompanyId"='${c}'`], ["SalarySlip", `"companyId"='${c}'`], ["Shift", `id='${sh}'`], ["StaffContract", `"templateId"='${tpl}'`], ["ContractTemplate", `id='${tpl}'`], ["CompanyPlacementRate", `"companyId"='${c}'`], ["CompanyRelationship", `id='${rel}'`], ["User", `id='${st}'`]])
      psql(`delete from "${t}" where ${w}`);
    await admin.goto(U + "/company");
  }
  await guide.getByRole("button", { name: "この案内を消す" }).click();
  await admin.waitForTimeout(1500);
  await admin.goto(U + "/company");
  await admin.waitForSelector("[data-dashboard-tabs]");
  log("✕で消すと、開き直しても出ない", (await guide.count()) === 0);
  const cid = psql(`select id from "Company" where name='穴ふさぎ会社${x}'`);

  const adminId = psql(`select id from "User" where email='lg-a${x}@example.com'`);
  const proxy = newId();
  psql(`insert into "User"(id,email,name,"isProxy","updatedAt") values('${proxy}','${proxy}@proxy.teera.internal','仮 太郎',true,now())`);
  psql(`insert into "CompanyMembership"(id,"userId","companyId",role) values('${newId()}','${proxy}','${cid}','STAFF')`);
  const alw = newId();
  psql(`insert into "Allowance"(id,"companyId",name,"staffAmount","staffUserIds") values('${alw}','${cid}','帯同手当',500,jsonb_build_array('${proxy}'))`);
  psql(`insert into "StaffFinanceTeam"(id,"companyId","staffUserId","fromMonth",target,"updatedAt") values('${newId()}','${cid}','${proxy}','2026-01','auto',now())`);
  const token = newId();
  psql(`insert into "InviteToken"(id,token,kind,"companyId","targetRole","upgradeProxyUserId","createdByUserId","expiresAt") values('${newId()}','${token}','STAFF','${cid}','STAFF','${proxy}','${adminId}',now()+interval '1 day')`);
  await staff.goto(`${U}/invite/${token}`);
  await staff.click("text=アカウントを作成して参加する");
  await fillPersonName(staff, "佐藤太郎");
  await staff.fill("#email", `lg-s${x}@example.com`);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(500);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(/invite/);
  await staff.click("text=参加する");
  await staff.waitForURL(U + "/staff");
  const sid = psql(`select id from "User" where email='lg-s${x}@example.com'`);
  const D = psql(`select (now() at time zone 'Asia/Tokyo')::date`);

  log("連携後も、手当の対象が本人のまま", psql(`select "staffUserIds"->>0 from "Allowance" where id='${alw}'`) === sid);
  log("連携後も、収支のチームが本人のまま", psql(`select "staffUserId" from "StaffFinanceTeam" where "companyId"='${cid}'`) === sid);

  // 有給の残日数
  const month = D.slice(0, 7);
  const balance = () => psql(`select "paidLeaveBalance" from "CompanyMembership" where "userId"='${sid}'`);
  psql(`update "CompanyMembership" set "paidLeaveBalance"=7 where "userId"='${sid}'`);
  const slip = newId();
  psql(`insert into "SalarySlip"(id,"companyId","staffUserId","targetMonth",status,deductions,"paidLeaveDaysUsed","updatedAt") values('${slip}','${cid}','${sid}','${month}','DRAFT','[]',3,now())`);
  psql(`insert into "SalarySlipIssue"(id,"salarySlipId","companyId","targetMonth","chargedTee",snapshot) values('${newId()}','${slip}','${cid}','${month}',false,jsonb_build_object('paidLeaveDaysUsed',1))`);
  admin.on("dialog", (d) => d.accept());
  await admin.goto(`${U}/company/payroll?month=${month}`);
  await admin.waitForTimeout(1000);
  await admin.click("[data-testid=cancel-revision]");
  await admin.waitForTimeout(1500);
  log(`3日→修正をやめて1日に戻すと、残りは7→9日（${balance()}日）`, balance() === "9");
  psql(`update "SalarySlip" set status='DRAFT' where id='${slip}'`);
  await admin.goto(`${U}/company/payroll?month=${month}`);
  await admin.waitForTimeout(1000);
  await admin.click("[data-testid=delete-draft]");
  await admin.waitForTimeout(1500);
  log(`明細を消すと、残りは10日（${balance()}日）`, balance() === "10" && psql(`select count(*) from "SalarySlip" where id='${slip}'`) === "0");

  // 2つの画面から発行
  psql(`update "Company" set "teeBalance"=5 where id='${cid}'`);
  const slipUrl = `${U}/company/payroll?month=${month}&staff=${sid}`;
  const admin2 = await admin.context().newPage();
  admin2.setDefaultTimeout(15000);
  for (const p of [admin, admin2]) await p.goto(slipUrl);
  await admin.waitForTimeout(1000);
  for (const p of [admin, admin2]) {
    await p.getByRole("button", { name: "PDFで明細を発行する" }).click();
    await p.waitForTimeout(700);
    const ok = p.getByRole("button", { name: "発行する", exact: true });
    if (await ok.count()) await ok.click();
    await p.waitForTimeout(1500);
  }
  const issues = psql(`select count(*) from "SalarySlipIssue" i join "SalarySlip" s on s.id=i."salarySlipId" where s."staffUserId"='${sid}'`);
  log(`2つの画面から発行しても1回だけ（${issues}回）`, issues === "1");
  log("Teeも1枚だけ減る", psql(`select "teeBalance" from "Company" where id='${cid}'`) === "4");

  // 募集の重なり
  const rec = newId();
  psql(`insert into "PublicRecruitment"(id,"companyId",title,date,"startTime","endTime","maxEntries","lockedTee",status,visibility,"publishedAt","updatedAt") values('${rec}','${cid}','会場設営','${D}'::date+5,'09:00','17:00',2,0,'PUBLISHED','ORDER',now(),now())`);
  await staff.goto(U + "/staff/recruitments");
  await staff.waitForTimeout(1000);
  psql(`insert into "Shift"(id,"companyId","staffUserId",source,date,"startTime","endTime",status,"createdVia","updatedAt") values('${newId()}','${cid}','${sid}','INHOUSE','${D}'::date+5,'10:00','12:00','CONFIRMED','ASSIGN',now())`);
  await openRecruitmentDay(staff, rec);
  const recRow = staff.locator(`[data-testid="recruitment-${rec}"]`);
  if (!(await recRow.getByRole("button", { name: "応募する" }).count())) await recRow.locator("button").first().click();
  await recRow.getByRole("button", { name: "応募する" }).click();
  await staff.locator("div.fixed.inset-0.z-40").getByRole("button", { name: "応募する" }).click();
  await staff.getByText("同じ時間に、ほかのシフトが入っています。").waitFor();
  log("同じ時間のシフトがある募集には応募できない", psql(`select count(*) from "RecruitmentEntry" where "publicRecruitmentId"='${rec}'`) === "0");

  // 販促品
  const item = newId();
  psql(`insert into "PromoItem"(id,"companyId","imageUrl",name,"pointsCost",stock) values('${item}','${cid}','https://example.com/x.png','キャップ',10,5)`);
  psql(`insert into "PromoRedemption"(id,"promoItemId","staffUserId","pointsSpent") values('${newId()}','${item}','${sid}',10)`);
  await admin.goto(U + "/company");
  await admin.locator("[data-dashboard-tabs]").getByText("販促品", { exact: true }).click();
  await admin.getByRole("button", { name: "編集" }).first().click();
  await admin.getByPlaceholder("例：500").fill("-10");
  log("マイナスのポイントは保存できない", await admin.getByRole("button", { name: "保存する" }).isDisabled());
  await admin.getByText("この販促品を削除する").click();
  await admin.getByRole("button", { name: "削除する", exact: true }).click();
  await admin.getByText("まだ送っていない注文があるので").waitFor();
  log("送っていない注文がある販促品は消せない", psql(`select count(*) from "PromoRedemption" where "promoItemId"='${item}'`) === "1");
  psql(`update "PromoRedemption" set status='SHIPPED' where "promoItemId"='${item}'`);
  await admin.getByText("この販促品を削除する").click();
  await admin.getByRole("button", { name: "削除する", exact: true }).click();
  await admin.waitForTimeout(1500);
  log("発送済みなら消せる", psql(`select count(*) from "PromoItem" where id='${item}'`) === "0");
} catch (e) {
  log(`途中で止まりました ${e}`, false);
} finally {
  await browser.close();
}
