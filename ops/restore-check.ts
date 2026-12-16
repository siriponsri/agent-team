import type { Client } from "pg";
import { join } from "node:path";
import { access, readFile, readdir } from "node:fs/promises";
import { Catalog } from "../catalog/index.ts";
import { hash } from "../pi/continuation.ts";
import { inspectPi } from "../pi/index.ts";
import { status } from "./migrate.ts";
import { locked, fingerprint } from "./backup.ts";

export async function checkRestored(c: Client, home: string) {
  await status(c, true);
  const dir = join(home, "catalog");
  await access(join(dir, "active.json"));
  const snapshots = new Catalog(dir).list();
  if (!snapshots.some((s) => s.active)) throw Error("Invalid active snapshot");
  const inconsistent = await c.query(`
    SELECT 1 FROM jobs j LEFT JOIN events e ON j.id=e.job
    GROUP BY j.id HAVING count(e.seq)<>j.seq OR coalesce(max(e.seq),0)<>j.seq OR min(e.seq)<1 LIMIT 1`);
  if (inconsistent.rowCount) throw Error("Event stream inconsistent");
  const badArtifact = await c.query(`
    SELECT 1 FROM artifacts WHERE metadata->>'sha256' IS DISTINCT FROM encode(sha256(content),'hex')
      OR (metadata->>'size')::bigint IS DISTINCT FROM octet_length(content)::bigint LIMIT 1`);
  if (badArtifact.rowCount) throw Error("Artifact digest mismatch");
  const missing =
    await c.query(`SELECT 1 FROM jobs j CROSS JOIN LATERAL jsonb_array_elements(j.data->'artifacts') e
      LEFT JOIN artifacts a ON a.job=j.id AND a.id=e->>'artifact_id'
      WHERE a.id IS NULL OR a.metadata->>'sha256' IS DISTINCT FROM e->>'sha256' LIMIT 1`);
  if (missing.rowCount) throw Error("Artifact reference inconsistent");
  const mismatched =
    await c.query(`SELECT 1 FROM lab l LEFT JOIN lab_events e ON e.entity=l.id AND e.revision=l.revision
    WHERE e.entity IS NULL OR e.digest<>l.digest OR e.project_id<>l.project_id OR e.state<>l.state OR e.snapshot IS DISTINCT FROM l.data LIMIT 1`);
  if (mismatched.rowCount)
    throw Error("Extension revision not backed by event");
  const invalid = await c.query(`select 1 from jobs j
    left join lab r on r.id=j.data#>>'{snapshot,release}' and r.kind='release' and r.project_id=j.workspace
    where j.data#>>'{snapshot,release}' is not null and (r.id is null or r.digest is distinct from j.data#>>'{snapshot,manifest}')
    union all select 1 from jobs j cross join lateral jsonb_array_elements(j.data#>'{snapshot,refs}') ref
      left join lab_events e on e.project_id=j.workspace and e.entity=ref->>'id' and e.revision=(ref->>'revision')::int and e.digest=ref->>'digest'
      where e.entity is null
    union all select 1 from lab t left join lab ex on ex.id=t.data->>'export_id' and t.project_id=ex.project_id and ex.kind='export'
      where t.kind='training' and (ex.id is null or ex.digest is distinct from t.data->>'export_digest')
    union all select 1 from lab l left join lab r on l.data->>'previous'=r.id and r.kind='release' and l.project_id=r.project_id
      where l.kind='release' and l.data->>'previous' is not null and r.id is null
    union all select 1 from lab l left join artifacts a on a.id=l.data->>'artifact_id' and a.job=l.data->>'job_id'
      where l.kind='research' and (a.id is null or a.metadata->>'sha256' is distinct from l.data->>'sha256')
    limit 1`);
  if (invalid.rowCount) throw Error("Extension reference mismatch");
  const lineage = await c.query(`
    SELECT 1 FROM lab l LEFT JOIN lab_events e ON e.entity=l.id
      GROUP BY l.id HAVING count(e.seq)<>l.revision OR min(e.revision)<>1 OR max(e.revision)<>l.revision
    UNION ALL SELECT 1 FROM lab l JOIN lab_events e ON e.entity=l.id
      WHERE e.project_id<>l.project_id OR (l.data->>'tombstone'='true' AND
       (l.data<>'{"tombstone":true}'::jsonb OR (e.revision<l.revision AND e.snapshot<>'{}'::jsonb)))
    UNION ALL SELECT 1 FROM lab l LEFT JOIN jobs j ON j.id=l.data->>'job_id' AND j.workspace=l.project_id
      WHERE l.kind IN ('research','export','memory','skill') AND l.data->>'job_id' IS NOT NULL
       AND (j.id IS NULL OR j.data->>'catalog_digest' IS DISTINCT FROM l.data->>'catalog')
    UNION ALL SELECT 1 FROM lab l CROSS JOIN LATERAL jsonb_array_elements(l.data->'artifacts') a
      LEFT JOIN artifacts x ON x.id=a->>'artifact_id' AND x.job=l.data->>'job_id'
      WHERE l.kind='export' AND (x.id IS NULL OR x.metadata->>'sha256' IS DISTINCT FROM a->>'sha256')
    UNION ALL SELECT 1 FROM lab l CROSS JOIN LATERAL jsonb_array_elements(l.data->'observations') o
      LEFT JOIN operations x ON x.id=o->>'id' AND x.job=l.data->>'job_id'
      LEFT JOIN receipts r ON r.operation=x.id AND r.seq=(o->>'seq')::bigint AND r.digest=o->>'digest'
      WHERE l.kind='export' AND r.operation IS NULL
    UNION ALL SELECT 1 FROM lab l CROSS JOIN LATERAL jsonb_array_elements(l.data->'lineage') ref
      LEFT JOIN lab_events e ON e.project_id=l.project_id AND e.entity=ref->>'id'
        AND e.revision=(ref->>'revision')::int AND e.digest=ref->>'digest'
      WHERE e.entity IS NULL
    UNION ALL SELECT 1 FROM lab l LEFT JOIN lab p ON p.project_id=l.project_id AND p.kind='candidate' AND p.id=l.data->>'candidate'
      WHERE l.kind='release' AND l.data ? 'candidate' AND (p.id IS NULL OR p.data->'patch' IS DISTINCT FROM l.data->'patch')
    UNION ALL SELECT 1 FROM lab l LEFT JOIN lab p ON p.project_id=l.project_id AND p.kind='experiment' AND p.id=l.data->>'experiment_id'
      WHERE l.kind='candidate' AND p.id IS NULL
    UNION ALL SELECT 1 FROM lab_oracle o JOIN lab l ON o.experiment=l.id LEFT JOIN lab p ON o.consumed_by=p.id
      WHERE l.kind<>'experiment' OR (p.id IS NOT NULL AND (p.project_id<>l.project_id OR p.data->>'experiment_id' IS DISTINCT FROM l.id))
    LIMIT 1`);
  if (lineage.rowCount) throw Error("Recovery lineage mismatch");
  const base = join(home, "pi");
  for (const item of await readdir(base).catch((e) => {
    if (e.code === "ENOENT") return [];
    throw e;
  })) {
    if (!/^[a-f0-9]{64}$/.test(item)) continue;
    const p = join(base, item);
    const files = await readdir(p);
    if (files.includes("checkpoint.json")) {
      const state = JSON.parse(
        await readFile(join(p, "checkpoint.json"), "utf8"),
      );
      for (const ref of [...state.evidence, ...(state.histories || [])]) {
        if (
          !/^page-[a-f0-9]{64}$/.test(ref) ||
          hash(await readFile(join(p, "pages", ref.slice(5) + ".json"))) !==
            ref.slice(5)
        )
          throw Error("Invalid checkpoint evidence");
      }
    }
  }
  let sessions = 0;
  const jobs = await c.query(
    "SELECT data->>'catalog_digest' AS digest, data->'tasks' AS tasks FROM jobs",
  );
  for (const row of jobs.rows) {
    if (!snapshots.some((s) => s.digest === row.digest))
      throw Error("Missing pinned catalog");
    for (const task of row.tasks || [])
      if (task.pi_session_id) {
        const info = await inspectPi({
          role: task.role,
          session_id: task.session_id,
          dir: join(home, "pi"),
        });
        if (info.pi_session_id !== task.pi_session_id)
          throw Error("Missing pinned transcript");
        sessions++;
      }
  }
  const unresolved = await c.query(
    "SELECT count(*) AS n FROM jobs WHERE state NOT IN ('completed','failed','cancelled')",
  );
  const training = await c.query(
    "SELECT count(*) AS n FROM lab WHERE kind='training' AND state in ('pending','running','unknown','cancelling','paused','checkpointing','resuming')",
  );
  return {
    unresolved_operations: Number(
      (
        await c.query(
          "SELECT count(*) AS n FROM operations WHERE outcome IS NULL OR outcome NOT IN ('completed','failed','cancelled','not_accepted')",
        )
      ).rows[0].n,
    ),
    unresolved_training: Number(training.rows[0].n),
    schema_sha256: fingerprint,
    catalogs: snapshots.length,
    jobs: jobs.rowCount,
    sessions,
    unresolved_jobs: Number(unresolved.rows[0].n),
  };
}
if (import.meta.main) {
  const { DATABASE_URL, TEAM_HOME } = process.env;
  if (!DATABASE_URL || !TEAM_HOME)
    throw Error("Set DATABASE_URL and TEAM_HOME");
  try {
    console.log(
      await locked(DATABASE_URL, async (c) => {
        const report = await checkRestored(c, TEAM_HOME);
        if (process.argv.includes("--release-after-reconciliation")) {
          if (report.unresolved_operations || report.unresolved_training)
            throw Error("Resolve unknown effects before release");
          if (process.env.RECONCILIATION_SCHEMA !== fingerprint)
            throw Error("Missing reconciliation attestation");
          await c.query(
            "DELETE FROM settings WHERE kind='recovery' AND id='hold'",
          );
        }
        return report;
      }),
    );
  } catch {
    console.error("State validation failed. Keep service stopped.");
    process.exitCode = 1;
  }
}
