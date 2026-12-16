import pg from "pg";
import { migrate } from "../ops/migrate.ts";
import { randomUUID, createHash } from "node:crypto";
import { digest } from "../runner/wire.ts";
export const id = () => randomUUID(),
  now = () => new Date().toISOString(),
  hash = (x: string | Buffer) => createHash("sha256").update(x).digest("hex");
export const canonical = (x: any) => digest({ body: x });
export type DB = pg.PoolClient;
export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
export async function init() {
  const leader = await pool.connect();
  leader.on("error", () => process.exit(2));
  if (
    !(await leader.query("select pg_try_advisory_lock(84325) as ok")).rows[0].ok
  )
    throw Error("Coordinator already running");
  await migrate(leader);
  if (
    (
      await leader.query(
        "SELECT 1 FROM settings WHERE kind='recovery' AND id='hold'",
      )
    ).rowCount
  )
    throw Error("Restore reconciliation required");
}
export async function tx<T>(fn: (c: DB) => Promise<T>) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("select pg_advisory_xact_lock(84326)");
    const value = await fn(c);
    await c.query("COMMIT");
    return value;
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}
export function check(
  ok: any,
  code = "INVALID_REQUEST",
  status = 400,
): asserts ok {
  if (!ok) throw Object.assign(Error(code), { status });
}
export async function row(c: DB, q: string, ...args: any[]) {
  return (await c.query(q, args)).rows[0];
}
export const get = async (c: DB, k: string, i: string) =>
  (await row(c, "select data from settings where kind=$1 and id=$2", k, i))
    ?.data;
export const all = async (c: DB, k: string) =>
  (
    await c.query("select data from settings where kind=$1 order by id", [k])
  ).rows.map((r) => r.data);
export const put = (c: DB, k: string, i: string, d: any) =>
  c.query(
    "insert into settings values($1,$2,$3) on conflict(kind,id) do update set data=$3",
    [k, i, d],
  );
export const terminal = (s: string) =>
  ["cancelled", "failed", "completed"].includes(s);
export async function job(c: DB, i: string) {
  const r = await row(c, "select * from jobs where id=$1", i);
  check(r, "JOB_NOT_FOUND", 404);
  return {
    snapshot_version: r.data.snapshot ? "v2" : "legacy_snapshot",
    ...r.data,
    state: r.state,
    revision: r.revision,
    latest_event_seq: r.seq,
    generation: r.generation,
  };
}
export async function event(
  c: DB,
  j: any,
  type: string,
  payload: any = {},
  source = "coordinator",
) {
  j.revision++;
  j.latest_event_seq++;
  const data = {
    schema: "agent-team.job-event.v1",
    event_id: id(),
    job_id: j.job_id,
    seq: j.latest_event_seq,
    type,
    occurred_at: now(),
    job_revision: j.revision,
    actor: { kind: source, id: source === "runner" ? j.target_id : source },
    correlation_id: payload.task_id ?? j.job_id,
    causation_id: payload.operation_id ?? j.job_id,
    payload,
  };
  await c.query(
    "update jobs set state=$2,revision=$3,seq=$4,data=$5,generation=$6 where id=$1",
    [j.job_id, j.state, j.revision, j.latest_event_seq, j, j.generation],
  );
  await c.query("insert into events values($1,$2,$3)", [
    j.job_id,
    data.seq,
    data,
  ]);
}
export async function artifact(
  jid: string,
  task_id: string,
  name: string,
  bytes: string | Buffer,
  operation_id?: string,
  mime_type = "text/plain",
) {
  return tx(async (c) => {
    const j = await job(c, jid),
      buf = Buffer.from(bytes);
    const m = {
      artifact_id: id(),
      job_id: jid,
      task_id,
      name,
      mime_type,
      sha256: hash(buf),
      size: buf.length,
      operation_id,
      target_id: j.target_id,
      workspace_id: j.workspace_id,
      worktree_id: j.tasks.find((t: any) => t.task_id === task_id)?.worktree_id,
      created_at: now(),
      origin: operation_id ? "runner" : "coordinator",
    };
    if (j.artifacts.some((a: any) => a.name === name && a.sha256 === m.sha256))
      return;
    await c.query("insert into artifacts values($1,$2,$3,$4)", [
      m.artifact_id,
      jid,
      m,
      buf,
    ]);
    j.artifacts.push(m);
    await event(c, j, "artifact.registered", m);
  });
}
pool.on("error", () => {
  console.error(
    "Database connection lost. Restart and reconcile retained receipts.",
  );
  process.exit(2);
});
