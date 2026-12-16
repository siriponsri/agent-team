import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  sha,
  encode,
  compile,
  verdict,
  campaign,
} from "../control/workflow.ts";
test("portable canonical vectors and invalid preimages", () => {
  for (const v of JSON.parse(
    readFileSync("schemas/hash-preimage-vectors.json", "utf8"),
  ).vectors) {
    assert.equal(sha(v.input), v.sha256);
    assert.equal(encode(v.input), v.canonical_utf8_text);
  }
  for (const v of [-0, Infinity, 1.3, { ไทย: true }])
    assert.throws(() => sha(v));
});
test("compiler refuses invalid topology and unbounded cycles", () => {
  for (const roles of [
    ["main", "backend", "reporter"],
    ["main", "main", "reporter"],
    ["main", "unknown", "reporter"],
  ])
    assert.throws(() => compile(roles));
  assert.throws(() => compile(["main", "reporter"], Infinity));
  const graph = compile(
    ["main", "frontend", "backend", "reviewer", "reporter"],
    2,
  );
  assert.deepEqual(graph.nodes[3].needs, ["frontend", "backend"]);
  assert.equal(graph.max_steps, 15);
  assert(
    campaign({ repairs: 0, parallel: true }, "seed", "selection", 1)
      .regressions > 0,
  );
});
test("self-declared tests and unresolved operations cannot pass", () => {
  const j = {
    tasks: [{ role: "backend" }],
    verification: { result: "PASS", exit_code: 0 },
    artifacts: [],
    acceptance: ["unit suite"],
  };
  assert.equal(
    verdict(j, [
      { tool: "git.status", outcome: "completed" },
      { outcome: "outcome_unknown" },
    ]).result,
    "BLOCKED",
  );
});
import { partition, preference, samples } from "../control/samples.ts";
test("grouped splits reject family and byte overlap even under renamed tasks", () => {
  const a = { family: "base", source: "x", purpose: "development" };
  for (const b of [
    { ...a, source: "y" },
    { ...a, family: "fork" },
  ])
    assert.throws(
      () => partition([a, { ...b, purpose: "holdout" }]),
      /LEAKAGE/,
    );
  assert(partition([a, { family: "other", source: "z", purpose: "holdout" }]));
});
test("objective-bound preference, proof lookup and per-rollout weighting", () => {
  const shared = { state: sha(1), policy: sha(2) },
    a = { ...shared, answer: "fixed", receipt: sha(3) },
    b = { ...shared, answer: "broken", receipt: sha(4) };
  const proof = new Map([
    [a.receipt, { ...shared, answer: sha(a.answer), score: 1 }],
    [b.receipt, { ...shared, answer: sha(b.answer), score: 0 }],
  ]);
  assert.equal(preference([a, b], proof).chosen.answer, "fixed");
  for (const x of [
    [b, a],
    [a, { ...b, state: sha(8) }],
    [a, { ...b, answer: "" }],
    [a, { ...b, answer: "forged" }],
  ])
    assert.throws(() => preference(x, proof));
  const sample = {
    request: "a",
    rollout: "r",
    policy: a.policy,
    selected: true,
    prefix: [1],
    tokens: [2],
    logprobs: [-1],
  };
  const batch = samples(
    [
      sample,
      { ...sample, request: "b", prefix: [1, 2] },
      { ...sample, request: "x", policy: sha(6) },
    ],
    a.policy,
  );
  assert.equal(batch.length, 2);
  assert.equal(
    batch.reduce((sum, x) => sum + x.weight, 0),
    1,
  );
  assert.throws(() => samples([sample, sample], a.policy));
});
import { evaluate } from "../runner/oracle.ts";
import { verifyProof } from "../control/proof.ts";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("independent disposable oracle binds challenge to an answer and discloses only signed verdict", () => {
  const dir = mkdtempSync(join(tmpdir(), "oracle-"));
  const keys = generateKeyPairSync("ed25519");
  const pk = keys.publicKey.export({ format: "pem", type: "spki" }).toString();
  const sk = keys.privateKey
    .export({ format: "pem", type: "pkcs8" })
    .toString();
  try {
    for (const answer of [
      "42",
      "41",
      'import("node:fs")',
      "git log",
      "curl localhost",
    ]) {
      const r = {
        id: randomUUID(),
        experiment: sha(1),
        project_id: "p",
        input: sha(answer),
        proposal: sha(2),
        split: "oracle",
        task: 0,
        expires: Date.now() + 30000,
      };
      const proof = evaluate(r, answer, sk, dir);
      assert.equal(verifyProof(r, proof, pk), answer === "42");
      assert.throws(() =>
        verifyProof(r, { ...proof, passed: !proof.passed }, pk),
      );
      assert.throws(() =>
        verifyProof({ ...r, project_id: "other" }, proof, pk),
      );
      assert.throws(() => evaluate(r, answer, sk, dir));
      assert.deepEqual(Object.keys(proof), [
        "challenge",
        "passed",
        "signature",
      ]);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import { available } from "../control/workflow.ts";
test("admission reserves one lane per active job and per measured profile", () => {
  const profiles = [
    { digest: "a", concurrency: 2 },
    { digest: "b", concurrency: 1 },
  ];
  assert(available(profiles, [["a", "a"]]));
  assert(!available(profiles, [["a"], ["a"]]));
  assert(!available(profiles, [["b"]]));
  assert(!available([], []));
});
