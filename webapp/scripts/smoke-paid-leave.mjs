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

const adminEmail = `pl-admin-${Date.now()}@example.com`;
const staffEmail = `pl-staff-${Date.now()}@example.com`;
const today = new Date().toISOString().slice(0, 10);
const thisMonth = today.slice(0, 7);
const nextMonthDate = new Date(`${today}T00:00:00.000Z`);
nextMonthDate.setUTCMonth(nextMonthDate.getUTCMonth() + 1);
const nextMonth = nextMonthDate.toISOString().slice(0, 7);

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "有給管理者");
  await admin.fill("#email", adminEmail);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", "有給テスト株式会社");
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
  await fillPersonName(staff, "有給スタッフ");
  await staff.fill("#email", staffEmail);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(400);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(new RegExp("/invite/"));
  await staff.click("text=参加する");
  await staff.waitForURL("http://localhost:3000/staff");

  const staffUserId = psql(`select id from "User" where email='${staffEmail}';`);

  // 有給休暇の欄は、ふだんは1行にたたんでいる（次の付与日が近い時は開いている）。閉じていたら開く
  const card = () => admin.getByTestId("paid-leave-card");
  const openPaidLeave = async () => {
    const head = card().getByRole("button", { name: /有給休暇/ }).first();
    if ((await head.getAttribute("aria-expanded")) === "false") await head.click();
    await admin.waitForTimeout(200);
  };

  // 有給休暇の管理UIは独立タブではなく「契約書管理」タブの中に統合されている
  await admin.goto(`http://localhost:3000/company/roster?staff=${staffUserId}`);
  await admin.click("text=契約書管理");
  await admin.waitForTimeout(300);
  log(
    "契約が無い人は有給休暇の欄が1行にたたまれて出る（残0日・次回付与 未設定）",
    (await card().getByRole("button", { name: /有給休暇/ }).first().getAttribute("aria-expanded")) === "false" &&
      (await card().innerText()).includes("残0日・次回付与 未設定") &&
      (await admin.locator("input[type=date]").count()) === 0,
  );
  await card().screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/paid-leave-collapsed.png" });
  await openPaidLeave();

  // 入社日を設定すると、次回付与予定日が「入社から6ヶ月後」に自動セットされる
  // （まだ一度も付与していないため）
  await admin.locator('input[type=date]').first().fill("2020-04-01");
  await admin.getByRole("button", { name: "保存" }).first().click();
  await admin.waitForTimeout(400);
  await admin.reload();
  await admin.click("text=契約書管理");
  await admin.waitForTimeout(300);
  await openPaidLeave();
  const hireDateAfterReload = await admin.getByTestId("hire-date-display").textContent();
  log("入社日が保存され、文字で表示される（入力欄は出ない）", hireDateAfterReload === "2020-04-01" && (await card().locator('input[type=date]').count()) === 0);
  await card().screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/paid-leave-open.png" });
  let body = await admin.textContent("body");
  log("次回付与予定日が入社から6ヶ月後に自動セットされる", body.includes("次回付与予定日: 2020-10-01"));

  // 付与する: 次回付与予定日欄には「前回の予定日の1年後」が自動提案される
  // （手動で毎回計算しなくていいように）。日数だけ入力してそのまま付与。
  await admin.getByRole("button", { name: "＋付与する" }).click();
  const suggestedNextDate = await admin.locator('input[type=date]').last().inputValue();
  log("付与ダイアログに今回の予定日が出る", (await admin.getByTestId("grant-current-scheduled").textContent()).includes("2020-10-01"));
  log("付与ダイアログの日付欄が「その次の付与予定日」と分かる", await admin.getByText("その次の付与予定日（自動で提案・変更可）").isVisible());
  await admin.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/paid-leave-grant-dialog.png" });
  log("次回付与予定日が自動提案される（前回予定日の1年後）", suggestedNextDate === "2021-10-01");
  await admin.locator('input[type=number]').first().fill("10");
  await admin.getByRole("button", { name: "付与する", exact: true }).click();
  await admin.waitForTimeout(500);

  body = await admin.textContent("body");
  log("付与後、残日数が10日になる", body.includes("残日数: 10日"));
  log("次回付与予定日が自動提案どおり更新される", body.includes("次回付与予定日: 2021-10-01"));

  await admin.getByRole("button", { name: /付与・使用履歴/ }).click();
  body = await admin.textContent("body");
  log("付与履歴に記録される", /付与 \+10日/.test(body));

  // 給与計算画面（今月分）で残日数が見える
  await admin.goto(`http://localhost:3000/company/payroll?month=${thisMonth}&staff=${staffUserId}`);
  body = await admin.textContent("body");
  log("給与計算画面（今月）に残日数10日が表示される", body.includes("残日数: 10日"));
  log("年間付与日数の編集欄は表示されない（廃止済み）", !body.includes("年間付与日数"));

  // 使用日数を3日に変更して保存
  const paidLeaveSection = admin.locator("section", { hasText: "有給休暇" });
  await paidLeaveSection.locator("input[type=number]").first().fill("3");
  await paidLeaveSection.getByRole("button", { name: "保存" }).click();
  await admin.waitForTimeout(500);

  // 翌月分の給与計算画面でも残日数が繰り越されている（7日）ことを確認
  // — 従来は月ごとに独立フィールドでリセットされていたのが直った点
  await admin.goto(`http://localhost:3000/company/payroll?month=${nextMonth}&staff=${staffUserId}`);
  body = await admin.textContent("body");
  log("翌月の給与計算画面でも残日数が繰り越される（7日）", body.includes("残日数: 7日"));

  // スタッフ詳細（契約書管理タブ）でも使用履歴が記録される
  await admin.goto(`http://localhost:3000/company/roster?staff=${staffUserId}`);
  await admin.click("text=契約書管理");
  await admin.waitForTimeout(300);
  await openPaidLeave();
  body = await admin.textContent("body");
  log("スタッフ詳細でも残日数7日に反映される", body.includes("残日数: 7日"));
  await admin.getByRole("button", { name: /付与・使用履歴/ }).click();
  body = await admin.textContent("body");
  log("使用履歴が記録される", /使用 -3日/.test(body));

  // 残日数の訂正（付与・使用の間違いを直す専用の経路。「＋付与する」は
  // 正の日数しか受け付けないため、これが唯一の減算・訂正手段）
  await admin.getByRole("button", { name: "残日数を訂正する" }).click();
  const correctModal = admin.locator("div.fixed.inset-0.z-30").last();
  log("訂正は最初から「減らす」が選ばれている", (await correctModal.getByRole("radio", { name: "減らす" }).getAttribute("aria-checked")) === "true");
  await correctModal.locator('input[type=number]').fill("1");
  log("訂正後の残日数が先に見える（7日→6日）", (await correctModal.getByTestId("adjust-preview").textContent()).includes("7日 → 6日"));
  await admin.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/paid-leave-adjust.png" });
  await correctModal.locator('input[type=text]').fill("テスト訂正");
  await admin.getByRole("button", { name: "訂正する", exact: true }).click();
  await admin.waitForTimeout(500);
  body = await admin.textContent("body");
  log("訂正後、残日数が1日減る（7日→6日）", body.includes("残日数: 6日"));
  // 履歴パネルは前の確認（line 119）で既に開いたままなので再クリックしない
  // （もう一度押すと閉じてしまう）。
  log("訂正履歴が記録される（メモつき）", /訂正 -1日/.test(body) && body.includes("テスト訂正"));

  // 入社日を変更しても、既に付与履歴があるスタッフの次回予定日は自動では
  // 書き換わらない（誤って既存スケジュールを壊さないため）
  await admin.getByRole("button", { name: "入社日を変更" }).click();
  await admin.getByLabel("入社日", { exact: true }).fill("2020-05-01");
  await admin.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/paid-leave-hire-edit.png" });
  await admin.getByRole("button", { name: "保存" }).first().click();
  await admin.waitForTimeout(400);
  body = await admin.textContent("body");
  log("付与済みスタッフの入社日を変更しても次回予定日は変わらない", body.includes("次回付与予定日: 2021-10-01"));

  // ダッシュボードの「有給付与」アラート: 次回付与予定日（2021-10-01）は
  // とっくに過ぎているが、契約満了と違って自動では消えず一覧に残り続ける
  await admin.goto("http://localhost:3000/company");
  body = await admin.textContent("body");
  log("ダッシュボードの有給付与予定件数が1件になる", /有給付与予定[\s\S]{0,20}1\s*件/.test(body));

  await admin.getByText("有給付与予定", { exact: true }).click();
  body = await admin.textContent("body");
  log("有給付与ポップアップに対象スタッフが表示される", body.includes("有給スタッフ") && body.includes("付与予定 2021/10/01"));
  log("予定日を過ぎていると「過ぎています」と出る", (await admin.getByTestId("paid-leave-grant-row").innerText()).includes("過ぎています"));
  await admin.setViewportSize({ width: 390, height: 844 });
  await admin.waitForTimeout(300);
  await admin.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/paid-leave-grant-popup.png" });
  await admin.setViewportSize({ width: 1280, height: 720 });

  // 「付与しない」を押すと一覧から消え、次回予定日はクリアされる（自動での
  // 1年後再表示はしない — 見送る時点で退職・契約終了・対象外などの理由が
  // ほとんどで、必要なら管理者が改めて手動で次回予定日を設定し直す）
  await admin.getByRole("button", { name: "付与しない" }).click();
  await admin.waitForTimeout(500);
  body = await admin.textContent("body");
  log("「付与しない」を押すとポップアップから消える", body.includes("付与予定のスタッフはいません"));

  await admin.reload();
  body = await admin.textContent("body");
  log("見送り後はダッシュボードの件数が0件になる", /有給付与予定[\s\S]{0,20}0\s*件/.test(body));

  await admin.goto(`http://localhost:3000/company/roster?staff=${staffUserId}`);
  await admin.click("text=契約書管理");
  await admin.waitForTimeout(300);
  await openPaidLeave();
  body = await admin.textContent("body");
  log("見送り後は保存した予定日が消え、入社日から計算した日が出る", body.includes("次回付与予定日: 2027-11-01") && !body.includes("入社日から計算"));
  await admin.getByRole("button", { name: /付与・使用履歴/ }).click();
  body = await admin.textContent("body");
  log("見送り履歴が記録される", /見送り/.test(body));

  // 法定の目安：入社から1年6か月の付与が10日後・この1年に約180日（1日5時間）働いた人 → 週4日以下の表で8日
  const companyId = psql(`select "companyId" from "CompanyMembership" where "userId"='${staffUserId}';`);
  const pUser = psql(`insert into "User" (id, email, name, "updatedAt") values (gen_random_uuid()::text, 'pl-part-${Date.now()}@example.com', '法定パート', now()) returning id;`).split("\n")[0];
  psql(
    `insert into "CompanyMembership" (id, "userId", "companyId", role, "hireDate") values (gen_random_uuid()::text, '${pUser}', '${companyId}', 'STAFF', (current_date + interval '10 days' - interval '18 months')::date);`,
  );
  psql(
    `with d as (select (current_date + interval '10 days' - interval '12 months')::date + (i * 2) as day from generate_series(0, 179) i), s as (insert into "Shift" (id, "companyId", "staffUserId", source, "taskName", date, "startTime", "endTime", "isAllDay", "isUndecided", status, "createdVia", "createdAt", "updatedAt") select gen_random_uuid()::text, '${companyId}', '${pUser}', 'INHOUSE', 'キャディ', day, '08:00', '13:00', false, false, 'CONFIRMED', 'ASSIGN', now(), now() from d where day < current_date returning id) insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "approvalStatus", "computedMinutes", "submittedAt", "createdAt", "updatedAt") select gen_random_uuid()::text, id, '${pUser}', 'WORKED', 'APPROVED', 300, now(), now(), now() from s;`,
  );
  const workedDays = Number(psql(`select count(*) from "Shift" where "staffUserId"='${pUser}';`));
  await admin.goto(`http://localhost:3000/company/roster?staff=${pUser}`);
  await admin.click("text=契約書管理");
  await admin.waitForTimeout(300);
  await openPaidLeave();
  const expectedGrant = psql(`select to_char((current_date + interval '10 days')::date, 'YYYY-MM-DD');`);
  log("予定日を保存していない人は、入社日から計算した次回付与日が出る", (await admin.getByTestId("paid-leave-next-date").innerText()).trim() === `次回付与予定日: ${expectedGrant}`);
  // スマホ幅でも「＋付与する」が1行のまま（次回付与予定日の行に押されて折り返さない）
  await admin.setViewportSize({ width: 390, height: 844 });
  await admin.getByTestId("paid-leave-next-date").scrollIntoViewIfNeeded();
  await admin.waitForTimeout(300);
  const grantBtnBox = await admin.getByRole("button", { name: "＋付与する" }).boundingBox();
  log("スマホ幅でも「＋付与する」が1行で出る", grantBtnBox && grantBtnBox.height < 36);
  await admin.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/paid-leave-card-mobile.png` : "/tmp/paid-leave-card-mobile.png" });
  await admin.setViewportSize({ width: 1280, height: 720 });
  await admin.getByRole("button", { name: "＋付与する" }).click();
  const hint = await admin.getByTestId("paid-leave-statutory").innerText();
  log(
    "付与ダイアログには法定の目安と「勤続1年6か月・週4日」だけが出る（勤務日数などは出さない）",
    hint.includes("法定の目安：8日") && hint.includes("勤続1年6か月・週4日") && !hint.includes("勤務") && !hint.includes("記録がある期間だけ"),
  );
  // 「i」に付与日数の表（週5日以上〜週1日）が全部出る
  await admin.setViewportSize({ width: 390, height: 844 });
  await admin.getByTestId("paid-leave-statutory").getByRole("button", { name: "説明を見る" }).click();
  const table = admin.getByTestId("paid-leave-proportional-table");
  const detail = await admin.getByTestId("paid-leave-statutory-detail").innerText();
  log(
    "「i」の中に、この人の勤務日数と段（週4日）が出る",
    detail.includes(`勤務 ${workedDays}日`) && detail.includes("週4日の段") && !detail.includes("1年にすると") && !detail.includes("記録がある期間だけ"),
  );
  log(
    "「i」に付与日数の表（勤続7段×週5日以上〜週1日）が出て、スマホでもはみ出さない",
    (await table.locator("tbody tr").count()) === 7 &&
      (await table.locator("thead th").count()) === 6 &&
      (await table.locator("thead").innerText()).includes("週5日〜") &&
      (await table.locator("tbody tr").nth(6).innerText()).includes("20日") &&
      (await table.locator("thead").innerText()).includes("73〜120") &&
      (await table.evaluate((t) => t.scrollWidth <= t.parentElement.clientWidth)),
  );
  await admin.waitForTimeout(400);
  await admin.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/paid-leave-table.png` : "/tmp/paid-leave-table.png" });
  await admin.mouse.click(5, 5);
  await table.waitFor({ state: "detached" });
  await admin.setViewportSize({ width: 1280, height: 720 });
  log("付与日数に法定の目安が最初から入る", (await admin.locator('input[type=number]').first().inputValue()) === "8");
  const nextAfter = psql(`select to_char((current_date + interval '10 days' + interval '12 months')::date, 'YYYY-MM-DD');`);
  log("その次の付与予定日も入社日から計算した日が入る", (await admin.locator('input[type=date]').last().inputValue()) === nextAfter);
  await admin.waitForTimeout(500);
  await admin.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/paid-leave-statutory.png` : "/tmp/paid-leave-statutory.png" });
  // ✕で消して入れ直せる
  await admin.getByTestId("grant-days-clear").click();
  log(
    "付与日数の✕で空になり、そのまま入力できる（空の時は✕が消える）",
    (await admin.getByTestId("grant-days").inputValue()) === "" &&
      (await admin.evaluate(() => document.activeElement?.getAttribute("data-testid"))) === "grant-days" &&
      (await admin.getByTestId("grant-days-clear").count()) === 0,
  );
  await admin.keyboard.type("8");
  log("その次の付与予定日の欄にも✕がある", (await admin.getByTestId("grant-next-date-clear").count()) === 1);
  await admin.getByRole("button", { name: "付与する", exact: true }).click();
  await admin.waitForTimeout(800);
  body = await admin.textContent("body");
  log("目安のまま付与すると残8日・次回は1年後になる", body.includes("残日数: 8日") && body.includes(`次回付与予定日: ${nextAfter}`));

  // 業務委託の契約だけで、有給の記録が無い人には有給休暇の欄を出さない
  const cUser = psql(`insert into "User" (id, email, name, "updatedAt") values (gen_random_uuid()::text, 'pl-contractor-${Date.now()}@example.com', '委託のみ', now()) returning id;`).split("\n")[0];
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role) values (gen_random_uuid()::text, '${cUser}', '${companyId}', 'STAFF');`);
  const tpl = psql(
    `insert into "ContractTemplate" (id, "companyId", title, "employmentType", "workplaceType", "jobDescription", "scheduleType", "wageType", "wageAmount", "contractPeriodType", "contractStartDate", status, "updatedAt") values (gen_random_uuid()::text, '${companyId}', '業務委託契約', 'CONTRACTOR', 'INHOUSE', 'キャディ', 'SHIFT', 'DAILY', 11000, 'INDEFINITE', '2026-01-01', 'LOCKED', now()) returning id;`,
  ).split("\n")[0];
  const cContract = psql(
    `insert into "StaffContract" (id, "templateId", "staffUserId", "wageAmountSnapshot", "contractStartDate", status, "consentedAt", "updatedAt") values (gen_random_uuid()::text, '${tpl}', '${cUser}', 11000, '2026-01-01', 'ACTIVE', now(), now()) returning id;`,
  ).split("\n")[0];
  psql(`insert into "StaffContractWageVersion" (id, "staffContractId", "wageAmount", "effectiveFrom") values (gen_random_uuid()::text, '${cContract}', 11000, '2026-01-01');`);
  await admin.goto(`http://localhost:3000/company/roster?staff=${cUser}`);
  await admin.click("text=契約書管理");
  await admin.getByText("業務委託").first().waitFor();
  log("業務委託の契約だけの人には有給休暇の欄が出ない", (await card().count()) === 0);
  await admin.screenshot({ path: "/tmp/claude-0/-home-user-TeeRA/080a6f73-edd8-511c-aeae-9c93d46ffc7b/scratchpad/paid-leave-contractor.png", fullPage: true });

  console.log(process.exitCode ? "PAID LEAVE SMOKE TEST FAILED" : "PAID LEAVE SMOKE TEST PASSED");
} catch (err) {
  console.error("PAID LEAVE SMOKE TEST FAILED", err);
  process.exitCode = 1;
} finally {
  await browser.close();
}
