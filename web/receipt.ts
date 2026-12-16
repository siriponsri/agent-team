import { call, endpoint, type Row } from "./api.tsx";

function ensure(ok: unknown): asserts ok {
  if (!ok) throw Error("Unverified receipt");
}
function one(items: Row[], predicate: (r: Row) => boolean) {
  const found = items.filter(predicate);
  ensure(found.length === 1);
  return found[0];
}
function json(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(json).join(",") + "]";
  if (value && typeof value === "object")
    return (
      "{" +
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => JSON.stringify(k) + ":" + json(v))
        .join(",") +
      "}"
    );
  return JSON.stringify(value);
}
async function sha(data: ArrayBuffer) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", data)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}
const digest = async (body: unknown) =>
  "sha256:" + (await sha(new TextEncoder().encode(json({ body })).buffer));
const id = (s: unknown) => typeof s === "string" && /^[a-zA-Z0-9_-]+$/.test(s);
async function content(job: string, a: Row) {
  ensure(
    id(a.artifact_id) &&
      a.job_id === job &&
      Number.isSafeInteger(a.size) &&
      a.size > 0 &&
      a.size <= 4194304,
  );
  const url = "/artifacts/" + a.artifact_id;
  const meta = await call(url);
  for (const k of [
    "job_id",
    "artifact_id",
    "name",
    "operation_id",
    "sha256",
    "size",
    "task_id",
  ])
    ensure(meta[k] === a[k]);
  const res = await fetch(endpoint + url + "/content", {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  ensure(res.ok && res.body);
  const reader = res.body.getReader(),
    bytes = new Uint8Array(a.size);
  let n = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes.set(value, n);
      n += value.length;
    }
  } finally {
    await reader.cancel();
  }
  ensure(n === a.size && (await sha(bytes.buffer)) === a.sha256);
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}
export async function receipt(selected: Row) {
  const job = selected.job_id;
  ensure(id(job));
  const url = "/jobs/" + job;
  const j = await call(url);
  for (const k of ["job_id", "created_at", "goal", "workspace_id", "revision"])
    ensure(j[k] === selected[k] && j[k] != null);
  ensure(
    ["completed", "failed"].includes(j.state) && Number.isSafeInteger(j.round),
  );
  const report = one(j.artifacts, (a) => a.name === "report.json");
  const r = JSON.parse(await content(job, report));
  for (const k of [
    "job_id",
    "created_at",
    "workspace_id",
    "target_id",
    "session_id",
  ])
    ensure(j[k] && r[k] === j[k]);
  ensure(
    r.repair_count === j.round &&
      r.catalog === j.catalog_digest &&
      r.baseline?.head === j.baseline?.head,
  );
  const at = Date.parse(r.reported_at);
  ensure(at >= Date.parse(j.created_at) && at <= Date.now() + 10000);
  const v = j.verification;
  ensure(
    v &&
      id(v.operation_id) &&
      json(r.verification) === json(v) &&
      json(r.evaluation) === json(j.verdict),
  );
  ensure(
    v.head &&
      v.head === j.baseline.head &&
      v.policy &&
      v.policy === j.check_plan.digest &&
      r.check_plan.digest === v.policy,
  );
  ensure(
    Array.isArray(j.test_argv) &&
      j.test_argv.length &&
      j.test_argv.every((x: unknown) => typeof x === "string"),
  );
  ensure(
    json(r.test_argv) === json(j.test_argv) &&
      v.command === (await digest(j.test_argv)),
  );
  ensure(
    v.environment ===
      (await digest([
        j.target_id,
        j.workspace_id,
        j.policy_snapshot_id,
        j.catalog_digest,
      ])),
  );
  const log = one(
    j.artifacts,
    (a) =>
      a.operation_id === v.operation_id && /^command-.+\.log$/.test(a.name),
  );
  const diff = one(
    j.artifacts,
    (a) => a.name === "changes-" + j.round + ".diff",
  );
  ensure(
    id(diff.operation_id) &&
      diff.sha256 === v.source &&
      log.sha256 === v.output,
  );
  for (const a of [log, diff]) {
    const link = one(r.artifacts, (x) => x.artifact_id === a.artifact_id);
    ensure(json(link) === json(a));
  }
  const origin = Date.parse(j.created_at);
  ensure(
    report.origin === "coordinator" &&
      at <= Date.parse(report.created_at) &&
      Date.parse(report.created_at) <= Date.now() + 10000,
  );
  ensure(
    !j.finished_at ||
      Date.parse(report.created_at) <= Date.parse(j.finished_at),
  );
  for (const a of [report, log, diff])
    ensure(a.workspace_id === j.workspace_id && a.target_id === j.target_id);
  for (const a of [log, diff])
    ensure(
      a.origin === "runner" &&
        origin <= Date.parse(a.created_at) &&
        Date.parse(a.created_at) <= at,
    );
  ensure(
    one(
      r.evaluation.checks,
      (c) => c.name === "diff" && c.artifact === diff.artifact_id,
    ).result === "PASS",
  );
  for (const [a, tool] of [
    [log, "terminal.start"],
    [diff, "git.diff"],
  ] as const) {
    const operation = one(r.operations, (x) => x.id === a.operation_id);
    ensure(
      operation.tool === tool &&
        operation.outcome === "completed" &&
        operation.task_id === a.task_id,
    );
  }
  const tests = one(
    r.evaluation.checks,
    (c) => c.name === "tests" && c.operation === v.operation_id,
  );
  ensure(
    Number.isSafeInteger(v.discovered) &&
      Number.isSafeInteger(v.passed) &&
      v.passed >= 0 &&
      v.discovered >= v.passed,
  );
  ensure(
    tests.result === v.result &&
      ((v.result === "PASS" &&
        v.exit_code === 0 &&
        v.passed > 0 &&
        j.state === "completed" &&
        j.verdict.result === "PASS") ||
        (v.result === "FAIL" && Number.isInteger(v.exit_code))),
  );
  const [patch] = await Promise.all([content(job, diff), content(job, log)]);
  const current = await call(url);
  ensure(
    current.job_id === job &&
      current.revision === j.revision &&
      current.state === j.state &&
      current.round === j.round &&
      json(current.verdict) === json(j.verdict) &&
      json(current.verification) === json(v) &&
      json(current.artifacts) === json(j.artifacts),
  );
  const files = [...patch.matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)].map(
    (m) => m[2],
  );
  const names = j.check_plan.rules
    .filter((rule: Row) => rule.kind === "test" && v.matched.includes(rule.id))
    .map((rule: Row) => String(rule.expected));
  return {
    passed: v.passed as number,
    total: v.discovered as number,
    ok: v.result === "PASS",
    command: j.test_argv.join(" "),
    at,
    files,
    names: names as string[],
    report: report.artifact_id as string,
  };
}
