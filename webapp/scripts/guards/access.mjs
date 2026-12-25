import "./_env.mjs";
import path from "node:path";
import { wipe, save, restore, changes } from "./_db.mjs";
import { seedCompany, seedContents, seedContractor, seedShared, wageOf, billOf } from "./_world.mjs";
import { loadActions } from "./_args.mjs";
import { ALLOWED, LEADER, NO_EFFECT, OWNER } from "./_expected.mjs";

// 会社・スタッフの操作を全部、「触ってはいけない人」として呼んでみる。
// ・A社のものが変わった／A社の中身が返ってきた → 穴
// ・まず正しい人（A社の管理者・本人）で同じ操作を呼び、ちゃんと効くことも確かめる（引数が悪くて断られただけ、を見逃さない）

const root = process.cwd();
await wipe();
for (const w of ["A", "B"]) {
  await seedCompany(w);
  await seedContractor(w);
}
await seedShared();
for (const w of ["A", "B"]) await seedContents(w);
await seedContents("A", { rel: "A-rel-client", staff: "A-staff2", team: "A-team2", tag: "c-", contracts: false });
await save();

const VIEWERS = {
  "B社の管理者": { userId: "B-admin", companyId: "B-co", home: "B" },
  "B社のスタッフ": { userId: "B-staff1", companyId: "B-co", home: "B" },
  "依頼主Cの管理者": { userId: "C-admin", companyId: "C-co", home: "C" },
  "A社の一般スタッフ": { userId: "A-staff2", companyId: "A-co", home: "A" },
  "A社の別チームのマネージャー": { userId: "A-mgr2", companyId: "A-co", home: "A" },
  "A社のリーダー": { userId: "A-leader1", companyId: "A-co", home: "A" },
  "ログインしていない人": null,
};
// 引数：操作の名前（それだけ試す）、--part 1/2（分けて同時に動かす時）
const partAt = process.argv.indexOf("--part");
const [part, parts] = partAt > 0 ? process.argv[partAt + 1].split("/").map(Number) : [1, 1];
const only = process.argv.slice(2).filter((a) => /^\w+Action$/.test(a));
if (!process.env.GUARD_VERBOSE) console.error = () => {};
const { actions, build } = loadActions(root);
const problems = [];
const uncovered = [];
const holes = new Map();
let calls = 0;

const mentionsA = (row) => row && /"A-|A秘【/.test(JSON.stringify(row));
// 給料・単価の金額も、名前と同じく見えてはいけない
const leaks = (value) => {
  const s = JSON.stringify(value) ?? "";
  return /A秘【/.test(s) || [wageOf("A"), billOf("A")].some((n) => s.includes(String(n)));
};
// 変わった行のうち、A社のもの（A社のことが新しく書かれたものも含む）。A社の人が自分の分を変えたものは除く
const isOwn = (row, viewer) => viewer?.home === "A" && row && [row.id, row.userId, row.staffUserId, row.membershipId].some((v) => v === viewer.userId || v === `A-co-m-${viewer.userId}`);
const touchedA = (rows, viewer) => {
  const others = rows.filter((r) => !isOwn(r.old ?? r.new, viewer));
  return others.filter((r) => (mentionsA(r.old) && r.old.id?.startsWith?.("A-")) || (mentionsA(r.new) && !mentionsA(r.old)));
};

// 別のチーム（team2・staff2・依頼主C）の一式に替える時の、名前の違うもの
const OTHER_TEAM = { "A-staff1": "A-staff2", "A-team1": "A-team2", "A-rel-proxy": "A-rel-client", "A-rel-empty": "A-rel-client", "A-co": "A-co" };

async function call(action, args, viewer) {
  calls++;
  globalThis.__viewer = viewer;
  let result;
  let error;
  try {
    result = await action.fn(...structuredClone(args));
  } catch (e) {
    error = e;
  }
  const rows = await changes();
  if (rows.length) await restore();
  return { result, error, rows };
}

