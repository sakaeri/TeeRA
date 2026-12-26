import pg from "pg";

// この確認は、DBの中身を何度も空にして入れ直す。間違えて本物のDBに向けて動かさないよう、
// 名前が _guard で終わる、このマシンの中のDBでしか動かない
const url = new URL(process.env.DATABASE_URL ?? "postgresql://unset/unset");
if (!url.pathname.endsWith("_guard") || !["localhost", "127.0.0.1"].includes(url.hostname)) {
  console.error("DATABASE_URL は、localhost の「〜_guard」という名前の、消えてよいDBにしてください。");
  process.exit(2);
}

export const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
export const sql = async (text, values) => (await client.query(text, values)).rows;

// 消えてよいDBなので、書き込みを待たずに速くする（このあとのPrismaの接続にも効く）
await sql(`alter database "${url.pathname.slice(1)}" set synchronous_commit = off`);
await sql(`set synchronous_commit = off`);

const tables = (await sql(`select tablename from pg_tables where schemaname='public' and tablename not like '\\_%'`)).map((r) => r.tablename);
const q = (t) => `"${t}"`;

// 全部の表の変更を _audit に書き留める。確認では、呼んだ操作が何を変えたかをここで見る
await sql(`
  create table if not exists _audit (n bigserial, tbl text, op text, old jsonb, new jsonb);
  create or replace function _audit_fn() returns trigger language plpgsql as $$
  begin
    if tg_op = 'UPDATE' and (to_jsonb(old) - 'updatedAt') = (to_jsonb(new) - 'updatedAt') then return null; end if;
    insert into _audit (tbl, op, old, new) values (tg_table_name, tg_op,
      case when tg_op <> 'INSERT' then to_jsonb(old) end, case when tg_op <> 'DELETE' then to_jsonb(new) end);
    return null;
  end $$;
  ${tables.map((t) => `create or replace trigger _audit_t after insert or update or delete on ${q(t)} for each row execute function _audit_fn();`).join("\n")}
`);

export async function wipe() {
  await sql(`truncate ${[...tables, "_audit"].map(q).join(", ")} cascade`);
}

// 今の中身を控えておき、restore() でそこへ戻す
export async function save() {
  await sql(`drop schema if exists bak cascade; create schema bak; ${tables.map((t) => `create table bak.${q(t)} as table public.${q(t)};`).join(" ")} truncate _audit;`);
  filled = [];
  for (const t of tables) if ((await sql(`select 1 from bak.${q(t)} limit 1`)).length) filled.push(t);
}
let filled = [];
export async function restore() {
  await sql(`begin; set local session_replication_role = replica;
    ${tables.map((t) => `delete from public.${q(t)};`).join(" ")}
    ${filled.map((t) => `insert into public.${q(t)} select * from bak.${q(t)};`).join(" ")}
    delete from _audit; commit;`);
}

export const changes = () => sql(`select tbl, op, old, new from _audit order by n`);
export const clearChanges = () => sql(`delete from _audit`);
