// Disposable recovery checks invoked exclusively by site/rehearsal.ts.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { digest } from "../runner/wire.ts";
import { Journal } from "../runner/journal.ts";
import { Runner } from "../runner/engine.ts";
import { checkRestored } from "../ops/restore-check.ts";
import { locked } from "../ops/backup.ts";
import { sha } from "../control/workflow.ts";
export async function captureActive(
  url: string,
  path: (s: string) => string,
  catalog_digest: string,
) {
  const binding = {
    target_id: "alpha",
    workspace_id: "beta",
    profile: "trusted-native",
    root: path("repo"),
    home: path("runner"),
  };
  const j = new Journal(binding);
  const op = {
    operation_id: "pending",
    job_id: "active",
    task_id: "backend",
    target_id: "alpha",
    workspace_id: "beta",
    worktree_id: "main",
    grant_id: "beta",
    policy_revision: 1,
    writer_generation: 1,
    catalog_digest,
    tool: "workspace.apply_patch",
    tool_version: "1",
    arguments: {
      changes: [{ path: "owner.txt", before: null, content: "unwanted" }],
    },
    timeout_seconds: 60,
    lease_expires_at: new Date(Date.now() + 120000).toISOString(),
    input_digest: "",
  };
  op.input_digest = digest(op);
  assert(j.admit(op, [op.tool]));
  writeFileSync(path("repo/owner.txt"), "original");
  const attachment = j.artifact(
    op.operation_id,
    "text/plain",
    Buffer.from("journal proof"),
  );
  j.run("update identity set ack=2");
  j.close();
  const ref = {
    id: "note",
    revision: 1,
    kind: "memory",
    digest: sha("retired"),
  };
  const source = {
    job_id: "completed",
    catalog: catalog_digest,
    target: "alpha",
  };
  const patch = { repairs: 1 };
  const release = {
    candidate: "candidate",
    patch,
    previous: null,
    evidence: "fixture",
    scope: "compiler-recovery-only",
  };
  const manifest = sha(release);
  await locked(url, async (c) => {
    await c.query("update targets set cursor_seq=2");
    await c.query(
      "insert into jobs(id,target,workspace,state,revision,data) values ('completed','alpha','beta','completed',1,$1),('active','alpha','beta','reconciling',1,$2)",
      [
        { catalog_digest, session_id: "prior", tasks: [] },
        {
          catalog_digest,
          session_id: "pending-session",
          tasks: [{ task_id: "backend", state: "running" }],
          snapshot: { release: "release", manifest, patch, refs: [ref] },
        },
      ],
    );
    await c.query(
      "insert into operations(id,job,slot,op,outcome) values('pending','active','write',$1,'accepted')",
      [op],
    );
    await c.query("insert into receipts values('alpha',2,'pending',$1)", [
      digest({ body: ["pending", "accepted", undefined, undefined] }),
    ]);
    const art = (
      await c.query(
        "insert into artifacts values('proof','completed',jsonb_build_object('sha256',encode(sha256($1::bytea),'hex'),'size',3),$1) returning metadata",
        [Buffer.from("abc")],
      )
    ).rows[0].metadata;
    const save = async (
      id: string,
      kind: string,
      state: string,
      data: any,
      hash = sha(data),
      revision = 1,
    ) => {
      await c.query(
        "insert into lab(project_id,id,kind,revision,state,digest,data) values('beta',$1,$2,$3,$4,$5,$6)",
        [id, kind, revision, state, hash, data],
      );
      await c.query(
        "insert into lab_events(project_id,entity,revision,action,state,digest,snapshot) values('beta',$1,$2,'fixture',$3,$4,$5)",
        [id, revision, state, hash, data],
      );
    };
    await save("note", "memory", "deleted", { tombstone: true }, ref.digest, 2);
    await c.query(
      "insert into lab_events(project_id,entity,revision,action,state,digest,snapshot) values('beta','note',1,'create','current',$1,'{}')",
      [ref.digest],
    );
    await save("skill", "skill", "enabled", { ...source, lineage: [] });
    await save("research", "research", "unverified", {
      ...source,
      artifact_id: "proof",
      sha256: art.sha256,
    });
    await save("experiment", "experiment", "ready", { skill_id: "skill" });
    await save("candidate", "candidate", "packaged", {
      experiment_id: "experiment",
      patch,
    });
    await c.query(
      "insert into lab_oracle values('experiment','fixed','candidate')",
    );
    await save("release", "release", "active", release);
    const ex = {
      ...source,
      artifacts: [{ artifact_id: "proof", sha256: art.sha256 }],
      lineage: [],
    };
    await save("export", "export", "ready", ex);
    await save("training", "training", "unknown", {
      export_id: "export",
      export_digest: sha(ex),
    });
  });
  return async (dest: string) => {
    const home = path("recovered/team");
    await locked(dest, async (c) => {
      const report = await checkRestored(c, home);
      assert.deepEqual(
        [
          report.unresolved_jobs,
          report.unresolved_operations,
          report.unresolved_training,
        ],
        [1, 2, 1],
      );
      assert.equal(
        (
          await c.query(
            "select data->>'session_id' id from jobs where id='active'",
          )
        ).rows[0].id,
        "pending-session",
      );
      assert.equal(
        (await c.query("select count(*) from lab")).rows[0].count,
        "8",
      );
      assert.equal(
        (
          await c.query(
            "select 1 from settings where kind='recovery' and id='hold'",
          )
        ).rowCount,
        1,
      );
      for (const mutation of [
        "update lab_events set snapshot='{\"text\":\"retired\"}' where entity='note' and revision=1",
        "delete from artifacts where id='proof'",
        "update lab set digest='bad' where kind='candidate'",
        "delete from lab_events where entity='note' and revision=1",
      ]) {
        await c.query("begin");
        await c.query(mutation);
        await assert.rejects(
          checkRestored(c, home),
          /lineage|reference|revision/,
        );
        await c.query("rollback");
      }
    });
    const replay = new Runner({ ...binding, home: path("recovered/runner-0") });
    try {
      assert.equal(replay.journal_id, j.journal_id);
      assert.equal(
        Buffer.from(
          replay.one("SELECT bytes FROM artifacts WHERE id=?", attachment.id)
            .bytes,
        ).toString(),
        "journal proof",
      );
      const events: any[] = [];
      replay.emit = (x) => events.push(x);
      await replay.dispatch(op);
      await replay.dispatch(op);
      assert.equal(events.length, 2);
      assert(
        events.every(
          (x) => x.state === "outcome_unknown" && x.receipt_seq === 3,
        ),
      );
      assert.equal(readFileSync(path("repo/owner.txt"), "utf8"), "original");
      assert(replay.blocked("main"));
    } finally {
      replay.close();
    }
    console.log(
      "DR12 held active job, 8 lab kinds, pinned session and release, tombstone, 4 corruption probes, restored SQLite Runner reconnect and duplicate unknown write replay passed.",
    );
  };
}
