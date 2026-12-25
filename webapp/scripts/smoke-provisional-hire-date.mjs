// 有給の入社日：雇用契約書の開始日が「仮」で入り、直せる。
// すでに契約書がある人の分は、毎朝の処理で入る
import { chromium } from "playwright-core";
import { execFileSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

const U = "http://localhost:3000";
const log = (label, ok) => {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}`);
  if (!ok) process.exitCode = 1;
};
const run = (sql) =>
  execFileSync("psql", ["-h", "localhost", "-U", "postgres", "-d", "teera", "-t", "-A", "-v", "ON_ERROR_STOP=1", "-q", "-c", sql], {
    env: { ...process.env, PGPASSWORD: "postgres" },
  }).toString().trim();
const newId = () => "ph" + Math.random().toString(36).slice(2);
const x = Date.now();
const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const admin = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
admin.setDefaultTimeout(15000);

try {
  await admin.goto(U + "/register");
  await fillPersonName(admin, "入社日担当");
  await admin.fill("#email", `ph-a${x}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(500);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL(U + "/register/company");
  await admin.fill("#name", `入社日会社${x}`);
  await admin.click("button[type=submit]");
  await admin.waitForURL(U + "/company");
  const cid = run(`select id from "Company" where name='入社日会社${x}'`);

  // from/to は今日からの月数（to が null なら期間の定めなし）
  const person = (name, contracts, extra = {}) => {
    const id = newId();
    const mid = newId();
    run(`insert into "User"(id,email,name,"isProxy","updatedAt") values('${id}','${id}@proxy.teera.internal','${name}',true,now())`);
    run(`insert into "CompanyMembership"(id,"userId","companyId",role,"hireDate") values('${mid}','${id}','${cid}','STAFF',${extra.hire ? `'${extra.hire}'` : "null"})`);
    for (const c of contracts) {
      const t = newId();
      run(`insert into "ContractTemplate"(id,"companyId",title,"employmentType","jobDescription","wageType","wageAmount","contractStartDate","updatedAt") values('${t}','${cid}','${name}','${c.type ?? "PART_TIME"}','倉庫','HOURLY',1200,'2020-01-01',now())`);
      run(`insert into "StaffContract"(id,"templateId","staffUserId","wageAmountSnapshot","contractStartDate","contractEndDate",status,"consentedAt","updatedAt") values('${newId()}','${t}','${id}',1200,${day(c.from)},${c.to === undefined ? "null" : `${day(c.to)} - 1`},'${c.status ?? "ACTIVE"}',${c.unsigned ? "null" : "now()"},now())`);
    }
    if (extra.skip) run(`insert into "PaidLeaveEvent"(id,"membershipId",type,days,"balanceAfter","createdByUserId") values('${newId()}','${mid}','SKIP',0,0,'${id}')`);
    return { id, mid };
  };
  const day = (m) => `(current_date + make_interval(months => ${m}))::date`;
  const p = {
    新人: person("新人", [{ from: -2 }]),
    更新: person("更新", [{ from: -30, to: -18, status: "ENDED" }, { from: -18, to: -6, status: "ENDED" }, { from: -6 }]),
    再入社: person("再入社", [{ from: -40, to: -28, status: "ENDED" }, { from: -3 }]),
    委託: person("委託", [{ from: -5, type: "CONTRACTOR" }]),
    未署名: person("未署名", [{ from: -1, status: "PENDING_CONSENT", unsigned: true }]),
    退職: person("退職", [{ from: -20, to: -2, status: "ENDED" }]),
    入力済み: person("入力済み", [{ from: -2 }], { hire: "2019-04-01" }),
    見送り: person("見送り", [{ from: -10 }], { skip: true }),
  };
  const cron = await fetch(`${U}/api/cron/notifications?job=shift-request-digest`, {
    headers: { authorization: `Bearer ${process.env.CRON_SECRET ?? "local-dev-cron-secret-not-for-production"}` },
  });
  log("毎朝の処理が動く", cron.ok);

  const row = (who) => run(`select coalesce("hireDate"::text,'-')||' '||"hireDateProvisional"||' '||coalesce("nextPaidLeaveGrantDate"::text,'-') from "CompanyMembership" where id='${p[who].mid}'`);
  const d = (m) => run(`select ${day(m)}::text`);
  const nextOf = (m, add) => run(`select (${day(m)} + make_interval(months => ${add}))::date::text`);
  log("契約書の開始日が仮の入社日になり、付与予定は6か月後", row("新人") === `${d(-2)} true ${nextOf(-2, 6)}`);
  log("更新している人は最初の契約の日。過ぎた付与日ではなく次の付与日が入る", row("更新") === `${d(-30)} true ${nextOf(-30, 30) >= d(0) ? nextOf(-30, 30) : nextOf(-30, 42)}`);
  log("間があいた再入社は、今の契約の日", row("再入社") === `${d(-3)} true ${nextOf(-3, 6)}`);
  log("業務委託・未署名・退職した人には入れない", ["委託", "未署名", "退職"].every((w) => row(w) === "- false -"));
  log("会社が入力した入社日は変えない", row("入力済み") === "2019-04-01 false -");
  log("付与を見送った人の予定日は、勝手に入れ直さない", row("見送り") === `${d(-10)} true -`);

  // 画面：仮と分かり、直すと仮が外れる
  const card = admin.getByTestId("paid-leave-card");
  const open = async (id) => {
    await admin.goto(`${U}/company/roster?staff=${id}&tab=contracts`);
    await card.waitFor();
    const head = card.getByRole("button", { name: /有給休暇/ }).first();
    if ((await head.getAttribute("aria-expanded")) === "false") await head.click();
  };
  await open(p.更新.id);
  const text = await card.innerText();
  log("スタッフ詳細に「入社日（仮）」と説明が出る", text.includes("入社日（仮）") && text.includes("契約書の開始日です"));
  await card.scrollIntoViewIfNeeded();
  if (process.env.SHOTS) await card.screenshot({ path: `${process.env.SHOTS}/hire-provisional.png` });
  await card.getByRole("button", { name: "入社日を変更" }).click();
  const fixed = d(-33);
  await card.getByLabel("入社日", { exact: true }).fill(fixed);
  await card.getByRole("button", { name: "保存" }).click();
  await card.getByTestId("hire-date-provisional").waitFor({ state: "detached" });
  await admin.waitForTimeout(800);
  log("直すと「仮」が外れ、付与予定も次の付与日に計算し直す", row("更新") === `${fixed} false ${nextOf(-33, 42)}` && !(await card.innerText()).includes("（仮）"));
  await open(p.新人.id);
  await card.getByRole("button", { name: "入社日を変更" }).click();
  await card.getByRole("button", { name: "保存" }).click();
  await admin.waitForTimeout(1200);
  log("合っている時は、そのまま保存すれば確定する", row("新人") === `${d(-2)} false ${nextOf(-2, 6)}`);

  // ホームの「有給付与予定」：仮の人は、契約が終わっていたら知らせない
  run(`update "CompanyMembership" set "nextPaidLeaveGrantDate"=current_date+3 where id in ('${p.再入社.mid}','${p.退職.mid}')`);
  run(`update "CompanyMembership" set "hireDateProvisional"=true where id='${p.退職.mid}'`);
  await admin.goto(U + "/company");
  await admin.getByText("有給付与予定").first().click();
  await admin.getByText("再入社").first().waitFor();
  const home = await admin.locator("body").innerText();
  log("ホームの付与予定に、在籍中の人は出て、契約が終わった人は出ない", home.includes("再入社") && !home.includes("退職"));
} catch (err) {
  console.error("PROVISIONAL HIRE DATE SMOKE FAILED", err);
  process.exitCode = 1;
} finally {
  await browser.close();
}
