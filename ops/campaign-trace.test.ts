import assert from "node:assert/strict";
import test from "node:test";
import { projectTrace } from "../control/trace.ts";
test("SC15 redacted cumulative request/repair and receipt timings retain unknowns", () => {
  const events: any[] = [];
  function emit(type: string, payload: any) {
    events.push({
      type,
      payload,
      event_id: String(events.length),
      occurred_at: new Date(1000 * events.length).toISOString(),
    });
  }
  const job = {
    job_id: "j",
    goal: "secret prompt",
    model_policy_snapshot_id: "p",
    tasks: [{ task_id: "t", attempt: 1, state: "succeeded" }],
    state: "completed",
  };
  for (let n = 0; n < 3; n++) {
    emit("route.selected", {
      id: "req" + n,
      attempt: n ? 1 : 0,
      task: "t",
      round: n ? 1 : 0,
      profile: "m",
      policy: "p",
      context: "digest",
      admitted_at: new Date(1000 * events.length).toISOString(),
    });
    if (n < 2)
      emit("pi.message_end", {
        speaker: "assistant",
        task_id: "t",
        text: "secret response",
        usage: { input: 10, output: n + 2, total: 12 + n },
      });
  }
  for (const status of ["prepared", "dispatched", "dispatched", "failed"])
    emit("tool.operation." + status, {
      operation_id: "op",
      tool: "git.status",
      args: "secret arguments",
      result: "secret result",
    });
  const t = projectTrace(job, events);
  assert.equal(JSON.stringify(t).includes("secret"), false);
  assert.deepEqual(t.tokens.total, { reported: 2, sum: 25, complete: false });
  assert.equal(t.tokens.cacheRead.sum, null);
  assert.deepEqual(
    t.requests.map((r) => r.disposition),
    ["superseded", "accepted", "censored"],
  );
  assert.equal(t.requests[0].duration_ms, 1000);
  assert.equal(t.operations[0].duration_ms, 3000);
  assert.equal(t.operations[0].dispatches, 2);
  assert.equal(t.price.gpu_ms, null);
  assert.equal(t.capabilities.exact_policy_training_candidate, false);
});
import { fromTransport } from "../control/samples.ts";
test("J09 transport replay is distinct from generation and compaction", () => {
  const policy = "a".repeat(64);
  const a = {
    attempt: "1",
    request: "r1",
    body: {
      rollout: "s",
      prefix: [1, 2],
      tokens: [10],
      logprobs: [-0.5],
      selected: true,
      policy,
    },
  };
  const b = { ...a, attempt: "2", body: { ...a.body, prefix: [3] } };
  const result = fromTransport([a, a, b], policy);
  assert.equal(result.length, 2);
  assert.equal(result[0].weight, 0.5);
  assert.notEqual(result[0].conditioning_digest, result[1].conditioning_digest);
  assert.deepEqual(result[0].response_mask, [0, 0, 1]);
  assert.throws(
    () => fromTransport([a, { ...a, body: b.body }], policy),
    /TRANSPORT_CONFLICT/,
  );
});
test("SC15 concurrent child generation, retained compaction and redacted delivery replay", () => {
  const tasks = [
    { task_id: "plan", role: "planner", attempt: 0, state: "succeeded" },
    {
      task_id: "child",
      role: "frontend",
      depends_on: ["plan"],
      attempt: 0,
      state: "succeeded",
    },
  ];
  const job = {
    job_id: "j",
    model_policy_snapshot_id: "m",
    state: "completed",
    tasks,
  };
  const rows: any[] = [];
  const add = (type: string, payload: any) =>
    rows.push({
      event_id: String(rows.length),
      occurred_at: new Date(rows.length * 10).toISOString(),
      type,
      payload,
    });
  for (const task of tasks) {
    add("pi.attached", {
      task_id: task.task_id,
      session_id: task.task_id + "-session",
    });
    add("route.selected", {
      id: task.task_id,
      task: task.task_id,
      attempt: 0,
      round: 0,
      profile: "p",
      policy: "m",
      context: "d",
      admitted_at: new Date().toISOString(),
    });
  }
  add("pi.checkpoint", { task_id: "child", history: "sensitive", segment: 1 });
  for (const task of tasks)
    add("pi.message_end", {
      task_id: task.task_id,
      speaker: "assistant",
      usage: { input: 20, total: 21, output: 1 },
      text: "sensitive",
    });
  const out = projectTrace(job, [...rows, rows[4], rows[6]]);
  assert.equal(out.replayed_events, 2);
  assert.equal(out.requests.length, 2);
  assert.equal(out.tokens.total.sum, 42);
  assert.deepEqual(out.dependencies[1].parents, ["plan"]);
  assert.equal(out.requests[1].segment, out.actions.at(-1).segment);
  assert.equal(JSON.stringify(out).includes("sensitive"), false);
  assert.throws(
    () => projectTrace(job, [...rows, { ...rows[1], payload: {} }]),
    /TRACE_REPLAY_CONFLICT/,
  );
});
test("J09 equal decoded text is insufficient for exact token identity, lossy labels refused", () => {
  const policy = "b".repeat(64);
  const body = {
    rollout: "job",
    prefix: [0],
    tokens: [1],
    selected: true,
    policy,
    logprobs: [-1],
  };
  const a = { request: "x", attempt: "1", body };
  const b = {
    request: "x",
    attempt: "2",
    body: { ...body, prefix: [2, 3], tokens: [4, 5], logprobs: [-1, -1] },
  };
  const vocab = ["pay", "ment", "p", "ay", "me", "nt"];
  const rows = fromTransport([a, b, a], policy);
  assert.deepEqual(
    rows.map((r) => [...r.prefix, ...r.tokens].map((x) => vocab[x]).join("")),
    ["payment", "payment"],
  );
  assert.equal(new Set(rows.map((r) => r.conditioning_digest)).size, 2);
  assert.deepEqual(
    rows.map((r) => r.response_mask),
    [
      [0, 1],
      [0, 0, 1, 1],
    ],
  );
  assert.deepEqual(
    rows.map((r) => r.weight),
    [0.5, 0.5],
  );
  assert.throws(() =>
    fromTransport(
      [{ ...a, body: { ...a.body, logprobs: undefined, exact: true } }],
      policy,
    ),
  );
});
