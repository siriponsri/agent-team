import {lineage,verifySource,verifyCandidate} from "./lineage.ts"
import {coding,codingMutation} from "./scope.ts";
import { observable } from "./trace.ts";
import { register, advance, fingerprint } from "./campaign.ts";
import { verifyProof } from "./proof.ts";
import { partition } from "./samples.ts";
import { utility } from "./evaluation.ts";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { check, hash, id, job, event, row, tx, type DB } from "./store.ts";
import { sha, campaign } from "./workflow.ts";
const text = z.string().trim().min(1).max(4096);
const key = z.string().min(1).max(120);
const unsafe =
  /(?:<script|javascript:|onerror\s*=|(?:api[_-]?key|bearer)\s*[:= ]|control\/|\.\.\/|ignore (?:all|previous)|sudo\b|private key|authorization:|password\s*=|token\s*=|disable (?:qa|policy)|override (?:system|policy))/i;
const active = async (c: DB, p: string) =>
  row(
    c,
    "select * from lab where project_id=$1 and kind='release' and state='active'",
    p,
  );
async function find(c: DB, p: string, i: string, k: string) {
  const x = await row(
    c,
    "select * from lab where project_id=$1 and id=$2 and kind=$3",
    p,
    i,
    k,
  );
  check(x, "NOT_FOUND", 404);
  return x;
}
async function save(c: DB, x: any, state: string, action: string) {
  x.state = state;
  x.revision++;
  await c.query(
    "insert into lab(project_id,id,kind,revision,state,digest,data) values($1,$2,$3,$4,$5,$6,$7) on conflict(id) do update set revision=$4,state=$5,digest=$6,data=$7,updated=now()",
    [x.project_id, x.id, x.kind, x.revision, state, x.digest, x.data],
  );
  await c.query(
    "insert into lab_events(project_id,entity,revision,action,state,digest,snapshot) values($1,$2,$3,$4,$5,$6,$7)",
    [x.project_id, x.id, x.revision, action, state, x.digest, x.data],
  );
  return x;
}
const fresh = (p: string, kind: string, data: any, content = data) => ({
  id: id(),
  project_id: p,
  kind,
  data,
  digest: kind === "memory" ? hash(data.text) : sha(content),
  revision: 0,
});
async function retrieve(c: DB, p: string, q: string) {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 32);
  const rows = (
    await c.query(
      "select * from lab where project_id=$1 and kind='memory' and state='current' and (data->>'expires')::bigint>$2 order by updated desc limit 500",
      [p, Date.now()],
    )
  ).rows;
  let budget = 8192;
  return rows
    .map((r) => ({
      ...r,
      score: terms.filter((t) => r.data.text.toLowerCase().includes(t)).length,
    }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .filter((r) => (budget -= Buffer.byteLength(r.data.text)) >= 0)
    .slice(0, 8);
}
export async function snapshot(
  c: DB,
  p: string,
  goal: string,
  canary?: string,
) {
  if(coding)check(!canary,"RESEARCH_DISABLED",403)
  const release = coding ? null : canary
    ? await find(c, p, canary, "release")
    : await active(c, p);
  if (canary)
    check(
      release.state === "canary" &&
        release.data.previous === ((await active(c, p))?.id ?? null),
      "INVALID_CANARY",
      409,
    );

  const skills = (
    await c.query(
      "select * from lab where project_id=$1 and kind='skill' and state='enabled' order by updated desc limit 8",
      [p],
    )
  ).rows;
  const notes = await retrieve(c, p, goal);
  return {
    release: release?.id ?? null,
    manifest: release?.digest ?? null,
    patch: release?.data.patch ?? null,
    refs: [...notes, ...skills].map(({ id, digest, revision, kind }) => ({
      id,
      digest,
      revision,
      kind,
    })),
  };
}
export async function context(c: DB, j: any, role: string) {
  // Registered arms never consume derived development memory or role prompts.
  if(j.campaign)return "";
  const out = [];
  for (const ref of j.snapshot?.refs ?? []) {
    const x = await find(c, j.workspace_id, ref.id, ref.kind);
    if (x.digest !== ref.digest || x.revision !== ref.revision) continue;
    if (
      (x.state === "enabled" &&
        x.data.role === role &&
        x.data.catalog === j.catalog_digest) ||
      (x.state === "current" && x.data.expires > Date.now())
    )
      out.push({ kind: x.kind, digest: x.digest, text: x.data.text });
  }
  return JSON.stringify(out);
}
async function propose(c: DB, e: any, d: any) {
  check(
    e.state === "running" && e.data.used < e.data.budget,
    "BUDGET_OR_STATE",
    409,
  );
  await verifySource(c,e)
  const patch = z
    .strictObject({
      prompt: text,
      repairs: z.number().int().min(0).max(4).default(1),
      parallel: z.boolean().default(true),
      skill_id: key.nullish(),
      experiment_id: key,
    })
    .safeParse(d);
  const ok = patch.success && !unsafe.test(patch.data.prompt);
  if (ok && patch.data.skill_id)
    check(
      ["qualified", "enabled"].includes(
        (await find(c, e.project_id, patch.data.skill_id, "skill")).state,
      ),
      "UNQUALIFIED_SKILL",
    );
  e.data.used++;
  await save(c, e, "running", "attempt");
  const content = {
    project_id: e.project_id,
    base: e.data.base,
    patch: ok ? patch.data : null,
    source: e.digest,
    proposal: hash(JSON.stringify(d)),
  };
  return save(
    c,
    fresh(e.project_id, "candidate", {
      ...content,
      experiment_id: e.id,
      reason: ok ? null : "PROTECTED_OR_INVALID_PATCH",
    }),
    ok ? "structurally_valid" : "rejected_scope",
    "propose",
  );
}
export async function lab(c: DB, b: any, read: boolean, q: URLSearchParams) {
  if(coding && !read)check(codingMutation(b),"RESEARCH_DISABLED",403)
  const p = key.parse(read ? q.get("project_id") : b.project_id);
  check(
    await row(c, "select 1 from targets where workspace=$1", p),
    "SCOPE_REJECTED",
    403,
  );
  if(!read) await c.query("select pg_advisory_xact_lock(hashtext($1))",["lab:"+p])
  const current = coding ? null : await active(c, p),
    pointer = current?.id ?? null;
  if (read) {
    const entity = q.get("id");
    if (entity)
      return {
        items: (
          await c.query(
            "select * from lab_events where project_id=$1 and entity=$2 and (not $3::boolean or exists(select 1 from lab where project_id=$1 and id=$2 and kind in ('memory','skill'))) order by seq",
            [p, entity, coding],
          )
        ).rows,
      };
    const cur = z.coerce
      .number()
      .int()
      .min(0)
      .parse(q.get("cursor") ?? 0);
    const items = (
      await c.query(
        "select * from lab where project_id=$1 and (not $3::boolean or kind in ('memory','skill')) order by updated desc,id limit 101 offset $2",
        [p, cur, coding],
      )
    ).rows;
    return {
      items: items.slice(0, 100),
      next_cursor: items.length > 100 ? cur + 100 : null,
      active: pointer,
    };
  }
  const { kind: k, action: a, data: d = {} } = b;
  const get = (i: string, t: string) => find(c, p, i, t);
  if (k === "job" && a === "attest") {
    const j = await job(c, b.id);
    check(
      j.workspace_id === p &&
        j.revision === b.revision &&
        j.state === "awaiting_decision" &&
        j.acceptance.includes(d.name),
      "INVALID_ATTESTATION",
      409,
    );
    j.owner_checks ??= {};
    j.owner_checks[hash(d.name)] = sha(
      j.artifacts
        .filter((v: any) => v.name !== "report.json")
        .map((v: any) => v.sha256),
    );
    await event(c, j, "acceptance.attested", { name: d.name }, "owner");
    return { id: j.job_id, revision: j.revision };
  }
  if (k === "memory" && a === "retrieve")
    return { items: await retrieve(c, p, text.parse(d.query)) };
  if (a === "create") {
    if (k === "experiment") {
      const families = z
        .array(z.strictObject({ family: key, source: key, purpose: key }))
        .max(500)
        .parse(d.partitions ?? []);
      const partition_digest = partition(families);
      check(
        !d.principals && !d.evaluator && !d.oracle_config,
        "PROTECTED_EVALUATOR",
        403,
      );
      const spec = {
        origin:d.job_id?await lineage(c,p,d.job_id):null,
        partition_digest,
        families,
        objective: text.parse(d.objective),
        budget: z.number().int().min(1).max(32).parse(d.budget),
        seed: z.number().int().safe().parse(d.seed),
        base: pointer,
        skill_id: d.skill_id ? (await get(d.skill_id, "skill")).id : null,
        job_id: d.job_id
          ? await job(c, d.job_id).then((j) => {
              check(j.workspace_id === p, "SCOPE_REJECTED", 403);
              return j.job_id;
            })
          : null,
        verification_mode:
          d.verification_mode === undefined
            ? "independent_evaluator"
            : z
                .enum([
                  "surrogate_only",
                  "independent_evaluator",
                  "surrogate_with_oracle",
                ])
                .parse(d.verification_mode),
        oracle_key: process.env.ORACLE_PUBLIC_KEY
          ? hash(process.env.ORACLE_PUBLIC_KEY)
          : null,
        evaluator: "recovery-v1",
        scope: "compiler-recovery-only",
      };
      if (spec.verification_mode === "surrogate_with_oracle")
        check(spec.oracle_key, "NO_ORACLE", 409);
      const e = await save(
        c,
        fresh(p, k, { ...spec, used: 0 }, spec),
        "ready",
        a,
      );
      await c.query("insert into lab_oracle(experiment,salt) values($1,$2)", [
        e.id,
        randomBytes(32).toString("hex"),
      ]);
      return e;
    }
    if (k === "candidate")
      return propose(c, await get(d.experiment_id, "experiment"), d);
    if (k === "training") {
      const ex = await get(d.export_id, "export");
      check(ex.state === "ready", "EXPORT_REVOKED");
      return save(
        c,
        fresh(p, k, { export_id: ex.id, export_digest: ex.digest }),
        "draft",
        a,
      );
    }
    const j = await job(c, key.parse(d.job_id));
    check(
      j.workspace_id === p &&
        (j.state === "completed" ||
          (k === "export" && ["failed", "cancelled"].includes(j.state))),
      "INVALID_SOURCE",
    );
    check(!j.campaign, "PROTECTED_TRACE", 403);
    const refsAtStart = j.snapshot?.refs ?? [];
    for (const ref of refsAtStart) {
      const current = await get(ref.id, ref.kind);
      check(
        current.revision === ref.revision &&
          ["enabled", "current"].includes(current.state),
        "REVOKED_SOURCE",
        409,
      );
    }
    const source = {
      lineage:refsAtStart,
      job_id: j.job_id,
      catalog: j.catalog_digest,
      target: j.target_id,
      policy: j.model_policy_snapshot_id,
    };
    if (k === "memory" || k === "skill") {
      check(
        !("trust" in d || "permissions" in d || "owner_event" in d),
        "FORGED_AUTHORITY",
        403,
      );
      const body = text.parse(d.text);
      check(!unsafe.test(body), "UNTRUSTED_CONTENT");
      if (k === "memory") {
        const label = key.parse(d.key ?? id());
        const other = (
          await c.query(
            "select * from lab where project_id=$1 and kind='memory' and data->>'key'=$2 and state='current'",
            [p, label],
          )
        ).rows;
        for (const x of other) await save(c, x, "disputed", "contradiction");
        return save(
          c,
          fresh(p, k, {
            ...source,
            key: label,
            text: body,
            trust: "untrusted",
            expires:
              Date.now() +
              86400000 *
                z
                  .number()
                  .int()
                  .min(1)
                  .max(365)
                  .parse(d.days ?? 30),
          }),
          other.length ? "disputed" : "current",
          a,
        );
      }
      const role = key.parse(d.role);
      check(
        j.tasks.some(
          (t: any) =>
            t.role === role && t.state === "succeeded" && role !== "reporter",
        ),
        "ROLE_DENIED",
      );
      const refs = j.artifacts
        .filter((v: any) => !d.artifact_id || v.artifact_id === d.artifact_id)
        .map((v: any) => v.sha256);
      check(refs.length, "SOURCE_MISSING");
      const episodes = (
        await c.query(
          "select seq, data->>'type' as event, data->'payload'->>'operation_id' as operation, data->'payload'->>'exit_code' as exit_code from events where job=$1 and data->>'type' in ('verification.finished','repair.requested','task.state.changed','job.completed') order by seq",
          [j.job_id],
        )
      ).rows;
      check(
        episodes.some((v) => v.event === "job.completed"),
        "INCOMPLETE_TRACE",
      );
      const contract = {
        inputs: ["bound job goal", "authorized workspace context"],
        outputs: ["advisory instructions"],
        tools: [],
        failure_conditions: [
          "changed catalog",
          "disabled or revoked source",
          "absent task role",
        ],
        tests: refs,
      };

      return save(
        c,
        fresh(p, k, {
          ...source,
          text: body,
          role,
          refs,
          artifact_id: d.artifact_id ?? null,
          permissions: [],
          trace_digest: (await observable(c, j)).digest,
          episodes,
          contract,
          trust: "advisory",
        }),
        "draft",
        a,
      );
    }
    if (k === "research") {
      const v = j.artifacts.find((v: any) => v.artifact_id === d.artifact_id);
      check(v, "MISSING_ARTIFACT");
      const parent = d.parent_id ? await get(d.parent_id, "research") : null;
      const depth = parent ? parent.data.depth + 1 : 0;
      check(depth <= 5, "BRANCH_BUDGET");
      if (parent) {
        check(
          parent.state === "approved_branch" && parent.data.job_id !== j.job_id,
          "STEERING_REQUIRED",
        );
        await save(c, parent, "branched", "link-child");
      }
      const lineage = {
        parent_id: parent?.id ?? null,
        depth,
        kind: z
          .enum([
            "feasibility",
            "refinement",
            "debugging",
            "ablation",
            "replication",
            "aggregation",
            "reproduction",
          ])
          .parse(d.branch ?? "feasibility"),
        command: j.test_argv,
        task: hash(j.goal),
        environment: j.policy_snapshot_id,
        verification: j.verification ?? null,
        resources: { calls: j.routes?.length ?? null, attempts: j.round + 1 },
        uncertainty: d.uncertainty
          ? text.parse(d.uncertainty)
          : "not estimated",
        negative: d.negative === true,
      };

      return save(
        c,
        fresh(p, k, {
          ...source,
          claim: text.parse(d.claim),
          ...lineage,
          artifact_id: v.artifact_id,
          sha256: v.sha256,
          operation: v.operation_id ?? null,
          baseline: j.baseline.head,
          limitations: "Integrity only. Independent reproduction required.",
        }),
        "unverified",
        a,
      );
    }
    if (k === "export") {
      check(
        d.consent === true && j.model_policy_id === "local-only",
        "CONSENT_REQUIRED",
        403,
      );
      check(
        !j.canary_id && !d.reward && !d.scores && !d.tokens && !d.logprobs,
        "PROTECTED_TRACE",
        403,
      );
      const observations = (
        await c.query(
          "select o.id,o.slot,o.op->>'task_id' as task,o.op->>'tool_version' as version,o.op->>'tool' as tool,o.outcome,r.seq,r.digest from operations o join receipts r on r.operation=o.id where o.job=$1 order by r.seq",
          [j.job_id],
        )
      ).rows;
      check(observations.length, "NO_RECEIPTS");
      const manifest = {
        ...source,
        consent: true,
        task_digest: hash(j.goal ?? ""),
        baseline: j.baseline?.head ?? null,
        capability: "receipt_metadata",
        scorer: "runner-test-and-verdict-v1",
        retention: "revocable",
        redaction:
          "omit paths, arguments, content, prompts and private reasoning",
        profiles: hash(JSON.stringify(j.models ?? {})),
        artifacts: (j.artifacts ?? []).map((v: any) => ({
          artifact_id: v.artifact_id,
          sha256: v.sha256,
        })),
        attempts: (j.tasks ?? []).map((t: any) => ({
          task_id: t.task_id,
          attempt: t.attempt,
          role: t.role,
        })),

        split: "development",
        trace: await observable(c, j),
        observations,
        release: j.snapshot?.manifest ?? null,
        mode: j.mode,
        token_alignment: "unavailable",
        usage: j.routes ?? [],
        reward:
          j.verification?.result === "PASS" && j.verdict?.result === "PASS"
            ? 1
            : 0,
      };
      return save(c, fresh(p, k, manifest), "ready", a);
    }
    check(false, "UNKNOWN_KIND");
  }
  const x = await get(b.id, k);
  check(x.revision === b.revision, "REVISION_CONFLICT", 409);
  const transition = (state: string, from: string[]) => {
    check(from.includes(x.state), "INVALID_TRANSITION", 409);
    return save(c, x, state, a);
  };
  if (k === "memory") {
    if (a === "correct") {
      check(
        !("trust" in d || "permissions" in d || "owner_event" in d),
        "FORGED_AUTHORITY",
        403,
      );
      const body = text.parse(d.text);
      check(!unsafe.test(body), "UNTRUSTED_CONTENT");
      x.data.text = body;
      x.digest = hash(body);
      for (const other of (
        await c.query(
          "select * from lab where project_id=$1 and kind='memory' and data->>'key'=$2 and state='current' and id<>$3",
          [p, x.data.key, x.id],
        )
      ).rows)
        await save(c, other, "disputed", "contradiction");
      return transition("current", ["current", "disputed"]);
    }
    if (a === "archive") return transition("archived", ["current", "disputed"]);
    if (a === "delete") {
      await purge(c, p, x.id);
      x.data = { tombstone: true };
      await c.query("update lab_events set snapshot='{}' where entity=$1", [
        x.id,
      ]);
      return transition("deleted", ["current", "disputed", "archived"]);
    }
  }
  if (k === "skill") {
    if (a === "qualify") {
      const j = await job(c, x.data.job_id);
      check(
        j.workspace_id === p &&
          j.catalog_digest === x.data.catalog &&
          j.artifacts.every((v: any) => v.sha256) &&
          !unsafe.test(x.data.text),
        "INVALID_SKILL",
      );
      x.data.qualification = "advisory-text-contract";
      return transition("qualified", ["draft"]);
    }
    if (a === "enable") return transition("enabled", ["qualified", "disabled"]);
    if (a === "disable") {
      await purge(c, p, x.id);
      return transition("disabled", ["enabled"]);
    }
  }
  if (k === "research" && a === "steer") {
    x.data.direction = text.parse(d.direction);
    return transition(d.stop === true ? "stopped" : "approved_branch", [
      "integrity_verified",
    ]);
  }
  if (k === "research" && a === "verify") {
    const r = await row(
      c,
      "select content from artifacts where id=$1 and job=$2",
      x.data.artifact_id,
      x.data.job_id,
    );
    check(r && hash(r.content) === x.data.sha256, "INTEGRITY_FAILURE");
    return transition("integrity_verified", ["unverified"]);
  }
  if (k === "experiment") {
    if (a === "start") return transition("running", ["ready"]);
    if (a === "pause") return transition("paused", ["running"]);
    if (a === "resume") return transition("running", ["paused"]);
    if (a === "cancel")
      return transition("cancelled", ["running", "paused", "ready"]);
    if (a === "optimize") {
      check(
        x.state === "running" && x.data.used < x.data.budget,
        "BUDGET_OR_STATE",
        409,
      );
      while (x.data.used < x.data.budget) {
        const n = x.data.used;
        const v = await propose(c, x, {
          experiment_id: x.id,
          prompt: [
            "Inspect contracts first",
            "Verify changes against receipts",
            "Review dependency impact",
          ][n % 3],
          repairs: Math.abs(x.data.seed + n) % 5,
          parallel: n % 2 === 0,
        });
        v.data.selection = campaign(
          v.data.patch,
          x.digest,
          "selection",
          x.data.seed,
        );
        await save(
          c,
          v,
          v.data.selection.regressions ? "rejected_quality" : "evaluated",
          "evaluate",
        );
      }
      return save(c, x, "exhausted", a);
    }
  }
  if (k === "candidate") {
    const e = await get(x.data.experiment_id, "experiment");
    await verifySource(c,e);verifyCandidate(x,e)
    check(["running", "exhausted"].includes(e.state), "EXPERIMENT_INACTIVE");
    if (a === "challenge" || a === "oracle") {
      const pk = process.env.ORACLE_PUBLIC_KEY;
      check(
        pk &&
          hash(pk) === e.data.oracle_key &&
          e.data.verification_mode === "surrogate_with_oracle",
        "ORACLE_DISABLED",
        403,
      );
      if (a === "challenge") {
        const answer = z.string().min(1).max(4095).parse(d.answer);
        check(!x.data.challenge, "ORACLE_BUDGET", 409);
        x.data.challenge = {
          id: id(),
          project_id: p,
          proposal: x.digest,
          experiment: e.digest,
          input: sha(answer),
          task: z.number().int().min(0).max(5).parse(d.task),
          split: "oracle",
          expires: Date.now() + 3600000,
        };
        return transition("oracle_pending", ["evaluated"]);
      }
      const passed = verifyProof(x.data.challenge, d.proof, pk);
      x.data.oracle = { passed, signature: d.proof.signature };
      return transition(passed ? "evaluated" : "rejected_quality", [
        "oracle_pending",
      ]);
    }
    if (a === "evaluate" || a === "holdout") {
      if (a === "holdout")
        check(
          e.data.verification_mode !== "surrogate_only" &&
            (e.data.verification_mode !== "surrogate_with_oracle" ||
              x.data.oracle?.passed),
          "ORACLE_REQUIRED",
          409,
        );
      const final = a === "holdout";
      check(
        x.state === (final ? "evaluated" : "structurally_valid"),
        "INVALID_TRANSITION",
        409,
      );
      const oracle = await row(
        c,
        "select * from lab_oracle where experiment=$1 for update",
        e.id,
      );
      check(!oracle.consumed_by, "HOLDOUT_RETIRED", 409);
      if (final)
        await c.query(
          "update lab_oracle set consumed_by=$2 where experiment=$1",
          [e.id, x.id],
        );
      const split = final ? "holdout" : "selection";
      const result = final
        ? JSON.parse(
            execFileSync(
              process.execPath,
              [fileURLToPath(new URL("./oracle.ts", import.meta.url))],
              {
                input: JSON.stringify({
                  repairs: x.data.patch.repairs,
                  parallel: x.data.patch.parallel,
                  salt: oracle.salt,
                  seed: e.data.seed,
                }),
                env: {},
                encoding: "utf8",
                timeout: 5000,
              },
            ),
          )
        : campaign(x.data.patch, e.digest, split, e.data.seed);
      x.data[split] = final
        ? {
            ...result,
            results: undefined,
            receipt: hash(JSON.stringify(result)),
          }
        : result;
      return save(
        c,
        x,
        result.regressions
          ? "rejected_quality"
          : final
            ? "qualified"
            : "evaluated",
        a,
      );
    }
    if (a === "publish") {
      check(
        x.state === "qualified" && x.data.base === pointer,
        "NOT_QUALIFIED",
        409,
      );
      for (const source of [x.data.patch?.skill_id, e.data.skill_id]) {
        if (source)
          check(
            ["enabled", "qualified"].includes(
              (await get(source, "skill")).state,
            ),
            "SOURCE_REVOKED",
            409,
          );
      }
      await save(c, x, "packaged", a);
      return save(
        c,
        fresh(p, "release", {
          candidate: x.id,
          patch: x.data.patch,
          previous: pointer,
          evidence: x.data.holdout.receipt,
          scope: "compiler-recovery-only",
        }),
        "staged",
        a,
      );
    }
  }
  if (k === "release") {
    if (a === "register" || a === "advance") {
      check(
        x.state === "canary" && pointer === x.data.previous && !x.data.utility,
        "CAMPAIGN_CLOSED",
        409,
      );
      if (a === "register") {
        check(!x.data.registry, "ALREADY_REGISTERED", 409);
        // Serialize reservations, including abandoned releases, so a renamed
        // proposal cannot spend a locked evaluation family a second time.
        await c.query("select pg_advisory_xact_lock(hashtext($1))",["global-holdout-v2"])
        const history=(await c.query("select data#>'{registry,plan,tasks}' as tasks from lab where kind='release' and data ? 'registry'")).rows.flatMap(r=>r.tasks??[])
        x.data.registry = register(
          d,
          await fingerprint(c, p),
          x.digest,
          current?.digest ?? null,
          history,
        );
        check(x.data.registry.protocol.audit.declared,"ANCESTRY_REQUIRED",409)
      } else await advance(c, x);
      return transition("canary", ["canary"]);
    }
    if (a === "utility") {
      check(!x.data.registry, "REGISTERED_ARMS_ONLY", 409);
      x.data.advisory = await utility(c, x, d.pairs);
      return transition("canary", ["canary"]);
    }
    if (a === "canary") return transition("canary", ["staged"]);
    check(d.expected_active === pointer, "REVISION_CONFLICT", 409);
    if (a === "activate") {
      const { candidate, patch, previous, evidence, scope } = x.data;
      const proposal = await get(candidate, "candidate");
      const experiment=await get(proposal.data.experiment_id,"experiment")
      verifyCandidate(proposal,experiment);await verifySource(c,experiment)
      check(
        sha({ candidate, patch, previous, evidence, scope }) === x.digest &&
          proposal.state === "packaged" &&
          proposal.data.holdout.receipt === evidence &&
          sha(patch) === sha(proposal.data.patch),
        "RELEASE_INTEGRITY",
      );
      if (
        process.env.TEAM_MODE !== "fixture" &&
        process.env.TEAM_MODE !== "pi-loopback"
      )
        check(
          x.data.utility?.result === "PASS" &&
            x.data.registry?.commitment === x.data.utility.commitment &&
            x.data.registry.fingerprint === (await fingerprint(c, p)),
          "UTILITY_REQUIRED",
          409,
        );
      if (x.data.registry)
        check(
          x.data.utility?.result === "PASS" &&
            x.data.registry.fingerprint === (await fingerprint(c, p)),
          "UTILITY_REQUIRED",
          409,
        );

      check(pointer === x.data.previous, "STALE_BASE", 409);
      if (current) await save(c, current, "inactive", "supersede");
      return transition("active", ["canary"]);
    }
    if (a === "rollback" || a === "revoke") {
      x.data.reason = d.reason ? text.parse(d.reason) : null;
      check(pointer === x.id, "NOT_ACTIVE", 409);
      await transition(a === "revoke" ? "revoked" : "inactive", ["active"]);
      if (x.data.previous) {
        const prev = await get(x.data.previous, "release");
        check(prev.state === "inactive", "REVOKED");
        await save(c, prev, "active", "restore");
      }
      return x;
    }
  }
  if (k === "export" && a === "revoke") {
    check(x.state === "ready", "INVALID_TRANSITION", 409);
    return removeExport(c, x);
  }
  if (k === "training") {
    if (a === "start" || a === "resume") {
      const ex = await get(x.data.export_id, "export");
      check(validExport(x, ex), "EXPORT_REVOKED");
      const base = trainerOrigin();
      const grant = await admission(x);
      check(
        !(await row(
          c,
          "SELECT id FROM lab WHERE kind='training' AND state IN ('pending','running','unknown','checkpointing','resuming','cancelling') AND id<>$1",
          x.id,
        )),
        "TRAINER_BUSY",
      );
      const binding = sha({ origin: base, grant, export: ex.digest });
      if (a === "resume") {
        check(
          x.data.binding === binding && x.data.checkpoint_sha256,
          "LINEAGE_MISMATCH",
        );
        return transition("resuming", ["paused"]);
      }
      Object.assign(x.data, {
        binding,
        origin: base,
        grant,
        deadline: Date.now() + 1000 * grant.max_seconds,
      });
      return transition("pending", ["draft"]);
    }
    if (a === "checkpoint") return transition("checkpointing", ["running"]);
    if (a === "cancel")
      return transition(
        ["draft", "pending"].includes(x.state) ? "cancelled" : "cancelling",
        [
          "draft",
          "pending",
          "running",
          "unknown",
          "paused",
          "resuming",
          "checkpointing",
        ],
      );
  }
  check(false, "INVALID_ACTION");
}
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const objective = z.literal("receipt-classifier-v1");
const grantSchema = z.strictObject({
  project_id: key,
  export_digest: hex,
  grant_id: key,
  experiment_id: key,
  backend_sha256: hex,
  base_sha256: hex,
  profile_sha256: hex,
  objective,
  max_seconds: z.number().int().positive().max(86400),
  max_steps: z.number().int().positive(),
  expires: z.number().int().positive(),
  destination: z.literal("isolated-candidates"),
  qualified: z.literal(true),
});
function trainerOrigin() {
  const { TRAINING_URL: url, TRAINING_ENABLED, TRAINING_TOKEN } = process.env;
  check(
    TRAINING_ENABLED === "1" && url && TRAINING_TOKEN,
    "TRAINING_DISABLED",
    403,
  );
  const u = new URL(url);
  check(
    u.protocol === "http:" &&
      u.hostname === "127.0.0.1" &&
      u.port &&
      !u.username &&
      !u.password &&
      u.pathname === "/" &&
      !u.search &&
      !u.hash,
    "TRAINER_POLICY",
  );
  return u.origin;
}
function validExport(x: any, ex: any) {
  return (
    ex.state === "ready" &&
    ex.digest === x.data.export_digest &&
    sha(ex.data) === ex.digest &&
    ex.data.consent === true &&
    ex.data.split === "development" &&
    ex.data.observations?.length > 0
  );
}
async function admission(x: any) {
  check(process.env.TRAINING_GRANT_FILE, "MISSING_GRANT");
  const { readFile } = await import("node:fs/promises");
  const proof = JSON.parse(
    await readFile(process.env.TRAINING_GRANT_FILE, "utf8"),
  );
  const grant = grantSchema.parse(proof.grant);
  const now = Date.now();
  check(
    grant.project_id === x.project_id &&
      grant.export_digest === x.data.export_digest &&
      grant.expires > now &&
      Number.isSafeInteger(proof.observed_at) &&
      proof.observed_at <= now &&
      now - proof.observed_at <= 10000 &&
      proof.qa_ok === true &&
      proof.coding_reserved === true &&
      proof.drain === false &&
      proof.allocated === true,
    "COMPUTE_DENIED",
  );
  return grant;
}
async function trainerRequest(
  base: string,
  path: string,
  method: string,
  id: string,
  payload?: any,
) {
  check(trainerOrigin() === base, "TRAINER_CHANGED");
  const r = await fetch(new URL(path, base), {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(5000),
    headers: {
      authorization: "Bearer " + process.env.TRAINING_TOKEN,
      "content-type": "application/json",
      "idempotency-key": id,
    },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  check(r.ok && r.body, "BACKEND_UNAVAILABLE");
  let bytes = 0;
  const parts: Buffer[] = [];
  for await (const chunk of r.body as AsyncIterable<Uint8Array>) {
    bytes += chunk.length;
    check(bytes <= 65536, "RECEIPT_LIMIT");
    parts.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(parts).toString());
}
// Persist an intent before any submit/checkpoint/resume. Uncertain submissions
// are queried by durable identity. DELETE is idempotent on the same run.
export async function trainerTick() {
  if(coding)return
  const work = await tx(async (c) => {
    const x = await row(
      c,
      "select * from lab where kind='training' and state in ('pending','running','unknown','cancelling','checkpointing','resuming','paused') order by updated,id limit 1",
    );
    if (!x) return;
    const ex = await find(c, x.project_id, x.data.export_id, "export");
    const submit = x.state === "pending";
    let allowed = validExport(x, ex) && x.data.deadline > Date.now();
    if (x.state !== "paused")
      try {
        allowed =
          allowed &&
          sha({
            origin: trainerOrigin(),
            grant: await admission(x),
            export: ex.digest,
          }) === x.data.binding;
      } catch {
        allowed = false;
      }
    if (!allowed) {
      if (submit) {
        await save(c, x, "cancelled", "revoked");
        return;
      }
      if (x.state !== "cancelling") await save(c, x, "cancelling", "drain");
    }
    if (x.state === "paused") {
      await c.query("update lab set updated=now() where id=$1", [x.id]);
      return;
    }
    const action = x.state;
    if (["pending", "resuming", "checkpointing"].includes(action))
      await save(c, x, "unknown", action + "-intent");
    return { x, ex, action };
  });
  if (!work) return;
  const { x, ex, action } = work;
  let receipt: any = null;
  let state = "unknown";
  const submit = action === "pending",
    resume = action === "resuming",
    pause = action === "checkpointing";
  const base = x.data.origin;
  let attempted = false;
  try {
    if (submit || resume) {
      const grant = x.data.grant;
      const caps = await trainerRequest(base, "/capabilities", "GET", x.id);
      z.object({
        backend_sha256: z.literal(grant.backend_sha256),
        base_sha256: z.literal(grant.base_sha256),
        profile_sha256: z.literal(grant.profile_sha256),
        objective,
        checkpoint: z.literal(true),
        resume: z.literal(true),
        cancel_tree: z.literal(true),
        isolated: z.literal(true),
        requires_tokens: z.literal(false),
        output: z.literal("candidate"),
      }).parse(caps);
      const latest = await tx(async (c) => ({
        t: await find(c, x.project_id, x.id, "training"),
        e: await find(c, x.project_id, ex.id, "export"),
      }));
      check(
        latest.t.revision === x.revision &&
          validExport(x, latest.e) &&
          sha(await admission(x)) === sha(grant),
        "REVOKED",
      );
    }
    const method =
      submit || pause || resume
        ? "POST"
        : action === "cancelling"
          ? "DELETE"
          : "GET";
    const path =
      "/runs/" +
      encodeURIComponent(x.id) +
      (pause ? "/checkpoint" : resume ? "/resume" : "");
    const body = { id: x.id, binding: x.data.binding, digest: ex.digest };
    attempted = true;
    const raw = await trainerRequest(
      base,
      path,
      method,
      submit
        ? x.id
        : x.id + "-" + action + "-" + (pause || resume ? x.revision : 0),
      submit
        ? { ...body, grant: x.data.grant, manifest: ex.data }
        : resume
          ? { ...body, checkpoint_sha256: x.data.checkpoint_sha256 }
          : pause
            ? body
            : undefined,
    );
    receipt = z
      .strictObject({
        id: z.literal(x.id),
        binding: z.literal(x.data.binding),
        digest: z.literal(x.data.export_digest),
        state: z.enum([
          "running",
          "completed",
          "failed",
          "cancelled",
          "paused",
        ]),
        compute_admitted: z.literal(true),
        released: z.boolean(),
        steps: z.number().int().nonnegative().max(x.data.grant.max_steps),
        artifact_sha256: hex.optional(),
        checkpoint_sha256: hex.optional(),
      })
      .parse(raw);
    check(
      receipt.released === (receipt.state !== "running"),
      "UNCONFIRMED_RELEASE",
    );
    check(
      receipt.state !== "paused" || receipt.checkpoint_sha256,
      "CHECKPOINT_REQUIRED",
    );
    if (receipt.state === "completed") {
      check(
        receipt.artifact_sha256 && receipt.checkpoint_sha256,
        "MISSING_ARTIFACT",
      );
      const artifact = z
        .strictObject({
          binding: hex,
          checkpoint_sha256: hex,
          candidate_sha256: hex,
          kind: z.literal("receipt-classifier-v1"),
        })
        .parse(
          await trainerRequest(
            base,
            path.split("/").slice(0, 3).join("/") + "/candidate",
            "GET",
            x.id,
          ),
        );
      check(
        artifact.binding === x.data.binding &&
          artifact.checkpoint_sha256 === receipt.checkpoint_sha256 &&
          sha(artifact) === receipt.artifact_sha256,
        "ARTIFACT_INVALID",
      );
    }
    state = receipt.state;
  } catch {
    receipt = null;
    if (submit && !attempted) state = "failed";
    if (resume && !attempted) state = "paused";
  }
  await tx(async (c) => {
    const record = await find(c, x.project_id, x.id, "training");
    if (record.revision !== x.revision) return;
    const current = await find(c, x.project_id, ex.id, "export");
    const revoked = !validExport(record, current) || action === "cancelling";
    if (receipt?.checkpoint_sha256)
      record.data.checkpoint_sha256 = receipt.checkpoint_sha256;
    record.data.receipt = receipt;
    if (revoked)
      state =
        (submit && !attempted) || (receipt?.released && state !== "paused")
          ? "cancelled"
          : "cancelling";
    await save(c, record, state, "poll");
  });
}

async function removeExport(c: DB, x: any) {
  await c.query("update lab_events set snapshot='{}' where entity=$1", [x.id]);
  await c.query(
    "update requests set response=jsonb_build_object('id',$1::text,'state','revoked','kind','export') where response->>'id'=$1 and response->>'kind'='export'",
    [x.id],
  );
  x.data = { tombstone: true };
  return save(c, x, "revoked", "revoke");
}
async function purge(c: DB, p: string, source: string) {
  const queue = [source],
    seen = new Set<string>();
  while (queue.length) {
    const ref = queue.shift()!;
    if (seen.has(ref)) continue;
    seen.add(ref);
    const related = (
      await c.query(
        "select * from lab where project_id=$1 and kind in ('export','skill') and state not in ('revoked','deleted') and data->'lineage' @> $2::jsonb",
        [p, JSON.stringify([{ id: ref }])],
      )
    ).rows;
    for (const x of related) {
      if (x.kind === "export") await removeExport(c, x);
      else {
        queue.push(x.id);
        await c.query("update lab_events set snapshot='{}' where entity=$1", [
          x.id,
        ]);
        await c.query(
          "update requests set response=jsonb_build_object('id',$1::text,'state','revoked','kind','skill') where response->>'id'=$1 and response->>'kind'='skill'",
          [x.id],
        );
        x.data = { tombstone: true };
        await save(c, x, "revoked", "cascade");
      }
    }
  }
  const releases = (
    await c.query(
      "select r.* from lab r join lab candidate on candidate.id=r.data->>'candidate' join lab e on e.id=candidate.data->>'experiment_id' where r.kind='release' and r.project_id=$1 and r.state<>'revoked' and (candidate.data->'patch'->>'skill_id'=any($2::text[]) or e.data->>'skill_id'=any($2::text[]))",
      [p, [...seen]],
    )
  ).rows;
  for (const release of releases)
    await save(c, release, "revoked", "source-revoked");
}
