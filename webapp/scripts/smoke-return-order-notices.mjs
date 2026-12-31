import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRecruitmentViaWizard } from "./_lib/recruitmentWizard.mjs";

// 書いた・決めたことが相手に届く。
// ・業務報告を差し戻した／直して確認をお願いしたら、本人に届く（プッシュが届かない人にはメール）
// ・依頼主がオーダーを出したら、取引のある派遣会社だけに届く
// ・出勤前のお知らせメールに「スタッフへの備考」が載る（前に書いた社内メモは載らない）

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
const serverLog = () => readFileSync("/tmp/nextdev.log", "utf8");
async function logSince(start, ...words) {
  for (let i = 0; i < 40; i++) {
    const text = serverLog().slice(start);
    if (words.every((w) => text.includes(w))) return text;
    await new Promise((r) => setTimeout(r, 250));
  }
  return serverLog().slice(start);
}

const s = Date.now();
const mail = (key) => `ron-${key}-${s}@example.com`;
const user = (key, name) =>
  psql(`insert into "User" (id, email, name, "updatedAt") values (gen_random_uuid()::text, '${mail(key)}', '${name}', now()) returning id;`);
const company = (key, name) =>
  psql(`insert into "Company" (id, name, "agencyEnabled", "notificationEmail", "updatedAt") values (gen_random_uuid()::text, '${name}${s}', true, '${mail(`${key}-inbox`)}', now()) returning id;`);
const join = (userId, companyId, role) =>
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role) values (gen_random_uuid()::text, '${userId}', '${companyId}', '${role}');`);

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
async function login(key, userId, path) {
  const page = await (await browser.newContext()).newPage();
  psql(`insert into "AccountActionToken" (id, "tokenHash", kind, "userId", "redirectTo", "expiresAt", "createdAt") values ('ron-${key}-${s}', '${createHash("sha256").update(`ron-${key}-${s}`).digest("hex")}', 'MAGIC_LINK', '${userId}', '${path}', now() + interval '1 hour', now());`);
  await page.goto(`http://localhost:3000/magic-link/ron-${key}-${s}`);
  await page.waitForURL(`http://localhost:3000${path}`);
  return page;
}

