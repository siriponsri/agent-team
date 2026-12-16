import { check, hash } from "./store.ts";
export function encode(x: any): string {
  if (Array.isArray(x)) return "[" + x.map(encode).join(",") + "]";
  if (x !== null && typeof x === "object") {
    const keys = Object.keys(x).sort();
    check(
      keys.every((k) => /^[ -~]+$/.test(k)),
      "INVALID_KEY",
    );
    return (
      "{" +
      keys.map((k) => JSON.stringify(k) + ":" + encode(x[k])).join(",") +
      "}"
    );
  }
  check(
    x === null ||
      ["boolean", "string"].includes(typeof x) ||
      (Number.isSafeInteger(x) && !Object.is(x, -0)),
    "INVALID_SCALAR",
  );
  return JSON.stringify(x);
}
export const sha = (x: any) => hash(encode(x));
const writers = ["frontend", "backend"];
export function compile(roles: string[], repairs = 1, parallel = true) {
  const allowed = ["main", "planner", ...writers, "reviewer", "reporter"];
  check(
    roles.length >= 2 &&
      roles[0] === "main" &&
      roles.at(-1) === "reporter" &&
      roles.every(
        (r, n) =>
          allowed.includes(r) &&
          (!n || allowed.indexOf(r) > allowed.indexOf(roles[n - 1])),
      ),
    "INVALID_TOPOLOGY",
  );
  const split = writers.every((r) => roles.includes(r));
  check(
    !roles.some((r) => writers.includes(r)) || roles.includes("reviewer"),
    "MISSING_REVIEW",
  );
  check(
    Number.isInteger(repairs) && repairs >= 0 && repairs <= 4,
    "UNBOUNDED_LOOP",
  );
  const nodes = roles.map((role, n) => {
    const needs = n ? [roles[n - 1]] : [];
    if (split && parallel && role === "backend") needs[0] = roles[n - 2];
    if (split && role === "reviewer") needs.splice(0, 1, ...writers);
    return {
      role,
      needs,
      isolated: split && writers.includes(role),
      contract:
        role === "reviewer"
          ? "combined-test"
          : role === "reporter"
            ? "receipts"
            : "handoff",
    };
  });
  return {
    nodes,
    repairs,
    parallel,
    max_steps: roles.length * (repairs + 1),
    digest: sha({ nodes, repairs, parallel }),
  };
}
export function verdict(j: any, ops: any[]) {
  const ready = ops.every((o) =>
    ["completed", "failed", "cancelled", "not_accepted"].includes(o.outcome),
  );
  const test = j.verification;
  const observed = (tool: string, op?: string) =>
    ops.find(
      (o) =>
        o.tool === tool && o.outcome === "completed" && (!op || op === o.id),
    );
  const tested =
    test?.result === "PASS" &&
    test.exit_code === 0 &&
    observed("terminal.start", test.operation_id) &&
    j.artifacts.some(
      (a: any) =>
        a.operation_id === test.operation_id &&
        a.name.endsWith(".log") &&
        a.size,
    );
  const changed = j.artifacts.find(
    (a: any) =>
      a.name === "changes-" + j.round + ".diff" &&
      a.size &&
      observed("git.diff", a.operation_id),
  );
  const checks: any[] = [
    {
      name: "receipts",
      result: ready && observed("git.status") ? "PASS" : "UNRESOLVED",
    },
  ];
  if (j.tasks.some((t: any) => writers.includes(t.role))) {
    checks.push(
      {
        name: "diff",
        result: changed ? "PASS" : "NOT_RUN",
        artifact: changed?.artifact_id,
      },
      {
        name: "tests",
        result: tested ? "PASS" : test?.result === "FAIL" ? "FAIL" : "NOT_RUN",
        operation: test?.operation_id,
      },
    );
  }
  for (const name of j.acceptance) {
    const op = name.startsWith("tool:") ? observed(name.slice(5)) : null;
    const a = name.startsWith("artifact:")
      ? j.artifacts.find((v: any) => v.name === name.slice(9) && v.size)
      : null;
    const pass =
      op ||
      a ||
      (name === "tests" && tested) ||
      (name === "diff" && changed) ||
      !/^(tests$|diff$|tool:|artifact:)/.test(name)&&j.owner_checks?.[hash(name)] ===
        sha(
          j.artifacts
            .filter((v: any) => v.name !== "report.json")
            .map((v: any) => v.sha256),
        );
    checks.push({
      name,
      result: pass ? "PASS" : "NOT_RUN",
      operation: op?.id,
      artifact: a?.artifact_id,
    });
  }
  return {
    checks,
    result: checks.every((c) => c.result === "PASS") ? "PASS" : "BLOCKED",
    diagnostics: checks
      .filter((c) => c.result !== "PASS")
      .map((c) => ({
        category:
          c.result === "FAIL"
            ? "incorrect_verification"
            : "missing_verification",
        check: c.name,
      })),
  };
}
// The candidate is data. Only the trusted compiler runs here. The salt and oracle never enter the worker prompt.
export function campaign(
  patch: any,
  salt: string,
  split: string,
  seed: number,
) {
  const results: any[] = [];
  const start = performance.now();
  for (let group = 0; group < 8; group++)
    for (let repeat = 0; repeat < 3; repeat++) {
      const key = sha([salt, split, seed, group, repeat]);
      const dual = parseInt(key[0], 16) % 2 === 0;
      const need = group % 3;
      const roles = [
        "main",
        ...(dual ? ["frontend"] : []),
        "backend",
        "reviewer",
        "reporter",
      ];
      const run = (repairs: number, parallel: boolean) => {
        const plan = compile(roles, repairs, parallel);
        const review = plan.nodes.find((n) => n.role === "reviewer")!;
        const valid =
          review.needs.includes("backend") &&
          (!dual || review.needs.includes("frontend"));
        return {
          pass: valid && repairs >= need,
          steps: roles.length + Math.min(need, repairs) * (dual ? 3 : 2),
          graph: plan.digest,
        };
      };
      results.push({
        case_id: key,
        repeat,
        group,
        baseline: run(1, true),
        candidate: run(patch.repairs, patch.parallel),
      });
    }
  const regressions = results.filter(
    (r) => r.baseline.pass && !r.candidate.pass,
  ).length;
  const wins = results.filter(
    (r) => !r.baseline.pass && r.candidate.pass,
  ).length;
  return {
    split,
    scope: "compiler-recovery-only",
    results,
    regressions,
    wins,
    elapsed_us: Math.ceil((performance.now() - start) * 1000),
    quality: "NOT_RUN",
    uncertainty: "synthetic grouped cases, no inference to model utility",
    steps: results.reduce(
      (n, r) => n + r.baseline.steps + r.candidate.steps,
      0,
    ),
  };
}

// Reserve once per job and profile. Multiple roles in one job use that slot in sequence.
export function available(
  profiles: { digest: string; concurrency: number }[],
  running: string[][],
) {
  return (
    profiles.length > 0 &&
    profiles.every(
      (p) =>
        p.digest &&
        Number.isSafeInteger(p.concurrency) &&
        p.concurrency >
          running.filter((group) => group.includes(p.digest)).length,
    )
  );
}
