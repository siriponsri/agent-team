import { register, slot, summarize } from "../control/campaign.ts";
import assert from "node:assert/strict";
import test from "node:test";
const tasks = ["holdout", "selection"].map((split, i) => ({
  split,
  goal: split,
  family: "family" + i,
  head: String(i).repeat(40),
}));
const release = {
  id: "new",
  project_id: "p",
  digest: "d",
  data: { previous: null },
};
function armSet() {
  const r = register({ tasks, repeats: 2 }, "f");
  const jobs = Array.from({ length: r.budget }, (_, i) => {
    r.ids.push(String(i));
    const { task, candidate } = slot(r, i);
    return {
      job_id: String(i),
      workspace_id: "p",
      ...task,
      mode: process.env.TEAM_MODE || "qml",
      model_policy_id: "local-only",
      snapshot: {
        release: candidate ? "new" : null,
        manifest: candidate ? "d" : null,
        refs: [],
      },
      state: "completed",
      verification: { result: "PASS" },
      verdict: { result: "PASS" },
      baseline: { dirty: false, head: task.head },
      routes: ["main"],
      round: 0,
      preset_version_id: "v",
      catalog_digest: "c",
      policy_snapshot_id: "a",
      model_policy_snapshot_id: "b",
      test_argv: ["node"],
    };
  });
  return { r, jobs };
}
test("precommitted budget, counterbalance and disjoint holdout", () => {
  const { r, jobs } = armSet();
  assert.equal(r.budget, 8);
  assert.equal(slot(r, 0).task.split, "selection");
  assert.deepEqual(
    jobs.map((j) => j.snapshot.release),
    [null, "new", "new", null, null, "new", "new", null],
  );
  assert.equal(summarize(r, jobs, release).result, "PASS");
  assert.throws(
    () =>
      register(
        {
          tasks: [tasks[0], { ...tasks[1], family: tasks[0].family }],
          repeats: 2,
        },
        "f",
      ),
    /LEAKAGE/,
  );
  assert.throws(() => summarize(r, jobs.slice(1), release), /INVALID_CAMPAIGN/);
  r.ids[1] = r.ids[0];
  assert.throws(() => summarize(r, jobs, release), /INVALID_CAMPAIGN/);
});
test("failures, censorship, drift and cost regressions never improve score", () => {
  for (const patch of [
    { state: "cancelled" },
    { state: "failed" },
    { catalog_digest: "other" },
    { routes: ["main", "main"] },
    { baseline: { dirty: true } },
  ]) {
    const { r, jobs } = armSet();
    Object.assign(jobs[6], patch);
    const result = summarize(r, jobs, release);
    assert.equal(result.rows.length, 8);
    assert.equal(result.result, "FAIL");
    if (patch.state === "cancelled")
      assert.equal(result.rows[6].grade, "censored");
  }
});
test("SC01 cross-split ancestry, template, seed, artifact, near-duplicate goal and consumed holdout", () => {
  const source = tasks.map((t, i) => ({
    ...t,
    provenance: {
      ancestry: [String(i + 2).repeat(40)],
      template: "stem" + i,
      seed: "seed" + i,
      expected: [String(i + 4).repeat(64)],
    },
  }));
  const r = register({ tasks: source, repeats: 2 }, "f");
  assert.equal(r.protocol.audit.declared, true);
  for (const key of ["ancestry", "template", "seed", "expected"] as const) {
    const changed = structuredClone(source);
    Object.assign(changed[0].provenance, { [key]: source[1].provenance[key] });
    assert.throws(
      () => register({ tasks: changed, repeats: 2 }, "f"),
      /SPLIT_LEAKAGE/,
    );
  }
  assert.throws(
    () =>
      register(
        {
          tasks: source.map((v, i) => ({ ...v, goal: "Fix: release " + i })),
          repeats: 2,
        },
        "f",
      ),
    /SPLIT_LEAKAGE/,
  );
  assert.throws(
    () =>
      register({ tasks: source, repeats: 2 }, "f", null, null, r.plan.tasks),
    /SPLIT_LEAKAGE/,
  );
});
test("SC01 orphan root can identify itself without leaking across splits", () => {
  const plan = tasks.map((t, i) => ({
    ...t,
    provenance: {
      ancestry: [t.head],
      template: "task" + i,
      seed: "s" + i,
      expected: [String(i).repeat(64)],
    },
  }));
  const registry = register({ tasks: plan, repeats: 2 }, "fixture");
  assert.deepEqual(registry.protocol.audit.hits, []);
  assert.equal(registry.protocol.audit.declared, true);
});
