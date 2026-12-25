import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 業務報告の差し戻しのやりとり：
// ・会社が差し戻す → スタッフが出し直す → 会社が内容を直す（キャディ→作業）→ スタッフが確認、が起きた順に残る
// ・会社の修正は「業務内容：キャディ → 作業」のように何をどう変えたかが書かれる
// ・会社の業務報告の詳細で、▽「差し戻しのやりとり」を開くとチャットのように見える

function log(label, ok, detail) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || detail === undefined ? "" : ` → ${detail}`}`);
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
const staff = await (await browser.newContext()).newPage();
admin.on("dialog", (d) => d.accept());
staff.on("dialog", (d) => d.accept());
const suffix = Date.now();

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "やりとり管理者");
  await admin.fill("#email", `thread-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", `やりとり確認株式会社${suffix}`);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='やりとり確認株式会社${suffix}';`);

  await admin.click("text=スタッフ名簿");
  await admin.click("text=＋スタッフを追加");
  await admin.click("text=本アカウントを招待");
  await admin.getByRole("button", { name: "招待URLを発行する" }).click();
  await admin.waitForSelector("input[readonly]");
  const inviteUrl = await admin.locator("input[readonly]").inputValue();
  await staff.goto(inviteUrl);
  await staff.click("text=アカウントを作成して参加する");
  await fillPersonName(staff, "やりとり太郎");
  await staff.fill("#email", `thread-staff-${suffix}@example.com`);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(400);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(/\/invite\//);
  await staff.click("text=参加する");
  await staff.waitForURL("http://localhost:3000/staff");
  const staffUserId = psql(`select id from "User" where email='thread-staff-${suffix}@example.com';`);

  // 業務内容「キャディ」の勤務と、出された業務報告（9:00〜17:00）
  const shiftId = psql(
    `insert into "Shift" (id, "companyId", "staffUserId", source, "taskName", date, "startTime", "endTime", "isAllDay", "isUndecided", status, "createdVia", "createdAt", "updatedAt") values (gen_random_uuid()::text, '${companyId}', '${staffUserId}', 'INHOUSE', 'キャディ', current_date, '09:00', '17:00', false, false, 'CONFIRMED', 'ASSIGN', now(), now()) returning id;`,
  );
  const reportId = psql(
    `insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "approvalStatus", "clockIn", "clockOut", "breakMinutes", "computedMinutes", "submittedAt", "createdAt", "updatedAt") values (gen_random_uuid()::text, '${shiftId}', '${staffUserId}', 'WORKED', 'PENDING', current_date + interval '0 hour', current_date + interval '8 hour', 0, 480, now(), now(), now()) returning id;`,
  );
  // 作業も業務内容の候補にある
  psql(`insert into "StaffTaskRate" (id, "companyId", "staffUserId", "taskName") values (gen_random_uuid()::text, '${companyId}', '${staffUserId}', '作業') on conflict do nothing;`);

  // 1. 会社が差し戻す
  await admin.goto("http://localhost:3000/company/settings?tab=workreports");
  await admin.getByRole("button", { name: "スタッフに直してもらう" }).click();
  await admin.locator("textarea").last().fill("休憩を入れてください");
  await admin.getByRole("button", { name: "スタッフに戻す" }).click();
  await admin.waitForTimeout(1200);
  const msgs = () => psql(`select string_agg(author||':'||kind, ',' order by "createdAt") from "WorkReportMessage" where "workReportId"='${reportId}';`);
  log("差し戻すと、会社の差し戻しが残る", msgs() === "COMPANY:REJECT", msgs());

  // 2. スタッフが休憩を入れて出し直す
  await staff.goto("http://localhost:3000/staff/timecard");
  await staff.getByText("差し戻し理由：休憩を入れてください").waitFor();
  await staff.locator("label", { hasText: "休憩（分）" }).first().locator("input").fill("60").catch(() => {});
  await staff.getByPlaceholder("コメント（任意）").first().fill("休憩を入れました");
  await staff.getByRole("button", { name: /業務報告を提出する|修正して提出する/ }).first().click();
  await staff.waitForTimeout(1500);
  log("出し直すと、スタッフの出し直しが残る", msgs() === "COMPANY:REJECT,STAFF:RESUBMIT", msgs());
  const resubmit = psql(`select body from "WorkReportMessage" where "workReportId"='${reportId}' and kind='RESUBMIT';`);
  log("出し直しにコメントが入る", resubmit.includes("コメント：休憩を入れました"), resubmit);

  // 3. 会社が業務内容をキャディ→作業に直して確認してもらう
  await admin.goto("http://localhost:3000/company/settings?tab=workreports");
  await admin.getByRole("button", { name: "内容を直す" }).click();
  const popup = admin.locator("div.fixed.inset-0.z-40").last();
  const taskSelect = popup.getByTestId("correction-task-name");
  await taskSelect.waitFor();
  await taskSelect.selectOption("__new__").catch(async () => {
    const values = await taskSelect.locator("option").evaluateAll((os) => os.map((o) => o.value));
    await taskSelect.selectOption(values[values.length - 1]);
  });
  await popup.getByTestId("correction-task-name-input").fill("作業");
  await popup.getByRole("button", { name: "保存" }).click();
  await admin.waitForTimeout(1500);
  const correct = psql(`select body from "WorkReportMessage" where "workReportId"='${reportId}' and kind='CORRECT';`);
  log("会社の修正に「業務内容：キャディ → 作業」と書かれる", correct.includes("業務内容：キャディ → 作業"), correct);

  // 4. スタッフが確認
  await staff.goto("http://localhost:3000/staff/timecard");
  await staff.getByRole("button", { name: "これで合っています" }).click();
  await staff.waitForTimeout(1500);
  log("やりとりが起きた順に残る", msgs() === "COMPANY:REJECT,STAFF:RESUBMIT,COMPANY:CORRECT,STAFF:CONFIRM", msgs());

  // 機能を入れる前の差し戻し（取り込んだもの）は、承認済みになった後はいつ・誰がを出さない
  psql(`insert into "WorkReportMessage" (id, "workReportId", author, kind, body, "userId", "createdAt") values ('wrm_rej_${reportId}', '${reportId}', 'COMPANY', 'REJECT', '以前の理由', '${staffUserId}', now() - interval '1 day');`);

  // 5. 会社の業務報告の詳細で、▽を開くとチャットのように見える
  await admin.goto("http://localhost:3000/company/roster");
  await admin.locator("tbody tr", { hasText: "やりとり太郎" }).click();
  await admin.getByRole("button", { name: "稼働履歴" }).click().catch(() => {});
  await admin.getByText("キャディ", { exact: false }).first().waitFor({ timeout: 10000 }).catch(() => {});
  const historyRow = admin.locator("[data-testid=work-history-row], li, tr").filter({ hasText: /作業|キャディ/ }).first();
  await historyRow.click();
  const thread = admin.getByTestId("work-report-thread");
  await thread.waitFor({ timeout: 15000 });
  log("最初は畳まれている（▽差し戻しのやりとり（5件））", (await thread.innerText()).includes("▽ 差し戻しのやりとり（5件）"), await thread.innerText());
  await thread.getByRole("button").click();
  const text = (await thread.innerText()).replace(/\s+/g, "");
  log(
    "開くと差し戻しの理由・出し直し・直した内容・確認が並ぶ",
    text.includes("休憩を入れてください") && text.includes("休憩を入れました") && text.includes("業務内容：キャディ→作業") && text.includes("これで合っています"),
    text,
  );
  log("以前の差し戻しは「以前の差し戻し（日時の記録なし）」で、書いた人の名前を出さない", text.includes("以前の差し戻し（日時の記録なし）") && !text.includes("会社（やりとり太郎）"), text);
  log("会社の発言は右、スタッフの発言は左", (await thread.locator("li[data-author=COMPANY].items-end").count()) === 3 && (await thread.locator("li[data-author=STAFF].items-start").count()) === 2);

  console.log(process.exitCode ? "WORKREPORT THREAD SMOKE TEST HAD FAILURES" : "WORKREPORT THREAD SMOKE TEST PASSED");
} catch (err) {
  console.error("WORKREPORT THREAD SMOKE TEST FAILED", err);
  await admin.screenshot({ path: "/tmp/smoke-thread-admin.png" });
  await staff.screenshot({ path: "/tmp/smoke-thread-staff.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
}
