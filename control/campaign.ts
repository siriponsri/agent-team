import { observable } from "./trace.ts";
import { z } from "zod";
import { check, job, row, terminal, type DB } from "./store.ts";
import { sha } from "./workflow.ts";

const code = z.string().regex(/^[a-zA-Z0-9_.-]{1,96}$/);
const task = z.strictObject({
  family: code,
  provenance:z.strictObject({
    ancestry:z.array(z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)).min(1).max(256),
    template:code, seed:code, expected:z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1).max(32)
  }).optional(),
  split: z.enum(["selection", "holdout"]),
  head: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  goal: z.string().trim().min(1).max(16000),
  preset_id: code.default("focused-repair"),
  acceptance: z.array(z.string().max(2000)).max(20).default([]),
});
// Only digests of owner-declared ancestry and task identities appear in diagnostics.
// A coverage receipt is not an attestation of repository independence.
type Task=z.infer<typeof task>
const identity=(s:string)=>s.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{Z}\s]+/gu," ").trim()
function keys(t:Task){
 const p=t.provenance
 return [
  ["family",identity(t.family)],
  ["template-text",identity(t.goal).replace(/\d+/g,"#")],
  ...[...new Set([t.head,...(p?.ancestry??[])])].map(v=>["commit",v]),
  ...(p?[["template",identity(p.template)],["seed",identity(p.seed)],...p.expected.map(v=>["artifact",v])]:[])
 ].map(([kind,value])=>({kind,key:sha([kind,value])}))
}
export function separation(tasks:Task[],history:Task[]=[]){
 const hits:{kind:string,key:string,index:number}[]=[]
 const seen=new Map<string,string>()
 for (const t of history)for(const k of keys(t))seen.set(k.key,t.split)
 for (const [index,t] of tasks.entries()){
   for(const k of keys(t)){
    const prior=seen.get(k.key)
    if(prior && (prior!==t.split || prior==="holdout"))hits.push({...k,index})
    seen.set(k.key,t.split)
   }
 }
 return {hits,declared:tasks.every(t=>!!t.provenance),prior_tasks:history.length}
}
export function register(
  input: unknown,
  fingerprint: string,
  candidate: string | null = null,
  baseline: string | null = null,
  prior:Task[]=[],
) {
  const plan = z
    .strictObject({
      tasks: z.array(task).min(2).max(8),
      repeats: z.number().int().min(2).max(4),
    })
    .parse(input);
  const splits = new Map<string, string>();
  const goals = new Set<string>();
  for (const t of plan.tasks) {
    for (const key of ["family:" + t.family.toLowerCase(), "head:" + t.head]) {
      check(!splits.has(key) || splits.get(key) === t.split, "SPLIT_LEAKAGE");
      splits.set(key, t.split);
    }
    const goal = t.goal.toLowerCase().replace(/\s+/g, " ");
    check(!goals.has(goal), "DUPLICATE_TASK");
    goals.add(goal);
  }
  check(new Set(splits.values()).size === 2, "MISSING_SPLIT");
  plan.tasks.sort(
    (a, b) => Number(a.split === "holdout") - Number(b.split === "holdout"),
  );
  const audit=separation(plan.tasks,prior)
  check(!audit.hits.length,"SPLIT_LEAKAGE_"+audit.hits[0]?.kind)
  const protocol = {
    audit,
    candidate,
    baseline,
    order: "alternate AB/BA",
    policy: "local-only",
    temperature: "provider default",
    seed: "provider-controlled",
    warmth: "as-observed",
    rubric: "verdict and test PASS, aggregate calls non-increasing per task",
    missing: "fail closed",
    budget: 2 * plan.repeats * plan.tasks.length,
  };
  return {
    protocol,
    plan,
    fingerprint,
    commitment: sha([plan, fingerprint, protocol]),
    budget: 2 * plan.repeats * plan.tasks.length,
    ids: [] as string[],
  };
}
type Registry = ReturnType<typeof register>;
export function slot(r: Registry, i: number) {
  const index = Math.floor(i / 2 / r.plan.repeats);
  const repeat = Math.floor(i / 2) % r.plan.repeats;
  return {
    index,
    repeat,
    task: r.plan.tasks[index],
    candidate: (repeat + i) % 2 === 1,
  };
}
export function summarize(r: Registry, jobs: any[], release: any) {
  check(
    r.commitment === sha([r.plan, r.fingerprint, r.protocol]) &&
      jobs.length === r.budget &&
      new Set(r.ids).size === jobs.length,
    "INVALID_CAMPAIGN",
  );
  const rows = jobs.map((j, i) => {
    const { index, repeat, task, candidate } = slot(r, i);
    check(
      j.job_id === r.ids[i] &&
        j.workspace_id === release.project_id &&
        j.goal === task.goal &&
        j.preset_id === task.preset_id &&
        j.mode === (process.env.TEAM_MODE || "qml") &&
        j.model_policy_id === "local-only" &&
        j.snapshot.release ===
          (candidate ? release.id : release.data.previous) &&
        (!candidate || j.snapshot.manifest === release.digest) &&
        terminal(j.state),
      "INVALID_ARM",
      409,
    );
    const grade =
      j.state === "cancelled"
        ? "censored"
        : j.state === "completed" &&
            j.verdict?.result === "PASS" &&
            j.verification?.result === "PASS" &&
            j.baseline?.dirty === false &&
            j.baseline.head === task.head
          ? "pass"
          : "fail";
    return {
      index,
      repeat,
      candidate,
      job_id: j.job_id,
      grade,
      calls: j.routes.length,
      rounds: j.round,
      elapsed_ms: j.finished_at
        ? Date.parse(j.finished_at) - Date.parse(j.created_at)
        : null,
      binding: sha([
        j.preset_version_id,
        j.catalog_digest,
        j.policy_snapshot_id,
        j.model_policy_snapshot_id,
        j.snapshot.refs,
        j.acceptance,
        j.test_argv,
      ]),
    };
  });
  const groups = r.plan.tasks.map(({ family, split }, index) => {
    const arms = rows.filter((v) => v.index === index);
    const matched = new Set(arms.map((v) => v.binding)).size === 1;
    const delta = arms.reduce(
      (n, v) => n + (v.candidate ? 1 : -1) * v.calls,
      0,
    );
    return {
      index,
      family,
      split,
      matched,
      delta,
      pass: matched && delta <= 0 && arms.every((v) => v.grade === "pass"),
    };
  });
  return {
    quality: "INCONCLUSIVE",
    inference:
      "Paired operational gate only. No generalization claim or statistical superiority test.",
    result: groups.every((g) => g.pass) ? "PASS" : "FAIL",
    groups,
    rows,
    commitment: r.commitment,
    scope:
      "Preregistered clean local-only jobs, all arms passed and no extra aggregate calls per task required. Families are operator-declared.",
  };
}
export async function fingerprint(c: DB, p: string) {
  const target = await row(
    c,
    "select id,journal,workspace_revision,state from targets where workspace=$1",
    p,
  );
  const settings = (
    await c.query(
      "select kind,id,md5(data::text) as digest from settings where kind in ('alias','profile','preset') order by kind,id",
    )
  ).rows;
  const refs = (
    await c.query(
      "select id,revision,digest,state from lab where project_id=$1 and kind in ('skill','memory') order by id",
      [p],
    )
  ).rows;
  const { catalog } = await import("./config.ts");
  return sha([
    target,
    settings,
    refs,
    catalog.active(),
    process.env.TEST_ARGV ?? null,
    process.env.TEAM_CHECKS_JSON ?? null,
    process.env.TEAM_MODE ?? "qml",
  ]);
}
export async function advance(c: DB, x: any) {
  const r: Registry = x.data.registry;
  check(
    r && r.fingerprint === (await fingerprint(c, x.project_id)),
    "CAMPAIGN_DRIFT",
    409,
  );
  const n = r.ids.length;
  if (n)
    check(terminal((await job(c, r.ids[n - 1])).state), "ARM_PENDING", 409);
  if (n === r.budget) {
    const jobs = [];
    for (const id of r.ids) jobs.push(await job(c, id));
    x.data.utility = summarize(r, jobs, x);
    for (const [index, j] of jobs.entries()) {
      const trace = await observable(c, j);
      x.data.utility.rows[index].accounting = {
        trace_digest: trace.digest,
        tokens: trace.tokens,
        resources: trace.price,
        tool_operations: trace.operations.length,
        tool_elapsed_ms: trace.operations.every((o) => o.duration_ms !== null)
          ? trace.operations.reduce((s, o) => s + o.duration_ms, 0)
          : null,
        generation_elapsed_ms: trace.requests.every(
          (o) => o.duration_ms !== null,
        )
          ? trace.requests.reduce((s, o) => s + o.duration_ms, 0)
          : null,
        incomplete: trace.censored,
      };
    }
    return;
  }
  const { task: t, candidate } = slot(r, n);
  const target = await row(
    c,
    "select id from targets where workspace=$1",
    x.project_id,
  );
  const { create } = await import("./team.ts");
  const j = await create(
    c,
    {
      workspace_id: x.project_id,
      target_id: target.id,
      goal: t.goal,
      preset_id: t.preset_id,
      acceptance: t.acceptance,
      ...(candidate ? { canary_id: x.id } : {}),
    },
    { head: t.head, commitment: r.commitment, arm: n },
  );
  r.ids.push(j.job_id);
}
