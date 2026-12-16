import { check, job, type DB } from "./store.ts";
import { sha } from "./workflow.ts";
import { z } from "zod";
// Gate advisory workflow changes by repeated actual job evidence. Synthetic
// evidence remains useful in local mode and is never mixed with live runs.
export async function utility(c: DB, release: any, input: any) {
  const pairs = z
    .array(
      z.strictObject({ baseline_id: z.string(), candidate_id: z.string() }),
    )
    .min(2)
    .max(64)
    .parse(input);
  const ids = new Set<string>();
  const observations: any[] = [];
  for (const pair of pairs) {
    const a = await job(c, pair.baseline_id),
      b = await job(c, pair.candidate_id);
    for (const j of [a, b]) {
      check(
        !ids.has(j.job_id) &&
          j.workspace_id === release.project_id &&
          j.mode === (process.env.TEAM_MODE || "qml") &&
          j.state === "completed" &&
          j.baseline?.dirty === false &&
          j.verdict?.result === "PASS" &&
          j.verification?.result === "PASS" &&
          j.model_policy_id === "local-only",
        "INVALID_PAIR",
        409,
      );
      ids.add(j.job_id);
    }
    const identity = (j: any) =>
      sha([
        j.baseline.head,
        j.preset_version_id,
        j.goal,
        j.catalog_digest,
        j.model_policy_snapshot_id,
        j.policy_snapshot_id,
        j.acceptance,
        j.test_argv,
        j.snapshot.refs,
      ]);
    check(
      identity(a) === identity(b) &&
        a.snapshot.release === release.data.previous &&
        b.snapshot.release === release.id &&
        b.snapshot.manifest === release.digest &&
        b.canary_id === release.id,
      "PAIR_MISMATCH",
      409,
    );
    const costs = (j: any) => ({
      id: j.job_id,
      rounds: j.round,
      calls: j.routes.length,
      usage: j.routes.map((v: any) => v.usage ?? null),
      time_ms: Date.parse(j.finished_at) - Date.parse(j.created_at),
    });
    observations.push({
      task: identity(a),
      baseline: costs(a),
      candidate: costs(b),
    });
  }
  const tasks = new Set(observations.map((v) => v.task));
  const groups = Array.from(tasks, (task) => {
    const rows = observations.filter((v) => v.task === task);
    check(rows.length >= 2, "INSUFFICIENT_REPETITIONS");
    return {
      task,
      n: rows.length,
      success: rows.length,
      lower95_ppm: Math.floor(1e6 / (1 + 3.8416 / rows.length)),
      extra_calls: rows.reduce(
        (s, v) => s + v.candidate.calls - v.baseline.calls,
        0,
      ),
    };
  });
  return {
    result: groups.some((g) => g.extra_calls > 0) ? "FAIL" : "PASS",
    observations,
    groups,
    scope:
      "matched submitted successful jobs only, no generalization or superiority claim",
    interval: "Wilson lower bound, conditional on submitted sample",
  };
}