try {
  const agency = company("agency", "派遣元");
  const other = company("other", "取引なし");
  const client = company("client", "依頼主");
  const agencyAdmin = user("agency", "派遣担当");
  const clientAdmin = user("client", "依頼担当");
  join(agencyAdmin, agency, "COMPANY_ADMIN");
  join(user("other", "別会社担当"), other, "COMPANY_ADMIN");
  join(clientAdmin, client, "COMPANY_ADMIN");
  psql(`insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "clientCompanyId", status, "createdAt") values (gen_random_uuid()::text, '${agency}', '${agency}', '${client}', 'ACTIVE', now());`);

  const staff = user("staff", "報告花子");
  join(staff, agency, "STAFF");
  const report = (day) => {
    const shift = psql(`insert into "Shift" (id, "companyId", "staffUserId", source, date, "startTime", "endTime", status, "createdVia", "updatedAt") values (gen_random_uuid()::text, '${agency}', '${staff}', 'INHOUSE', '${day}', '09:00', '17:00', 'CONFIRMED', 'ASSIGN', now()) returning id;`);
    psql(`insert into "WorkReport" (id, "shiftId", "staffUserId", outcome, "approvalStatus", "clockIn", "clockOut", "breakMinutes", "computedMinutes", "submittedAt", "updatedAt") values (gen_random_uuid()::text, '${shift}', '${staff}', 'WORKED', 'PENDING', '${day} 00:00', '${day} 08:00', 0, 480, now(), now());`);
  };
  const daysAgo = (n) => psql(`select to_char((now() at time zone 'Asia/Tokyo')::date - ${n}, 'YYYY-MM-DD');`);
  const label = (day) => `${Number(day.slice(5, 7))}/${Number(day.slice(8))}`;

  // 差し戻す
  const day1 = daysAgo(2);
  report(day1);
  const admin = await login("agency", agencyAdmin, "/company/settings?tab=workreports");
  let start = serverLog().length;
  await admin.getByRole("button", { name: "スタッフに直してもらう" }).first().click({ timeout: 60000 });
  await admin.locator("div.fixed.inset-0.z-40 textarea").fill("休憩が抜けています");
  await admin.getByRole("button", { name: "スタッフに戻す" }).click();
  let out = await logSince(start, "業務報告を直してください", "休憩が抜けています");
  log("直してもらう時は、直す所も一緒に本人へ届く", out.includes(`宛先=${mail("staff")}`) && out.includes(`${label(day1)}の業務報告を直して`) && out.includes("直す所：休憩が抜けています"));
  log("メールのボタンは「業務報告を開く」", out.includes("業務報告を開く"));

  // 直して確認をお願いする
  const day2 = daysAgo(1);
  report(day2);
  await admin.goto("http://localhost:3000/company/settings?tab=workreports");
  start = serverLog().length;
  await admin.getByRole("button", { name: "内容を直す" }).first().click();
  const popup = admin.locator("div.fixed.inset-0.z-40").last();
  await popup.locator("label", { hasText: "休憩" }).locator("input").fill("60");
  await popup.getByRole("button", { name: "保存" }).click();
  out = await logSince(start, "業務報告を確認してください", "合っているか確認");
  log("直して確認をお願いしたら、直した所と一緒に本人へ届く", out.includes(`宛先=${mail("staff")}`) && out.includes(`${label(day2)}の業務報告が直されました（休憩）`));
  log("「お知らせ」の一覧には増やさない", psql(`select count(*) from "StaffNotice" where "staffUserId"='${staff}';`) === "0");

  // 依頼主がオーダーを出す
  const clientPage = await login("client", clientAdmin, "/company/calendar");
  await clientPage.locator("button", { hasText: "＋" }).last().click({ timeout: 60000 });
  await clientPage.getByText("募集を作成").click();
  start = serverLog().length;
  await createRecruitmentViaWizard(clientPage, { taskName: "会場の設営" });
  out = await logSince(start, "依頼主からオーダーが届きました", "会場の設営");
  log("依頼主がオーダーを出したら、派遣会社に届く", out.includes(`宛先=${mail("agency-inbox")}`) && out.includes(`依頼主${s}`));
  log("取引の無い会社・依頼主自身には届かない", !out.includes(mail("other-inbox")) && !out.includes(mail("client-inbox")));
  // 派遣会社が自社の募集を出しても、どこにも送らない
  await admin.goto("http://localhost:3000/company/calendar");
  await admin.locator("button", { hasText: "＋" }).last().click();
  await admin.getByText("募集を作成").click();
  start = serverLog().length;
  await createRecruitmentViaWizard(admin, { taskName: "社内の募集" });
  for (let i = 0; i < 40 && psql(`select count(*) from "PublicRecruitment" where "companyId"='${agency}';`) === "0"; i++) await admin.waitForTimeout(250);
  await admin.waitForTimeout(1500);
  log("自社の募集では送らない", psql(`select count(*) from "PublicRecruitment" where "companyId"='${agency}';`) !== "0" && !serverLog().slice(start).includes("オーダーが届きました"));

  // 出勤前のお知らせ
  const at = psql(`select to_char((now() at time zone 'Asia/Tokyo') + interval '40 minutes', 'HH24:MI');`);
  const today = daysAgo(0);
  const soon = (key, forStaff, note) => {
    const id = user(key, "出勤花子");
    join(id, agency, "STAFF");
    psql(`insert into "Shift" (id, "companyId", "staffUserId", source, date, "startTime", "endTime", note, "noteForStaff", status, "createdVia", "updatedAt") values (gen_random_uuid()::text, '${agency}', '${id}', 'INHOUSE', '${today}', '${at}', '23:00', '${note}', ${forStaff}, 'CONFIRMED', 'ASSIGN', now());`);
  };
  soon("soon1", true, "黒い靴で");
  soon("soon2", false, "社内メモです");
  start = serverLog().length;
  const res = await fetch("http://localhost:3000/api/cron/notifications?job=shift-start-reminders", { headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` } });
  out = await logSince(start, mail("soon1"), mail("soon2"));
  log("出勤前のメールに、スタッフへの備考が載る", res.ok && out.includes(mail("soon1")) && out.includes("黒い靴で"));
  log("前に書いた備考（社内メモかもしれない）は載らない", out.includes(mail("soon2")) && !out.includes("社内メモです"));

  console.log(process.exitCode ? "RETURN/ORDER NOTICES SMOKE TEST HAD FAILURES" : "RETURN/ORDER NOTICES SMOKE TEST PASSED");
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
