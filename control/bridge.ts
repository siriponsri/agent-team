import { WebSocketServer, WebSocket } from "ws";
import type { Server } from "node:http";
import {
  tx,
  row,
  check,
  id,
  canonical,
  hash,
  job,
  event,
  terminal,
} from "./store.ts";
import { digest } from "../runner/wire.ts";
import { setTimeout as wait } from "node:timers/promises";
export const sockets = new Map<string, WebSocket>();
export function send(s: WebSocket, type: string, fields: any) {
  if (s.readyState === 1)
    s.send(
      JSON.stringify({
        schema: "agent-team.runner-message.v1",
        message_id: id(),
        type,
        ...fields,
      }),
    );
}
export function attach(server: Server) {
  const w = new WebSocketServer({ noServer: true, maxPayload: 2 ** 21 });
  server.on("upgrade", async (req, socket, head) => {
    try {
      const h = hash(req.headers.authorization?.split(" ")[1] ?? "");
      const t = await tx((c) =>
        row(
          c,
          "select * from targets where (credential=$1 or pending=$1) and state!='revoked'",
          h,
        ),
      );
      if (!t || req.url != "/api/v1/runner/connect") return socket.destroy();
      w.handleUpgrade(req, socket, head, (s) => {
        let ready = false,
          seen = Date.now(),
          order = Promise.resolve();
        const watchdog = setInterval(() => {
          if (Date.now() - seen > 35000) s.terminate();
        }, 5000);
        s.on("error", () => s.terminate());
        s.on("close", () => {
          clearInterval(watchdog);
          if (sockets.get(t.id) === s) sockets.delete(t.id);
        });
        s.on("message", (buf) => {
          order = order
            .then(async () => {
              const m = JSON.parse(buf.toString());
              seen = Date.now();
              if (!ready) {
                check(
                  m.type === "runner.hello" &&
                    m.protocol_version === 1 &&
                    m.target_id === t.id &&
                    m.workspace_id === t.workspace &&
                    m.journal?.instance_id,
                );
                const a = await tx(async (c) => {
                  const a = await row(
                    c,
                    "select * from targets where id=$1 and state!='revoked' and (credential=$2 or pending=$2)",
                    t.id,
                    h,
                  );
                  check(
                    a && (!a.journal || a.journal === m.journal.instance_id),
                    "JOURNAL_CHANGED",
                  );
                  if (h === a.pending) {
                    check(Date.parse(a.rotation.expires_at) > Date.now());
                    await c.query(
                      "update targets set credential=pending,pending=null,rotation=$2,revision=revision+1 where id=$1",
                      [t.id, { ...a.rotation, state: "committed" }],
                    );
                  }
                  await c.query(
                    "update targets set hello=$2,journal=$3,last_seen=now() where id=$1",
                    [t.id, m, m.journal.instance_id],
                  );
                  return a;
                });
                sockets.get(t.id)?.terminate();
                sockets.set(t.id, s);
                ready = true;
                send(s, "runner.welcome", {
                  protocol_version: 1,
                  connection_id: id(),
                  last_receipt_seq: Number(a.cursor_seq),
                  policy_revision: 1,
                });
                return;
              }
              check(sockets.get(t.id) === s);
              if (m.type === "runner.heartbeat") {
                await tx((c) =>
                  c.query("update targets set last_seen=now() where id=$1", [
                    t.id,
                  ]),
                );
                return;
              }
              if (m.type !== "operation.receipt" || !m.receipt_seq) return;
              const cursor = await tx(async (c) => {
                const r = await row(
                  c,
                  "select * from operations where id=$1",
                  m.operation_id,
                );
                check(
                  r &&
                    r.op.target_id === t.id &&
                    r.op.tool !== "connector.call" &&
                    [
                      "not_accepted",
                      "accepted",
                      "started",
                      "completed",
                      "failed",
                      "cancelled",
                      "interrupted",
                      "outcome_unknown",
                    ].includes(m.state),
                );
                const binding = await row(
                  c,
                  "select journal,cursor_seq from targets where id=$1",
                  t.id,
                );
                check(
                  m.journal_id === binding.journal &&
                    Number.isSafeInteger(m.receipt_seq) &&
                    m.receipt_seq <= Number(binding.cursor_seq) + 1,
                  "RECEIPT_GAP",
                );
                const inserted = await row(
                  c,
                  "insert into receipts values($1,$2,$3,$4) on conflict do nothing returning seq",
                  t.id,
                  m.receipt_seq,
                  r.id,
                  canonical([r.id, m.state, m.result, m.error]),
                );
                if (!inserted) {
                  const existing = await row(
                    c,
                    "select digest from receipts where target=$1 and seq=$2",
                    t.id,
                    m.receipt_seq,
                  );
                  check(
                    existing.digest ===
                      canonical([r.id, m.state, m.result, m.error]),
                    "RECEIPT_CONFLICT",
                  );
                }
                if (
                  inserted &&
                  !terminal(r.outcome) &&
                  r.outcome !== "not_accepted"
                ) {
                  const j = await job(c, r.job);
                  await c.query(
                    "update operations set transport='acknowledged',outcome=$2,result=$3 where id=$1",
                    [r.id, m.state, { value: m.result, error: m.error }],
                  );
                  await event(
                    c,
                    j,
                    "tool.operation." + m.state,
                    {
                      task_id: r.op.task_id,
                      operation_id: r.id,
                      tool: r.op.tool,
                      status: m.state,
                      error: m.error,
                      exit_code: m.result?.exit_code,
                    },
                    "runner",
                  );
                }
                const a = await row(
                  c,
                  "update targets set cursor_seq=greatest(cursor_seq,$2) where id=$1 returning cursor_seq",
                  t.id,
                  m.receipt_seq,
                );
                return Number(a.cursor_seq);
              });
              send(s, "receipt.ack", { receipt_seq: cursor });
            })
            .catch(() => s.terminate());
        });
      });
    } catch {
      socket.destroy();
    }
  });
}
export class Stop extends Error {}
export const safe = [
  "terminal.status",
  "terminal.output",
  "terminal.cancel",
  "artifact.read",
];
export async function dispatch(
  jid: string,
  task: any,
  slot: string,
  tool: string,
  args: any,
  tree = "main",
  signal?: AbortSignal,
): Promise<any> {
  if (tool === "connector.call")
    return connector(jid, task, slot, args, tree, signal);

  let last: WebSocket | undefined,
    at = 0;
  for (;;) {
    const r = await tx(async (c) => {
      const j = await job(c, jid),
        s = sockets.get(j.target_id);
      let r = await row(
        c,
        "select * from operations where job=$1 and slot=$2",
        jid,
        slot,
      );
      if (r) {
        check(
          r.op.tool === tool &&
            canonical(args) === canonical(r.op.arguments) &&
            r.op.worktree_id === tree,
          "REPLAY_MISMATCH",
        );
        if (terminal(r.outcome) || r.outcome === "not_accepted") return r;
      } else {
        if (j.cancel_requested && !safe.includes(tool)) throw new Stop();
        const t = await row(
          c,
          "select * from targets where id=$1",
          j.target_id,
        );
        check(j.generation && t.state !== "revoked" && t.journal, "NO_GRANT");
        const op: any = {
          operation_id: id(),
          job_id: jid,
          task_id: task.task_id,
          target_id: j.target_id,
          workspace_id: j.workspace_id,
          worktree_id: tree,
          grant_id: j.workspace_id,
          policy_revision: 1,
          writer_generation: Number(j.generation),
          catalog_digest: j.catalog_digest,
          tool,
          tool_version: "1",
          arguments: args,
          timeout_seconds: j.command_timeout_seconds ?? 600,
          lease_expires_at: new Date(Date.now() + 600000).toISOString(),
        };
        op.input_digest = digest(op);
        await c.query(
          "insert into operations(id,job,slot,op) values($1,$2,$3,$4)",
          [op.operation_id, jid, slot, op],
        );
        await event(c, j, "tool.operation.prepared", {
          operation_id: op.operation_id,
          task_id: task.task_id,
          tool,
        });
        r = { op, id: op.operation_id, transport: "prepared" };
      }
      r.withdraw = j.cancel_requested && !safe.includes(tool);
      if (
        !s ||
        r.outcome === "outcome_unknown" ||
        r.outcome === "interrupted"
      ) {
        const state = s ? "reconciling" : "blocked_runner";
        if (j.state !== state) {
          j.resume_state = j.state;
          j.state = state;
          await event(c, j, "job.state.changed", { state });
        }
      } else if (j.state === "blocked_runner" || j.state === "reconciling") {
        j.state = j.cancel_requested ? "cancelling" : "executing";
        await event(c, j, "runner.reconnected", { state: j.state });
      }
      if (s && r.transport === "prepared") {
        await c.query(
          "update operations set transport='dispatched' where id=$1",
          [r.id],
        );
        await event(c, j, "tool.operation.dispatched", {
          operation_id: r.id,
          task_id: task.task_id,
          tool,
        });
      }
      return r;
    });
    if (r.outcome === "completed") {
      let value = r.result.value;
      if (value?.truncated && value.artifact?.mime === "application/json") {
        const ref = value.artifact;
        check(
          tool !== "artifact.read" &&
            ref.operation_id === r.id &&
            ref.job_id === jid &&
            ref.size <= 32 * 1024 * 1024,
          "ARTIFACT_SCOPE",
        );
        const chunks: Buffer[] = [];
        let cursor = 0;
        while (cursor < ref.size) {
          const part = await dispatch(
            jid,
            task,
            slot + "/body/" + cursor,
            "artifact.read",
            { id: ref.id, cursor },
            tree,
          );
          const bytes = Buffer.from(part.base64, "base64");
          check(
            bytes.length &&
              part.next === cursor + bytes.length &&
              part.next <= ref.size,
            "INVALID_ARTIFACT_PAGE",
          );
          chunks.push(bytes);
          cursor = part.next;
        }
        const body = Buffer.concat(chunks);
        check("sha256:" + hash(body) === ref.digest, "ARTIFACT_INTEGRITY");
        value = JSON.parse(body.toString()).result;
      }
      return { ...value, _operation_id: r.id };
    }
    if (terminal(r.outcome) || r.outcome === "not_accepted")
      throw Error(
        tool + " " + JSON.stringify(r.result?.error ?? r.outcome).slice(0, 300),
      );
    const s = sockets.get(r.op.target_id);
    if (s && (s !== last || Date.now() - at > 2500)) {
      last = s;
      at = Date.now();
      if (
        !r.outcome ||
        (r.withdraw &&
          ["script.run", "mcp.call", "browser.inspect"].includes(tool) &&
          ["accepted", "started"].includes(r.outcome))
      )
        send(s, r.withdraw ? "operation.withdraw" : "operation.dispatch", {
          operation: r.op,
        });
      else send(s, "operation.query", { operation_id: r.id });
    }
    await wait(s ? 65 : 500);
  }
}