for (const [index, action] of actions.entries()) {
  if (index % parts !== part - 1) continue;
  if (!/\/(company|staff)\//.test(action.file.split(path.sep).join("/")) || action.usesForm) continue;
  if (only.length && !only.includes(action.name)) continue;
  action.fn = (await import(action.file))[action.name];
  const isStaffArea = action.file.includes(`${path.sep}staff${path.sep}`);
  const owner = OWNER[action.name] ? { userId: OWNER[action.name], companyId: "A-co" } : isStaffArea ? { userId: "A-staff1", companyId: "A-co" } : { userId: "A-admin", companyId: "A-co" };

  // 正しい人で呼んで効くか
  let effective = false;
  let lastError = "";
  const rounds = 6;
  for (let round = 0; round < rounds; round++) {
    const { args, missing, ids } = build(action, round, () => "A");
    if (missing.length) {
      problems.push(`${action.name}：引数「${missing.join("・")}」が何のIDか分かりません（scripts/guards/_args.mjs の表に足してください）`);
      break;
    }
    action.ids = ids;
    const r = await call(action, args, owner);
    if (r.rows.length || (r.result !== undefined && r.result !== null && !r.error && !["error"].includes(r.result?.status) && r.result?.ok !== false && !(Array.isArray(r.result) && r.result.length === 0))) effective = true;
    else lastError = r.error?.message?.split("\n").at(-1) ?? JSON.stringify(r.result) ?? "";
  }
  if (!effective && !NO_EFFECT[action.name]) uncovered.push(`${action.name}：${lastError.slice(0, 160)}`);
  if (effective && NO_EFFECT[action.name]) problems.push(`${action.name}：効くようになったので、_expected.mjs の NO_EFFECT から外してください`);

  for (const [who, viewer] of Object.entries(VIEWERS)) {
    // A社の人として呼ぶ時、自分に許された操作かは操作ごとに違うので、決まりを ALLOWED に書いておく
    const allowed = ALLOWED[who]?.[action.name];
    if (allowed && allowed !== LEADER) continue;
    const homes = viewer && viewer.home !== "A" && viewer.home !== "C" ? viewer.home : null;
    for (let round = 0; round < rounds; round++) {
      // 全部A社のID ＋（B社の人は）1つだけA社のIDを混ぜる
      const variants = [() => "A"];
      if (homes && action.ids > 1) for (let k = 0; k < action.ids; k++) variants.push((i) => (i === k ? "A" : homes));
      for (const worldOf of variants) {
        let { args } = build(action, round, worldOf);
        if (allowed) {
          // チームリーダーは自分のチームだけ。別のチームの分に替えて、できないことを見る
          const other = JSON.parse(JSON.stringify(args), (_, v) => (typeof v !== "string" || !/^A-/.test(v) ? v : (OTHER_TEAM[v] ?? v.replace("A-", "A-c-"))));
          if (JSON.stringify(other) === JSON.stringify(args)) continue;
          args = other;
        }
        const r = await call(action, args, viewer);
        const touched = touchedA(r.rows, viewer);
        const leaked = !r.error && leaks(r.result);
        if (touched.length || leaked) {
          const key = `${action.name}｜${who}`;
          if (!holes.has(key)) holes.set(key, `${leaked ? "【見える】" : ""}${touched.length ? `【変えられる】${[...new Set(touched.map((t) => `${t.tbl}:${t.op}:${(t.old ?? t.new).id}`))].slice(0, 4).join(", ")}` : ""}  args=${JSON.stringify(args).slice(0, 200)}`);
        }
      }
    }
  }
}

console.log(`${calls}回試しました`);
for (const [k, v] of holes) console.log(`FAIL ${k} ${v}`);
for (const u of uncovered) console.log(`FAIL 正しい人でも効かず、確認になっていません：${u}`);
for (const p of problems) console.log(`FAIL ${p}`);
const failed = holes.size + uncovered.length + problems.length;
console.log(failed ? `権限の確認：${failed}件の問題` : "OK   権限の確認：触ってはいけないものは、1つも触れませんでした");
process.exit(failed ? 1 : 0);
