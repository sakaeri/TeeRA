import "./_env.mjs";
import path from "node:path";
import { readdirSync } from "node:fs";
import { prisma } from "@/lib/prisma";
import { wipe, save, restore, changes } from "./_db.mjs";
import { seedCompany, seedContents, seedContractor, seedShared, wageOf, billOf, month, ymd, day } from "./_world.mjs";
import { PAGE_RULES } from "./_expected-pages.mjs";
import { collect } from "./_collect.mjs";
import { loadActions } from "./_args.mjs";

// 全部の画面を、いろいろな人で開いて、見えてはいけない文字・金額が入っていないかを見る。
// 画面に出ていなくても、ブラウザに送っているだけで見えてしまうので、画面に渡すデータごと調べる

const root = process.cwd();
await wipe();
for (const w of ["A", "B"]) {
  await seedCompany(w);
  await seedContractor(w);
}
await seedShared();
for (const w of ["A", "B"]) await seedContents(w);
await seedContents("A", { rel: "A-rel-client", staff: "A-staff2", team: "A-team2", tag: "c-", contracts: false });
// A社とB社を掛け持ちする人の、A社での分
await seedContents("A", { rel: "A-rel-empty", staff: "S-dual", team: "A-team1", tag: "d-", contracts: false });
await prisma.staffContract.create({ data: { id: "A-d-contract", templateId: "A-tpl-locked", staffUserId: "S-dual", wageAmountSnapshot: wageOf("A"), contractStartDate: new Date("2025-01-01"), consentedAt: new Date("2025-01-01"), status: "ACTIVE", wageVersions: { create: { id: "A-d-cwage", wageAmount: wageOf("A"), effectiveFrom: new Date("2025-01-01") } } } });
await save();

const A_IDS = { staff: ["A-staff1", "A-staff2", "S-dual", "A-con"], client: ["A-rel-proxy", "A-rel-client"], team: ["A-team1", "A-team2"] };
const months = [0, -1, -2, -4, -5].map(month);
const [y, m] = month(0).split("-").map(Number);
// 画面ごとの開き方。どの会社の人にも、A社のIDをURLに入れて開かせる
const VARIANTS = {
  "company": [{}, { open: "reports" }, { open: "reports", reportId: "A-rep-pending" }, { open: "unconfirmed" }, { open: "managerNotes" }, { announce: "1" }, ...A_IDS.team.map((team) => ({ team }))],
  "company/roster": [{}, ...A_IDS.staff.map((staff) => ({ staff })), ...A_IDS.client.map((client) => ({ client, clientTab: "rates" }))],
  "company/settings": [{}, { tab: "workreports" }, { tab: "templates" }, { tab: "team" }],
  "company/calendar": [{}, { date: ymd(day(5)) }, { date: ymd(day(-3)) }, ...A_IDS.client.map((rel) => ({ rel })), ...A_IDS.staff.map((staff) => ({ staff })), ...A_IDS.team.map((team) => ({ team })), { assignRequest: "A-req" }, { y, m: m === 1 ? 1 : m - 1 }],
  "company/finance": [{}, { month: months[1] }],
  "company/payroll": months.flatMap((mm) => [{ month: mm }, ...A_IDS.staff.map((staff) => ({ month: mm, staff })), ...["A-sinv-submitted", "A-sinv-approved", "A-c-sinv-submitted", "A-d-sinv-submitted"].map((staffInvoice) => ({ month: mm, staffInvoice }))]),
  "company/invoices": months.flatMap((mm) => [{ month: mm }, ...A_IDS.client.map((client) => ({ month: mm, client }))]),
  "staff": [{}, { request: "paid-leave", company: "A-co" }],
  "staff/invoices": months.map((mm) => ({ month: mm, company: "A-co" })),
  "staff/timecard": [{}, { unscheduled: "1", c: "A-co" }, { bulk: "1" }],
};
const SKIP = /^(login|magic-link|register|forgot|reset|cancel-password|confirm-email|email-actions|invite|terms|privacy|tokushoho|pdf-view)/;

const VIEWERS = {
  "B社の管理者": { userId: "B-admin", companyId: "B-co" },
  "B社のスタッフ": { userId: "B-staff1", companyId: "B-co" },
  "依頼主Cの管理者": { userId: "C-admin", companyId: "C-co" },
  "A社の別チームのマネージャー": { userId: "A-mgr2", companyId: "A-co" },
  "A社のリーダー": { userId: "A-leader1", companyId: "A-co" },
  "A社の一般スタッフ": { userId: "A-staff2", companyId: "A-co" },
  "A社の管理者": { userId: "A-admin", companyId: "A-co" },
};

