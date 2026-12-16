import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { read } from "../runner/files.ts";
import { canonical, hash } from "../control/store.ts";
import {
  rule,
  evaluate,
  outcome,
  readEvidence,
  testProof,
} from "../control/acceptance.ts";

test("SC03 immutable reporter file and data contract, forged receipt and source drift", (t) => {
  const root = mkdtempSync(join(tmpdir(), "accepted-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const expected = "result.json";
  const text = JSON.stringify({ "invoice/item": [{ price: 42 }] });
  const rules = [
    rule.parse({
      id: "invoice",
      kind: "json",
      expected,
      pointer: "/invoice~1item/0/price",
      equals: 42,
    }),
    rule.parse({ id: "hash", kind: "file", expected, sha256: hash(text) }),
    rule.parse({
      id: "after",
      kind: "test",
      environment: "target",
      expected: "test",
      blocking: false,
    }),
  ];
  const j = {
    tasks: [{ role: "reporter", task_id: "r" }],
    artifacts: [],
    check_plan: { rules, digest: canonical(rules) },
  };
  const assess = (actor = "r", current = "a") => {
    const ops = rules.map((v) => ({
      id: v.id,
      tool: "workspace.read",
      worktree_id: "main",
      outcome: "completed",
      task_id: actor,
    }));
    const inputs = new Map(
      rules.map((v) => [
        v.id,
        { ...read(root, expected), _operation_id: v.id },
      ]),
    );
    return outcome(evaluate(j, ops, "a", hash(current), true, inputs));
  };
  writeFileSync(join(root, expected), text);
  assert.equal(assess(), "accepted");
  assert.equal(assess("writer"), "blocked");
  assert.equal(assess("r", "b"), "blocked");
  rules[2].blocking = true;
  assert.throws(() => assess(), /POLICY_CHANGED/);
  j.check_plan.digest = canonical(rules);
  assert.equal(assess(), "pending-target");
  writeFileSync(join(root, expected), text.replace("42", "43"));
  assert.equal(assess(), "blocked");
  assert.throws(() =>
    rule.parse({
      id: "x",
      kind: "file",
      expected: "../invalid",
      sha256: hash(text),
    }),
  );
});
test("SC03 TAP alone is insufficient for product approval, skipped and unrelated names stay unverified", () => {
  const rules = [rule.parse({ id: "scope", kind: "test", expected: "pay" })];
  const j = {
    baseline: { head: "x" },
    target_id: "t",
    workspace_id: "w",
    policy_snapshot_id: "p",
    catalog_digest: "c",
    check_plan: { rules, digest: canonical(rules) },
  };
  const check = (name: string) =>
    testProof(
      "ok 1 - " + name + "\n# pass 1",
      { exit_code: 0, state: "completed", operation_id: "op" },
      ["node", "--test"],
      j,
      "a",
    );
  assert.equal(check("payment").result, "NOT_RUN");
  assert.equal(check("pay # SKIP").result, "NOT_RUN");
  assert.equal(
    outcome([{ kind: "test", result: check("pay").result }]),
    "unspecified",
  );
});
test("SC03 corrupted or absent evidence is not accepted", async () => {
  const a = {
    name: "changes-0.diff",
    artifact_id: "e",
    size: 3,
    sha256: hash("abc"),
  };
  const run = (rows: any[]) =>
    readEvidence({ query: async () => ({ rows }) } as any, {
      job_id: "j",
      artifacts: [a],
      round: 0,
    });
  assert.equal((await run([])).valid, false);
  assert.equal(
    (await run([{ id: "e", metadata: a, content: Buffer.from("bad") }])).valid,
    false,
  );
  assert.equal(
    (await run([{ id: "e", metadata: a, content: Buffer.from("abc") }])).valid,
    true,
  );
});
test("SC03 a blocking named terminal test needs an independent oracle pinned at submission", async () => {
  const { acceptancePlan } = await import("../control/acceptance.ts");
  const before = process.env.TEAM_CHECKS_JSON;
  try {
    const r: any[] = [{ id: "test", kind: "test", expected: "invoice" }];
    process.env.TEAM_CHECKS_JSON = JSON.stringify({ all: r });
    assert.throws(
      () => acceptancePlan("example"),
      /INDEPENDENT_ORACLE_REQUIRED/,
    );
    r.push({
      id: "assertion",
      kind: "json",
      expected: "invoice.json",
      pointer: "/total",
      equals: 42,
    });
    process.env.TEAM_CHECKS_JSON = JSON.stringify({ all: r });
    const frozen = acceptancePlan("example");
    r[1].equals = 43;
    process.env.TEAM_CHECKS_JSON = JSON.stringify({ all: r });
    assert.notEqual(acceptancePlan("example").digest, frozen.digest);
    assert.equal(frozen.rules[1].equals, 42);
  } finally {
    if (before === undefined) delete process.env.TEAM_CHECKS_JSON;
    else process.env.TEAM_CHECKS_JSON = before;
  }
});
