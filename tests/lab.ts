import {Client} from "pg"
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { dirname, basename, join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
export async function journey(
  api: Function,
  j: any,
  fixture: {
    db:string; repo: string;
    git: (...args: string[]) => Buffer;
    done: (path: string) => Promise<any>;
  },
) {
  const project_id = j.workspace_id,
    job_id = j.job_id;
  const act = (
    kind: string,
    action: string,
    data: any = {},
    x: any = {},
    status = 200,
  ) =>
    api(
      "lab",
      { project_id, kind, action, data, id: x.id, revision: x.revision },
      randomUUID(),
      status,
    );
  const view = () => api("lab?project_id=" + project_id);
  const note = await act("memory", "create", {
    job_id,
    key: "topic",
    text: "restricted memo",
  });
  await act("memory", "create", { job_id, key: "topic", text: "other memo" });
  assert.equal(
    (await act("memory", "retrieve", { query: "memo" })).items.length,
    0,
  );
  await act("memory", "correct", { text: "stale" }, note, 409);
  const rev = await act(
    "memory",
    "correct",
    { text: "unique corrected memo" },
    { ...note, revision: 2 },
  );
  assert.equal(
    (await act("memory", "retrieve", { query: "memo" })).items[0].digest,
    rev.digest,
  );
  await act("memory", "delete", {}, rev);
  assert(
    !JSON.stringify(
      await api("lab?project_id=" + project_id + "&id=" + note.id),
    ).includes("memo"),
  );
  await act(
    "memory",
    "create",
    { job_id, key: "a", trust: "owner", text: "foo" },
    {},
    403,
  );
  const skill = await act("skill", "create", {
    job_id,
    role: "main",
    text: "Check changes before running tests",
  });
  const enabled = await act(
    "skill",
    "enable",
    {},
    await act("skill", "qualify", {}, skill),
  );
  const exp = await act(
    "experiment",
    "start",
    {},
    await act("experiment", "create", {
      objective: "check recovery",
      budget: 3,
      seed: 1,
      skill_id: enabled.id,
      job_id,
    }),
  );
  const candidate = (prompt: string, status = 200) =>
    act(
      "candidate",
      "create",
      { experiment_id: exp.id, prompt, repairs: 2 },
      {},
      status,
    );
  assert.equal((await candidate("control/server.ts")).state, "rejected_scope");
  const first = await act(
    "candidate",
    "evaluate",
    {},
    await candidate("Review changes"),
  );
  const other = await act(
    "candidate",
    "evaluate",
    {},
    await candidate("Recheck tests"),
  );
  await candidate("extra", 409);
  const db=new Client({connectionString:fixture.db})
  await db.connect()
  try{
    const pinned=(await db.query("select data from jobs where id=$1",[job_id])).rows[0].data
    for(const field of ["model_policy_snapshot_id","policy_snapshot_id","preset_version_id","catalog_digest","session_id","workspace_id","target_id"])assert.ok(typeof pinned[field]==="string"&&pinned[field].length>0,field)
    console.log("PASS K01 persisted policy, catalog, preset and session pins on new job")
    const {rows:[saved]}=await db.query("select * from artifacts where job=$1 limit 1",[job_id])
    assert(saved)
    await db.query("update artifacts set content=$2 where id=$1",[saved.id,Buffer.from("changed")])
    await act("candidate","holdout",{},first,409)
    await db.query("delete from artifacts where id=$1",[saved.id])
    await act("candidate","holdout",{},first,409)
    await db.query("insert into artifacts(id,job,metadata,content) values ($1,$2,$3,$4)",[saved.id,job_id,saved.metadata,saved.content])
    const {rows:[v]}=await db.query("select data from lab where id=$1",[first.id])
    await db.query("update lab set data=jsonb_set(data,'{patch,repairs}','4') where id=$1",[first.id])
    await act("candidate","holdout",{},first,409)
    await db.query("update lab set data=$2 where id=$1",[first.id,v.data])
    console.log("PASS H01 source bytes, absent artifact and mutated candidate refused before holdout")
  }finally{await db.end()}
  const held = await act("candidate", "holdout", {}, first);
  assert.equal(held.data.holdout.results, undefined);
  await act("candidate", "holdout", {}, other, 409);
  const release = await act(
    "release",
    "canary",
    {},
    await act("candidate", "publish", {}, held),
  );
  await act(
    "release",
    "activate",
    { expected_active: "invalid" },
    release,
    409,
  );
  await act(
    "release",
    "register",
    {
      tasks: ["selection", "holdout"].map((split) => ({
        family: "same",
        goal: split,
        split,
        head: "0".repeat(40),
      })),
      repeats: 2,
    },
    release,
    400,
  );
  await act("release", "advance", {}, release, 409);
  // This fixture operates exclusively on the disposable integration repository.
  const { repo, git, done } = fixture;
  assert.equal(dirname(dirname(repo)), tmpdir());
  assert.match(basename(dirname(repo)), /^team-[\w-]{6}$/);
  const file = (name: string) => join(repo, name);
  const outputs = ["api.mjs", "ui.mjs"].map(
    (name) => [name, readFileSync(file(name), "utf8")] as const,
  );
  const clean = () => {
    for (const [name] of outputs) rmSync(file(name), { force: true });
  };
  const selection = git("rev-parse", "HEAD").toString().trim();
  assert.equal(selection, j.baseline.head);
  clean();
  assert.equal(git("status", "--porcelain").toString(), "");
  // Build an orphan arithmetic project in the disposable index. No shared blobs.
  const oracle='import {result} from "./api.mjs";import assert from "node:assert/strict";assert.equal(result * 2,84)'
  git("read-tree","--empty")
  writeFileSync(file("AGENTS.md"),"RUNNER_SENTINEL TODO arithmetic contract")
  writeFileSync(file("arithmetic.test.mjs"),oracle)
  git("add","AGENTS.md","arithmetic.test.mjs")
  const holdout = git(
    "-c",
    "user.name=Demo",
    "-c",
    "user.email=demo@example.invalid",
    "commit-tree",
    git("write-tree").toString().trim(),
    "-m",
    "isolated arithmetic",
  )
    .toString()
    .trim();
  git("read-tree","HEAD")
  git("restore","--worktree","AGENTS.md")
  rmSync(file("arithmetic.test.mjs"))
  const blobs=(head:string)=>git("ls-tree","-r",head).toString().trim().split("\n").map(r=>r.split(/\s+/)[2])
  assert(!blobs(selection).some(id=>blobs(holdout).includes(id)))
  const sha256=(text:string)=>createHash("sha256").update(text).digest("hex")
  const root=git("rev-list","--max-parents=0",selection).toString().trim()

  let registry = await act(
    "release",
    "register",
    {
      tasks: [
        {
          family: "ui",
          goal: "SYNTHETIC_DEMO export UI value",
          head: selection,
          provenance:{ancestry:[root],template:"ui-value",seed:"ui-1",expected:[sha256(readFileSync(file("feature.test.mjs"),"utf8"))]},
          split: "selection",
          preset_id: "full-stack-feature",
        },
        {
          family: "arithmetic",
          goal: "SYNTHETIC_DEMO export arithmetic result",
          head: holdout,
          provenance:{ancestry:[holdout],template:"scalar",seed:"math-2",expected:[sha256(oracle)]},
          split: "holdout",
          preset_id: "full-stack-feature",
        },
      ],
      repeats: 2,
    },
    release,
  );
  try {
    for (let i = 0; i < 8; i++) {
      clean();
      if (i === 4) git("switch", "--detach", "-q", holdout);
      registry = await act("release", "advance", {}, registry);
      const arm = await done("jobs/" + registry.data.registry.ids[i]);
      assert.equal(arm.campaign.arm, i);
      assert.equal(arm.verification.result, "PASS");
      if (i === 4)
        await act(
          "export",
          "create",
          { job_id: arm.job_id, consent: true },
          {},
          403,
        );
    }
    registry = await act("release", "advance", {}, registry);
    assert.equal(
      registry.data.utility.result,
      "PASS",
      JSON.stringify(registry.data.utility),
    );
    console.log(
      "PASS 8 Pi synthetic runner jobs, clean independent Git roots, locked holdout, counterbalanced repetitions and full accounting",
    );
  } finally {
    clean();
    git("switch", "--detach", "-q", selection);
    for (const [name, content] of outputs) writeFileSync(file(name), content);
  }
  const on = await act(
    "release",
    "activate",
    { expected_active: null },
    registry,
  );
  assert.equal((await view()).active, on.id);
  const sensitive = await act("memory", "create", {
    job_id,
    key: "retention",
    text: "Review changes for retention",
  });
  const pinned = await api(
    "jobs",
    {
      target_id: j.target_id,
      workspace_id: project_id,
      preset_id: "review",
      goal: "Review changes",
    },
    randomUUID(),
    202,
  );
  assert.equal(pinned.snapshot.release, on.id);
  await act("release", "rollback", { expected_active: on.id }, on);
  assert.equal((await view()).active, null);
  assert.equal((await api("jobs/" + pinned.job_id)).snapshot.release, on.id);
  const linked = await done("jobs/" + pinned.job_id);
  assert(linked.snapshot.refs.some((v: any) => v.id === sensitive.id));
  const derived = await act("export", "create", {
    job_id: pinned.job_id,
    consent: true,
  });
  await act("memory", "delete", {}, sensitive);
  await act("training", "create", { export_id: derived.id }, {}, 400);
  await act(
    "export",
    "create",
    { job_id: pinned.job_id, consent: true },
    {},
    409,
  );
  console.log(
    "PASS linked note removal revokes export and blocks regeneration",
  );

  const ex = await act("export", "create", { job_id, consent: true });
  assert(ex.data.observations.length > 0);
  assert.equal(ex.data.trace.digest, skill.data.trace_digest);
  assert.equal(ex.data.trace.requests.length, j.routes.length);
  assert.deepEqual(
    ex.data.trace.actions
      .filter((a: any) => a.type === "verification.finished")
      .map((a: any) => a.exit_code),
    [1, 0],
  );
  assert(ex.data.trace.operations.some((o: any) => o.duration_ms !== null));
  const run = await act("training", "create", { export_id: ex.id });
  await act("training", "start", {}, run, 403);
  await act("export", "revoke", {}, ex);
  await act("training", "create", { export_id: ex.id }, {}, 400);
  const revoked = await api("lab?project_id=" + project_id + "&id=" + ex.id);
  assert(!JSON.stringify(revoked).includes("observations"));
  console.log(
    "PASS repair trace, skill provenance, request and operation accounting, export tombstone and rejected training",
  );
  const claim = await act("research", "create", {
    job_id,
    claim: "observed test",
    artifact_id: j.artifacts[0].artifact_id,
  });
  assert.equal(
    (await act("research", "verify", {}, claim)).state,
    "integrity_verified",
  );
  const search = await act(
    "experiment",
    "start",
    {},
    await act("experiment", "create", {
      objective: "search",
      budget: 4,
      seed: 1,
    }),
  );
  const results = await act("experiment", "optimize", {}, search);
  assert.equal(results.state, "exhausted");
  assert.equal(results.data.used, 4);
  console.log(
    "PASS project notes, contradiction, tombstones, skill, rejected proposals, one-shot holdout, bounded optimizer, release CAS, job pins across rollback, research and training export",
  );
}