const pages = readdirSync(path.join(root, "src/app"), { recursive: true }).filter((f) => f.endsWith("page.tsx")).map((f) => path.dirname(f)).filter((p) => !SKIP.test(p));
const routes = { "api/files/[id]": ["A-file", "A-file-todo", "A-c-file"], "api/note-attachments/[id]": ["att-staff", "att-rnote", "att-rnote-shared", "att-manager", "att-ann", "att-expense"].map((k) => `A-${k}`) };
const { actions, build } = loadActions(root);
const loaders = actions.filter((a) => /^(get|load|list|preview|issued)/.test(a.name) && !a.usesForm && /\/(company|staff)\//.test(a.file));
// 一式ごとに、会社で共通のもの以外の持ち主
const SAME = {
  "c-": { "A-staff1": "A-staff2", "A-team1": "A-team2", "A-rel-proxy": "A-rel-client", "A-co": "A-co", "A-co-m-A-staff1": "A-co-m-A-staff2" },
  "d-": { "A-staff1": "S-dual", "A-team1": "A-team1", "A-rel-proxy": "A-rel-empty", "A-co": "A-co", "A-co-m-A-staff1": "A-co-m-S-dual" },
};
function note(who, page, out, sp) {
  for (const [text, at] of out) {
    const kinds = [...text.matchAll(/A秘【(.*?)】/g)].map((x) => x[1]);
    if (text.includes(String(wageOf("A")))) kinds.push("給料の単価");
    if (text.includes(String(billOf("A")))) kinds.push("請求の単価");
    for (const kind of kinds) {
      const key = `${who}｜${page}｜${kind}`;
      if (!found.has(key)) found.set(key, new Set());
      found.get(key).add(`${at} ${JSON.stringify(sp)}`);
    }
  }
}
const found = new Map();
const errors = [];
let opened = 0;
let shown = 0;
for (const [who, viewer] of Object.entries(VIEWERS)) {
  globalThis.__viewer = viewer;
  for (const page of pages) {
    const { default: Page } = await import(path.join(root, "src/app", page, "page.tsx"));
    for (const sp of VARIANTS[page] ?? [{}]) {
      const out = [];
      opened++;
      try {
        await collect(await Page({ searchParams: Promise.resolve(sp), params: Promise.resolve({ companyId: "A-co", token: "x", id: "x" }) }), out, new Set(), "");
        shown++;
      } catch (e) {
        if (e.digest !== "NEXT_REDIRECT" && !/not_?found|forbidden|No record/i.test(e.message)) errors.push(`${page} ${JSON.stringify(sp)}（${who}）：${e.message.split("\n").at(-1)}`);
      }
      if ((await changes()).length) await restore();
      note(who, page, out, sp);
    }
  }
  // 押した時に読み込む画面（業務報告の詳細など）。全部の一式のIDで開く
  for (const action of loaders) {
    const fn = (await import(action.file))[action.name];
    for (let round = 0; round < 6; round++) {
      const { args } = build(action, round, () => "A");
      for (const tag of ["", "c-", "d-"]) {
        const tagged = JSON.parse(JSON.stringify(args), (_, v) => (typeof v !== "string" || !tag || !/^A-/.test(v) ? v : (SAME[tag][v] ?? v.replace("A-", `A-${tag}`))));
        const out = [];
        opened++;
        await fn(...tagged).then((r) => collect(r, out, new Set(), ""), () => {});
        if ((await changes()).length) await restore();
        note(who, action.name, out, tagged);
      }
    }
  }
  for (const [route, ids] of Object.entries(routes)) {
    const { GET } = await import(path.join(root, "src/app", route, "route.ts"));
    for (const id of ids) {
      opened++;
      const res = await GET(new Request("http://localhost/"), { params: Promise.resolve({ id }) }).catch((e) => ({ status: e.digest ? 302 : 500 }));
      if (![302, 403].includes(res.status)) found.set(`${who}｜${route}｜${id}`, new Set([`開ける（${res.status}）`]));
    }
  }
}

if (process.argv.includes("--list")) {
  for (const [k, v] of found) if (!k.startsWith("A社の管理者")) console.log(k, [...new Set([...v].map((x) => x.split(" ")[0]))].join(" / "));
}
const holes = [];
for (const [key, places] of found) {
  const [who, page, kind] = key.split("｜");
  if (who === "A社の管理者") continue;
  const bad = [...places].filter((p) => !PAGE_RULES[who]?.some((r) => r.kinds.test(kind) && (!r.pages || r.pages.test(page)) && (!r.at || r.at.test(p))));
  if (bad.length) holes.push([key, bad]);
}
// A社の管理者には、ちゃんと見えていること（見えないなら、確認の側が壊れている）
const adminKinds = new Set([...found.keys()].filter((k) => k.startsWith("A社の管理者")).map((k) => k.split("｜")[2]));
const mustSee = ["給料の単価", "請求の単価", "管理メモ", "明細のメモ", "請求書の備考", "口座", "契約書", "やること"].filter((k) => !adminKinds.has(k));
console.log(`${opened}通り開き、${shown}画面が表示されました`);
for (const [k, v] of holes) console.log(`FAIL 見えてはいけないもの：${k}　${[...v][0]}`);
for (const e of new Set(errors)) console.log(`FAIL 画面が開けません：${e}`);
for (const k of mustSee) console.log(`FAIL A社の管理者にも「${k}」が見えません（確認になっていません）`);
const failed = holes.length + errors.length + mustSee.length;
console.log(failed ? `見える範囲の確認：${failed}件の問題` : "OK   見える範囲の確認：見えてはいけないものは、1つも出ませんでした");
process.exit(failed ? 1 : 0);
