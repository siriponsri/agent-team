import { hash, type DB } from "./store.ts";
import { sha } from "./workflow.ts";
const elapsed = (start?: string, end?: string) => {
  const d = Date.parse(end ?? "") - Date.parse(start ?? "");
  return Number.isSafeInteger(d) && d >= 0 ? d : null;
};
// Project event types explicitly. Never export arbitrary Pi payloads, thought,
// user messages, commands, arguments, generated text or tool results.
export function projectTrace(j: any, events: any[]) {
  const segments = new Map<string, string>();
  const seen = new Map<string,string>(), generations=new Set<string>()
  let replays=0
  const pending = new Map<string, any>(),
    requests: any[] = [],
    operations = new Map<string, any>(),
    actions: any[] = [];
  for (const e of events) {
    if(e.event_id){
      const bytes=hash(JSON.stringify(e))
      if(seen.has(e.event_id)){
        if(seen.get(e.event_id)!==bytes) throw Error("TRACE_REPLAY_CONFLICT")
        replays++;continue
      }
      seen.set(e.event_id,bytes)
    }
    const p = e.payload ?? {},
      time = e.occurred_at;
    if (
      ["pi.segment.bound", "pi.attached"].includes(e.type) &&
      p.task_id &&
      p.session_id
    )
      segments.set(p.task_id, p.session_id);
    if(e.type==="pi.checkpoint" && p.task_id && Number.isSafeInteger(p.segment)){
      const next=sha([p.task_id,segments.get(p.task_id)??null,p.segment,e.event_id])
      segments.set(p.task_id,next)
      const active=pending.get(p.task_id)
      if(active)active.segment=next
    }
    if (e.type === "route.selected") {
      if(generations.has(p.id))throw Error("DUPLICATE_GENERATION")
      generations.add(p.id)
      const r = {
        id: p.id,
        task: p.task,
        attempt: p.attempt,
        segment: segments.get(p.task) ?? null,
        round: p.round,
        profile: p.profile,
        policy: p.policy,
        context: p.context,
        admitted_at: p.admitted_at,
        usage: null,
        duration_ms: null,
        completed: false,
      };
      requests.push(r);
      pending.set(p.task, r);
    }
    if (e.type === "pi.message_end" && p.speaker === "assistant") {
      const r = pending.get(p.task_id);
      if (!r) continue;
      pending.delete(p.task_id);
      const usage = Object.fromEntries(
        ["input", "output", "total", "cacheRead", "cacheWrite"].map((k) => [
          k,
          (p.usage?.total > 0 || p.usage?.input > 0 || p.usage?.output > 0) &&
          Number.isSafeInteger(p.usage?.[k]) &&
          p.usage[k] >= 0
            ? p.usage[k]
            : null,
        ]),
      );
      const digest = (v: any) =>
        typeof v === "string" && /^[a-f0-9]{64}$/.test(v) ? v : null;
      Object.assign(r, {
        usage,
        request_sha256: digest(p.request_sha256),
        output_sha256: digest(p.output_sha256),
        completed: true,
        duration_ms: elapsed(r.admitted_at, time),
        event_id: e.event_id,
      });
    }
    if (e.type.startsWith("tool.operation.") && p.operation_id) {
      const op = operations.get(p.operation_id) ?? {
        id: p.operation_id,
        task: p.task_id ?? null,
        prepared_at: time,
        tool: p.tool ?? null,
        dispatches: 0,
        duration_ms: null,
      };
      const status = e.type.slice("tool.operation.".length);
      op.state = status;
      if (status === "dispatched") op.dispatches++;
      if (!["dispatched", "prepared"].includes(status)) {
        op.duration_ms = elapsed(op.prepared_at, time);
        op.exit_code = p.exit_code ?? null;
      }
      operations.set(p.operation_id, op);
    }
    if (
      [
        "pi.segment.bound",
        "pi.checkpoint",
        "pi.receipt.recovered",
        "pi.budget.exhausted",
        "checkpoint.resumed",
        "pi.attached",
        "task.state.changed",
        "repair.requested",
        "verification.finished",
        "acceptance.evaluated",
        "decision.requested",
        "job.completed",
        "job.cancelled",
        "job.failed",
      ].includes(e.type)
    )
      actions.push({
        event_id: e.event_id,
        type: e.type,
        time,
        seq: e.seq??null,
        segment:segments.get(p.task_id)??null,
        task: p.task_id ?? null,
        operation: p.operation_id ?? null,
        exit_code: p.exit_code ?? null,
        state: p.state ?? null,
      });
  }
  for (const r of requests) {
    const latest = (j.tasks ?? []).find((v: any) => v.task_id === r.task);
    r.disposition = !r.completed
      ? "censored"
      : latest?.attempt !== r.attempt || (r.round < j.round && ["frontend","backend","reviewer"].includes(latest?.role))
        ? "superseded"
        : latest?.state === "succeeded"
          ? "accepted"
          : "failed";
  }
  const tokens = Object.fromEntries(
    ["input", "output", "total", "cacheRead", "cacheWrite"].map((k) => {
      const values = requests
        .map((r) => r.usage?.[k])
        .filter(Number.isSafeInteger);
      return [
        k,
        {
          reported: values.length,
          sum: values.length ? values.reduce((a, b) => a + b, 0) : null,
          complete: values.length > 0 && values.length === requests.length,
        },
      ];
    }),
  );
  const trace = {
    schema: "observable-receipts-v2",
    trajectory: j.job_id,
    replayed_events:replays,
    release:j.snapshot?.manifest??null,
    catalog:j.catalog_digest??null,
    workflow:j.graph?.digest??null,
    split:j.campaign?"restricted":"development",
    dependencies:(j.tasks??[]).map((t:any)=>({task:t.task_id,role:t.role??null,parents:t.depends_on??[],session:t.session_id??null})),
    session: j.session_id ?? null,
    goal_sha256: hash(j.goal ?? ""),
    policy: j.model_policy_snapshot_id,
    terminal: j.state,
    censored: j.state === "cancelled" || requests.some((r) => !r.completed),
    requests,
    segments: [...new Set(requests.map((r) => r.segment))].map((segment) => {
      const group = requests.filter((r) => r.segment === segment);
      return {
        segment,
        calls: group.length,
        elapsed_ms: group.every((r) => r.duration_ms !== null)
          ? group.reduce((s, r) => s + r.duration_ms, 0)
          : null,
        tokens: group.every((r) => r.usage?.total != null)
          ? group.reduce((s, r) => s + r.usage.total, 0)
          : null,
      };
    }),
    operations: [...operations.values()],
    actions,
    tokens,
    wall_ms: elapsed(j.created_at, j.finished_at),
    price: {
      api:
        j.model_policy_id === "local-only"
          ? "local-no-api-charge"
          : "unavailable",
      gpu_ms: null,
      cpu_ms: null,
      energy_j: null,
    },
    capabilities: {
      text_observability: false,
      sft_candidate: false,
      preference_candidate: false,
      exact_policy_training_candidate: false,
    },
  };
  return { ...trace, digest: sha(trace) };
}
export async function observable(c: DB, j: any) {
  const rows = await c.query(
    "select data from events where job=$1 order by seq",
    [j.job_id],
  );
  return projectTrace(
    j,
    rows.rows.map((r) => r.data),
  );
}
