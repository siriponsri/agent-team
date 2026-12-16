import { Client, type PoolClient } from "pg";
import { readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const dir = new URL("../migrations/", import.meta.url);
export const chain = readdirSync(dir)
  .filter((f) => f.endsWith(".sql"))
  .sort()
  .map((name, i) => {
    if (!name.startsWith(String(i + 1).padStart(3, "0")))
      throw Error("Migration sequence gap");
    const raw = readFileSync(new URL(name, dir), "utf8");
    const sql = raw.replace(/^BEGIN;/i, "").replace(/COMMIT;\s*$/i, "");
    if (/^(?:BEGIN|COMMIT|ROLLBACK)\s*;/im.test(sql))
      throw Error("Unsupported transaction control");
    return { name, sql, digest: sha(raw) };
  });
export const manifest = chain.map(({ name, digest }) => ({ name, digest }));
export const fingerprint = sha(JSON.stringify(manifest));
export const tables = chain.flatMap((v) =>
  Array.from(
    v.sql.matchAll(
      /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?([a-z_0-9]+)/gi,
    ),
    (m) => m[1],
  ),
);
type DB = Client | PoolClient;
export async function status(c: DB, verify = false) {
  const known = (
    await c.query("SELECT to_regclass('public.team_migrations') AS t")
  ).rows[0].t;
  const applied = known
    ? (
        await c.query(
          "SELECT name,digest FROM public.team_migrations ORDER BY name",
        )
      ).rows
    : [];
  if (
    applied.some(
      (v: any, i: number) =>
        manifest[i]?.name !== v.name || manifest[i]?.digest !== v.digest,
    )
  )
    throw Error("Unknown or changed migration");
  const pending = manifest.slice(applied.length);
  const found = (
    await c.query(
      "SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename<>'team_migrations' ORDER BY tablename",
    )
  ).rows.map((r) => r.tablename);
  if (
    verify &&
    (pending.length ||
      JSON.stringify([...tables].sort()) !== JSON.stringify(found))
  )
    throw Error("Incomplete or unrecognized schema");
  return { fingerprint, applied, pending, found };
}
export async function migrate(c: DB, outerTransaction = false) {
  if (!outerTransaction) await c.query("BEGIN");
  try {
    await c.query("SELECT pg_advisory_xact_lock(84327)");
    await c.query("SET LOCAL search_path TO public");
    const prior = await status(c);
    await c.query(
      "CREATE TABLE IF NOT EXISTS team_migrations(name text primary key,digest text not null,applied_at timestamptz default now())",
    );
    for (const m of chain.slice(prior.applied.length)) {
      await c.query(m.sql);
      await c.query("INSERT INTO team_migrations(name,digest) VALUES ($1,$2)", [
        m.name,
        m.digest,
      ]);
    }
    const result = await status(c, true);
    if (!outerTransaction) await c.query("COMMIT");
    return result;
  } catch (e) {
    if (!outerTransaction) await c.query("ROLLBACK");
    throw e;
  }
}
if (import.meta.main) {
  const action = process.argv[2];
  if (!["up", "status", "verify"].includes(action) || !process.env.DATABASE_URL)
    throw Error("Set DATABASE_URL and specify up, status or verify");
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  try {
    await c.connect();
    if (
      !(await c.query("select pg_try_advisory_lock(84325) AS held")).rows[0]
        .held
    )
      throw Error("Service active");
    console.log(
      JSON.stringify(
        action === "up"
          ? await migrate(c)
          : await status(c, action === "verify"),
      ),
    );
  } catch {
    console.error(JSON.stringify({ result: "FAIL", action, fingerprint }));
    process.exitCode = 1;
  } finally {
    await c.end();
  }
}
