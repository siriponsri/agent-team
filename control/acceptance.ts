import { z } from "zod";
import { canonical, hash, check, type DB } from "./store.ts";
const id = z.string().regex(/^[a-zA-Z0-9._-]{1,100}$/);
export const rule = z
  .strictObject({
    id,
    kind: z.enum([
      "test",
      "artifact",
      "browser",
      "diff",
      "forbidden",
      "owner",
      "file",
      "json",
    ]),
    expected: z.string().trim().min(1).max(512),
    environment: z.enum(["runner", "target"]).default("runner"),
    blocking: z.boolean().default(true),
    sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    pointer: z
      .string()
      .regex(/^(?:\/(?:[^~]|~[01])*)?$/)
      .max(500)
      .optional(),
    equals: z.json().optional(),
  })
  .refine(
    (r) =>
      (r.kind === "file") === (r.sha256 !== undefined) &&
      (r.kind === "json") === (r.pointer !== undefined) &&
      (r.kind === "json") === (r.equals !== undefined) &&
      (!["json", "file"].includes(r.kind) ||
        !/(?:^\/|\\|:|(?:^|\/)\.\.?(?:\/|$))/.test(r.expected)),
    "invalid oracle contract",
  );
export function acceptancePlan(preset: string) {
  const policies = z
    .record(id, z.array(rule).max(40))
    .parse(JSON.parse(process.env.TEAM_CHECKS_JSON || "{}"));
  const rules = [...(policies.all || []), ...(policies[preset] || [])];
  check(
    rules.every(
      (r) =>
        !["artifact-integrity", "source-binding", "test-receipt"].includes(
          r.id,
        ),
    ),
    "RESERVED_CHECK",
  );
  check(
    new Set(rules.map((v) => v.id)).size === rules.length,
    "DUPLICATE_CHECK",
  );
  // A named terminal check requires an independent statement of expected output.
  check(
    !rules.some(
      (r) => r.blocking && r.environment === "runner" && r.kind === "test",
    ) ||
      rules.some(
        (r) =>
          r.blocking &&
          r.environment === "runner" &&
          ["file", "json"].includes(r.kind),
      ),
    "INDEPENDENT_ORACLE_REQUIRED",
  );
  return { version: 1, rules, digest: canonical(rules) };
}
export function testProof(
  text: string,
  status: any,
  argv: string[],
  j: any,
  diff: string,
) {
  const clean = text.replace(/\x1b\[[0-9;]*m/g, "");
  const count = (p: RegExp) => Number(clean.match(p)?.[1] || 0);
  const passed =
    count(/^(?:ℹ |# )pass (\d+)\s*$/m) ||
    count(/\b(\d+) passed\b/) ||
    count(/^(?:Tests:.*?)(\d+) passed/m);
  const discovered = count(/^(?:ℹ |# )tests (\d+)\s*$/m) || passed;
  const fail =
    status.state !== "completed" ||
    status.exit_code !== 0 ||
    count(/^(?:ℹ |# )fail (\d+)/m) > 0;
  const names = clean
    .split("\n")
    .filter(
      (x) =>
        /^(?:✔ |ok \d+ - |PASS |.*::[^ ]+ PASSED)/.test(x) &&
        !/# (?:SKIP|TODO)/i.test(x),
    );
  const tests = j.check_plan.rules.filter(
    (v: any) => v.kind === "test" && v.blocking && v.environment === "runner",
  );
  const matched = j.check_plan.rules
    .filter(
      (v: any) =>
        v.kind === "test" &&
        names.some(
          (x) =>
            x
              .replace(/^(?:✔ |ok \d+ - |PASS )/, "")
              .replace(/ (?:\([\d.]+m?s\)|PASSED.*)$/, "")
              .trim() === v.expected,
        ),
    )
    .map((v: any) => v.id);
  const source = hash(diff);
  return {
    operation_id: status.operation_id,
    exit_code: status.exit_code,
    source,
    head: j.baseline.head,
    environment: canonical([
      j.target_id,
      j.workspace_id,
      j.policy_snapshot_id,
      j.catalog_digest,
    ]),
    command: canonical(argv),
    policy: j.check_plan.digest,
    output: hash(text),
    discovered,
    passed,
    matched,
    failure_signature: hash(
      [
        status.exit_code,
        ...clean
          .split("\n")
          .filter((s) => /^(?:not ok |Error|Assertion|✖ )/.test(s))
          .map((s) => s.replace(/\d+\.\d+ms/g, "ms")),
      ].join("\n"),
    ),
    result: fail
      ? "FAIL"
      : passed &&
          discovered >= passed &&
          tests.every((x: any) => matched.includes(x.id))
        ? "PASS"
        : "NOT_RUN",
  };
}
export function evaluate(
  j: any,
  ops: any[],
  diff: string,
  actual: string,
  valid: boolean,
  observations: Map<string, any> = new Map(),
) {
  const v = j.verification,
    write = j.tasks.some((t: any) => ["backend", "frontend"].includes(t.role));
  const checks: any[] = [];
  const test = ops.find((x) => x.id === v?.operation_id);
  const bound =
    write &&
    v?.source === actual &&
    hash(diff) === actual &&
    v.head === j.baseline.head &&
    v.policy === j.check_plan.digest &&
    v.environment ===
      canonical([
        j.target_id,
        j.workspace_id,
        j.policy_snapshot_id,
        j.catalog_digest,
      ]) &&
    v.command === canonical(j.test_argv) &&
    test?.argv &&
    canonical(test.argv) === v.command &&
    test.outcome === "completed" &&
    j.artifacts.some(
      (a: any) =>
        a.operation_id === test.id && a.sha256 === v.output && a.size > 0,
    );
  const add = (id: string, result: string, info: any = {}) =>
    checks.push({
      id,
      name: id,
      blocking: true,
      environment: "runner",
      result,
      ...info,
    });
  add("artifact-integrity", valid ? "PASS" : "FAIL");
  add("source-binding", actual === hash(diff) ? "PASS" : "FAIL", {
    digest: actual,
  });
  if (write)
    add(
      "test-receipt",
      bound && v.result === "PASS" && v.passed > 0 ? "PASS" : "FAIL",
      { operation: v?.operation_id || null },
    );
  check(
    j.check_plan.digest === canonical(j.check_plan.rules),
    "POLICY_CHANGED",
  );
  for (const r of j.check_plan.rules) {
    const a = j.artifacts.find((x: any) => x.name === r.expected && x.size > 0);
    if (["file", "json"].includes(r.kind)) {
      const o = observations.get(r.id);
      const op = ops.find(
        (v) =>
          v.id === o?._operation_id &&
          v.tool === "workspace.read" &&
          v.worktree_id === "main" &&
          v.outcome === "completed" &&
          v.task_id === j.tasks.at(-1)?.task_id,
      );
      const result =
        r.environment === "target"
          ? "NOT_RUN"
          : !op || !valid || actual !== hash(diff)
            ? "BLOCKED"
            : fileOracle(r, o);
      add(r.id, result, {
        kind: r.kind,
        environment: r.environment,
        blocking: r.blocking,
        operation: op?.id ?? null,
        digest: o?.digest ?? null,
        policy: j.check_plan.digest,
        source: actual,
      });
      continue;
    }
    const result =
      r.environment === "target"
        ? "NOT_RUN"
        : r.kind === "test"
          ? bound && v.result === "PASS" && v.matched.includes(r.id)
            ? "PASS"
            : "NOT_RUN"
          : r.kind === "browser"
            ? a &&
              a.mime_type === "image/png" &&
              ops.some(
                (o) =>
                  o.id === a.operation_id &&
                  o.tool === "browser.inspect" &&
                  o.outcome === "completed" &&
                  o.passed === true,
              )
              ? "PASS"
              : "NOT_RUN"
            : r.kind === "artifact"
              ? a && valid
                ? "PASS"
                : "NOT_RUN"
              : r.kind === "diff"
                ? diff.includes(r.expected)
                  ? "PASS"
                  : "FAIL"
                : r.kind === "forbidden"
                  ? diff.includes(r.expected)
                    ? "FAIL"
                    : "PASS"
                  : r.kind === "owner" &&
                      j.acceptance?.includes(r.expected) &&
                      j.verdict?.checks?.some(
                        (x: any) =>
                          x.name === r.expected && x.result === "PASS",
                      )
                    ? "PASS"
                    : "NOT_RUN";
    add(r.id, result, {
      kind: r.kind,
      environment: r.environment,
      blocking: r.blocking,
      artifact: a?.artifact_id || null,
      source: actual,
    });
  }
  return checks;
}
export async function readEvidence(c: DB, j: any) {
  const { rows } = await c.query(
    "select id,metadata,content from artifacts where job=$1",
    [j.job_id],
  );
  const by = new Map(rows.map((r) => [r.id, r]));
  const valid = j.artifacts.every((a: any) => {
    const r = by.get(a.artifact_id);
    return (
      r &&
      canonical(r.metadata) === canonical(a) &&
      hash(r.content) === a.sha256 &&
      a.size === r.content.length
    );
  });
  const art = j.artifacts.findLast(
    (a: any) => a.name === "changes-" + j.round + ".diff",
  );
  return {
    valid,
    diff: by.get(art?.artifact_id)?.content.toString("utf8") ?? "",
  };
}
// Compare tracked evaluator hunks, including deletions, moves and mode changes.
export function lockedTests(after: string) {
  const selected = (text: string) =>
    text.split(/^diff --git /m).filter((part) => {
      const h = part.split("\n")[0];
      return (
        /(?:^|[/ ._-])(?:tests?|spec|__tests__|evaluators?|oracles?)(?:[./ _-]|$)/i.test(
          h,
        ) && !part.split("\n")[1]?.startsWith("new file mode ")
      );
    });
  return canonical(selected(after));
}

// Trusted control-plane assertions operate on bytes read independently by the
// reporter. No executable, evaluator or expectation is loaded from the project.
export function fileOracle(rule: any, read: any) {
  if (!read || read.path !== rule.expected || read.type !== "file")
    return "FAIL";
  if (rule.kind === "file")
    return read.digest === "sha256:" + rule.sha256 ? "PASS" : "FAIL";
  if (
    read.next !== null ||
    read.binary ||
    typeof read.content !== "string" ||
    read.digest !== "sha256:" + hash(read.content)
  )
    return "FAIL";
  try {
    let v = JSON.parse(read.content);
    for (const item of rule.pointer.split("/").slice(1)) {
      const k = item.replace(/~1/g, "/").replace(/~0/g, "~");
      if (
        v === null ||
        typeof v !== "object" ||
        !Object.hasOwn(v, k) ||
        (Array.isArray(v) && !/^(0|[1-9][0-9]*)$/.test(k))
      )
        return "FAIL";
      v = v[k];
    }
    return canonical(v) === canonical(rule.equals) ? "PASS" : "FAIL";
  } catch {
    return "FAIL";
  }
}
export function outcome(checks: any[]) {
  const gates = checks.filter((c) => c.blocking !== false);
  if (
    gates.some(
      (c) =>
        c.result !== "PASS" &&
        !(c.environment === "target" && c.result === "NOT_RUN"),
    )
  )
    return "blocked";
  if (gates.some((c) => c.result !== "PASS")) return "pending-target";
  // A successful local command can demonstrate execution, but cannot certify
  // a product by printing TAP lines, owner prose or a model answer.
  return gates.some((c) => ["json", "file"].includes(c.kind))
    ? "accepted"
    : "unspecified";
}
