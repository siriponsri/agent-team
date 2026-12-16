// Offline synthetic browser contract. All requests intercepted, including the built app.

import { testProof } from "../control/acceptance.ts";
import { hash } from "../control/store.ts";

export function fixture(scenario: string) {
  const data = new Map<string, unknown>();
  const id = "qa-new";
  const common = { job_id: id, workspace_id: "test", target_id: "fixture" };
  const created_at = "2026-01-10T04:00:00.000Z";
  const j: any = {
    ...common,
    created_at,
    goal: "DR QA",
    provider: "fixture",
    state: "completed",
    revision: 10,
    round: 1,
    session_id: "demo",
    baseline: { head: "abc" },
    policy_snapshot_id: "policy",
    catalog_digest: "catalog",
    check_plan: {
      rules: [
        {
          id: "time",
          kind: "test",
          expected: "convert hours to minutes",
          blocking: true,
          environment: "runner",
        },
      ],
      digest: "plan",
    },
    test_argv: ["node", "--test", "duration.test.mjs"],
    artifacts: [],
    finished_at: "2026-01-10T04:02:00.000Z",
  };
  const failed = scenario === "fail";
  if (failed) j.state = "failed";
  const log = failed
    ? "not ok 1 - convert hours to minutes\n# tests 3\n# pass 2\n# fail 1\n"
    : "ok 1 - convert hours to minutes\n# tests 3\n# pass 3\n# fail 0\n";
  const diff =
    "diff --git a/duration.mjs b/duration.mjs\n--- a/duration.mjs\n+++ b/duration.mjs\n";
  j.verification = testProof(
    log,
    { operation_id: "run", exit_code: failed ? 1 : 0, state: "completed" },
    j.test_argv,
    j,
    diff,
  );
  j.verdict = {
    result: failed ? "BLOCKED" : "PASS",
    checks: [
      { name: "tests", operation: "run", result: j.verification.result },
      { name: "diff", artifact: "patch", result: "PASS" },
    ],
  };
  function artifact(key: string, name: string, body: string, op?: string) {
    const a = {
      ...common,
      task_id: "review",
      artifact_id: key,
      name,
      origin: op ? "runner" : "coordinator",
      operation_id: op,
      size: Buffer.byteLength(body),
      sha256: hash(body),
      created_at: "2026-01-10T04:01:00.000Z",
    };
    j.artifacts.push(a);
    data.set(
      "/artifacts/" + key,
      scenario === "metadata" && key === "log" ? { ...a, job_id: "other" } : a,
    );
    data.set(
      "/artifacts/" + key + "/content",
      scenario === "corrupt" && key === "log"
        ? body.replace("pass 3", "pass 1")
        : body,
    );
  }
  artifact("log", "command-p.log", log, "run");
  artifact("patch", "changes-1.diff", diff, "diff");
  const r = {
    operations: [
      {
        id: "run",
        task_id: "review",
        tool: "terminal.start",
        outcome: "completed",
      },
      { id: "diff", task_id: "review", tool: "git.diff", outcome: "completed" },
    ],
    ...common,
    created_at,
    session_id: j.session_id,
    verification: j.verification,
    baseline: j.baseline,
    check_plan: j.check_plan,
    catalog: j.catalog_digest,
    test_argv: j.test_argv,
    evaluation: j.verdict,
    artifacts: j.artifacts,
    reported_at: "2026-01-10T04:01:00.000Z",
    repair_count: 1,
  };
  if (scenario === "wrong-op") r.operations[0].id = "previous";
  if (scenario === "wrong") r.job_id = "other";
  if (scenario === "stale") r.repair_count = 0;
  if (scenario === "old") r.reported_at = "2025-11-10T04:00:00Z";
  if (scenario !== "missing")
    artifact("report", "report.json", JSON.stringify(r));
  const old = {
    ...j,
    job_id: "qa-old",
    created_at: "2026-01-08T04:00:00Z",
    artifacts: [],
  };
  data.set("/jobs?limit=100", {
    items: scenario === "duplicate" ? [old] : [j],
    next_cursor: scenario === "duplicate" ? "1" : null,
  });
  data.set("/jobs?limit=100&cursor=1", { items: [j], next_cursor: null });
  data.set("/jobs/" + id, j);
  data.set("/jobs/qa-old", old);
  data.set("/auth/session", { csrf: "fixture", releaseScope: "coding" });
  return data;
}