import { invoke } from "../catalog/runner.ts";
import type { DB } from "./store.ts";
import { catalog } from "./config.ts";

const activeEffects = new Set<string>();
export async function resolveConnector(
  c: DB,
  jid: string,
  operation_id: string,
  evidenceHash: string,
) {
  check(
    /^sha256:[0-9a-f]{64}$/.test(evidenceHash) &&
      !activeEffects.has(operation_id),
    "EVIDENCE_REQUIRED",
  );
  const j = await job(c, jid);
  const r = await row(
    c,
    "select * from operations where id=$1 and job=$2 and outcome='outcome_unknown' and op->>'tool'='connector.call'",
    operation_id,
    jid,
  );
  check(r, "NOT_UNRESOLVED");
  await c.query(
    "update operations set outcome='failed',result=$2 where id=$1",
    [operation_id, { error: "OWNER_VERIFIED_STOPPED", evidenceHash }],
  );
  await event(c, j, "tool.operation.failed", {
    operation_id,
    evidenceHash,
    tool: "connector.call",
  });
  return { operation_id, outcome: "failed" };
}
async function connector(
  jid: string,
  task: any,
  slot: string,
  args: any,
  tree: string,
  signal?: AbortSignal,
) {
  const r = await tx(async (c) => {
    const j = await job(c, jid);
    const old = await row(
      c,
      "select * from operations where job=$1 and slot=$2",
      jid,
      slot,
    );
    if (old) {
      check(
        old.op.task_id === task.task_id &&
          old.op.tool === "connector.call" &&
          old.op.worktree_id === tree &&
          canonical(old.op.arguments) === canonical(args),
        "REPLAY_MISMATCH",
      );
      if (!old.outcome && !activeEffects.has(old.id)) {
        await c.query(
          "update operations set outcome='outcome_unknown' where id=$1",
          [old.id],
        );
        j.state = "reconciling";
        await event(c, j, "tool.operation.outcome_unknown", {
          operation_id: old.id,
          tool: "connector.call",
        });
      }
      return { id: old.id };
    }
    const target = await row(
      c,
      "select * from targets where id=$1 and state='active'",
      j.target_id,
    );
    const t = j.tasks.find((x: any) => x.task_id === task.task_id);
    check(
      j.generation &&
        target?.workspace === j.workspace_id &&
        t &&
        t.role === task.role &&
        t.attempt === task.attempt,
      "NO_GRANT",
    );
    if (j.cancel_requested || signal?.aborted) throw new Stop();
    const input = catalog.prepare(
      j.catalog_digest,
      t.role,
      "connector.call",
      args,
    );
    const external = input.manifest.network === "external";
    check(
      !external ||
        (j.model_policy_id !== "local-only" &&
          process.env.ALLOW_EXTERNAL_CONNECTORS === "1"),
      "EXTERNAL_DISABLED",
    );
    const oid = id();
    const { grantDigest } = (await invoke(
      "connector.call",
      input,
      catalog.dir,
      catalog.dir,
      j.catalog_digest,
      {},
      { id: oid, validateOnly: true },
    )) as any;
    const op = {
      operation_id: oid,
      job_id: jid,
      task_id: t.task_id,
      attempt: t.attempt,
      step: slot,
      target_id: j.target_id,
      workspace_id: j.workspace_id,
      worktree_id: tree,
      tool: "connector.call",
      provider: args.package_id,
      action: args.name,
      arguments: args,
      catalog_digest: j.catalog_digest,
      grantDigest,
      deadline: Date.now() + 12000,
      external,
      effect: "connector",
    };
    await c.query(
      "insert into operations(id,job,slot,op,transport) values($1,$2,$3,$4,'dispatched')",
      [oid, jid, slot, op],
    );
    await event(c, j, "tool.operation.prepared", {
      operation_id: oid,
      task_id: t.task_id,
      tool: op.tool,
      action: op.action,
      external,
    });
    return { id: oid, op, input };
  });
  if (r.op) {
    activeEffects.add(r.id);
    const op = r.op;
    let outcome = "cancelled",
      value: any;
    try {
      if (!signal?.aborted && Date.now() < op.deadline) {
        outcome = "outcome_unknown";
        value = await invoke(
          op.tool,
          r.input,
          catalog.dir,
          catalog.dir,
          op.catalog_digest,
          {},
          {
            id: r.id,
            grant: op.grantDigest,
            signal: AbortSignal.any([
              AbortSignal.timeout(Math.max(1, op.deadline - Date.now())),
              ...(signal ? [signal] : []),
            ]),
          },
        );
        outcome = "completed";
      }
    } catch {
      /* No proof of external quiescence after transport failure. */
    }
    try {
      await tx(async (c) => {
        const j = await job(c, jid);
        if (outcome === "outcome_unknown") j.state = "reconciling";
        await c.query(
          "update operations set outcome=$2,result=$3,transport='acknowledged' where id=$1",
          [r.id, outcome, { value, digest: canonical([r.id, outcome, value]) }],
        );
        await event(c, j, "tool.operation." + outcome, {
          operation_id: r.id,
          tool: op.tool,
          task_id: op.task_id,
        });
      });
    } finally {
      activeEffects.delete(r.id);
    }
  }
  for (;;) {
    const current = await tx((c) =>
      row(c, "select outcome,result from operations where id=$1", r.id),
    );
    if (current.outcome === "completed")
      return { ...current.result.value, _operation_id: r.id };
    if (terminal(current.outcome)) throw Error("CONNECTOR_" + current.outcome);
    await wait(500);
  }
}
