import {fleet,view,active as adoptedActive} from "./realign.ts"
import {releaseScope} from "./scope.ts";
import { invalidate } from "./interpreter.ts";
import { voyage } from "./voyage.ts";
import { lab } from "./lab.ts";
import { resolveConnector } from "./bridge.ts";
import { z } from "zod";
import { randomBytes } from "node:crypto";
import {
  id,
  job,
  check,
  terminal,
  event,
  hash,
  canonical,
  row,
  now,
  all,
  type DB,
} from "./store.ts";
import { sockets, send } from "./bridge.ts";
import { create, cancel, abort } from "./team.ts";
import { config, revision, mode, catalog, title } from "./config.ts";
import { readLive } from "../gpu/schedule.ts";
export const secret = () => randomBytes(32).toString("hex");
const expiry = () => new Date(Date.now() + 300000).toISOString();
export async function route(
  c: DB,
  parts: string[],
  verb: string,
  b: any,
  q: URLSearchParams,
  afterCommit: (cb: () => void) => void,
) {
  const [k, i, a, d] = parts,
    read = verb === "GET",
    post = verb === "POST";
  if(k==="fleet"&&read)return fleet()
  if (k === "voyage") return voyage(c, parts, verb, b);
  if (k === "lab" && (read || post)) return lab(c, b, read, q);
  if (k === "reconcile-connector" && post)
    return resolveConnector(c, b.job_id, b.operation_id, b.evidence_hash);
  const cur = Number(q.get("cursor") || 0),
    limit = Number(q.get("limit") || 100);
  check(
    Number.isSafeInteger(cur) &&
      cur >= 0 &&
      Number.isSafeInteger(limit) &&
      limit > 0 &&
      limit <= 500,
  );
  const list = (xs: any[]) => ({
    items: xs.slice(cur, cur + limit),
    next_cursor: xs.length > cur + limit ? String(cur + limit) : null,
  });
  if (k === "runner-enrollments" && post) {
    const token = secret();
    if (i === "redeem") {
      const t = await row(
        c,
        "update targets set credential=$1,enrollment=null where enrollment=$2 and expires>now() returning *",
        hash(token),
        hash(b.secret),
      );
      check(t, "INVALID_ENROLLMENT", 403);
      return { token, target_id: t.id, workspace_id: t.workspace };
    }
    const target_id = id(),
      workspace_id = id(),
      expires_at = expiry();
    await c.query(
      "insert into targets(id,workspace,enrollment,expires,name) values($1,$2,$3,$4,$5)",
      [
        target_id,
        workspace_id,
        hash(token),
        expires_at,
        title.parse(b.name ?? "Workspace"),
      ],
    );
    return { target_id, workspace_id, secret: token, expires_at };
  }
  if (k === "targets" || k === "workspaces") {
    const data = (
      await c.query("select * from targets order by id")
    ).rows.filter((t) => k === "targets" || t.journal);
    const rows = data.map((t) => ({
      target_id: t.id,
      workspace_id: t.workspace,
      name: t.name,
      state: t.state,
      online: sockets.has(t.id),
      revision: k === "targets" ? t.revision : t.workspace_revision,
      os: t.hello?.os,
      capabilities: t.hello?.capabilities,
      last_seen: t.last_seen,
      isolation_profiles: t.hello?.isolation_profiles,
    }));
    const item = rows.find(
      (x) => i === (k === "targets" ? x.target_id : x.workspace_id),
    );
    if (read) return i ? item : list(rows);
    check(k === "workspaces");
    if (post)
      return rows.find(
        (x) => x.workspace_id === b.workspace_id && x.target_id === b.target_id,
      );
    revision(item, b);
    await c.query(
      "update targets set name=$1,workspace_revision=workspace_revision+1 where workspace=$2",
      [title.parse(b.name), i],
    );
    return { ...item, name: b.name, revision: b.expected_revision + 1 };
  }
  if (k === "admin" && i === "targets") {
    const t = await row(c, "select * from targets where id=$1", a);
    check(t);
    if (
      read &&
      d === "credential-rotations" &&
      t.rotation?.rotation_id === parts[4]
    )
      return t.rotation;
    check(post && t.state !== "revoked");
    revision(t, b);
    const s = sockets.get(a);
    const jobs = (
      await c.query(
        "select id,state from jobs where target=$1 and state not in ('cancelled','completed','failed')",
        [a],
      )
    ).rows;
    if (d === "credential-rotations") {
      check(s, "RUNNER_UNAVAILABLE", 409);
      const token = secret(),
        rotation = {
          rotation_id: id(),
          state: "pending",
          expires_at: expiry(),
        };
      await c.query(
        "update targets set pending=$2,rotation=$3,revision=revision+1 where id=$1",
        [a, hash(token), rotation],
      );
      afterCommit(() => send(s, "credential.rotate", { ...rotation, token }));
      return { ...rotation, revision: t.revision + 1 };
    }
    check(["drain", "resume", "revoke"].includes(d));
    if (d === "resume")
      check(
        s && !jobs.some((x) => x.state === "reconciling"),
        "UNRESOLVED",
        409,
      );
    if (d === "drain" && b.mode === "cancel_active")
      for (const x of jobs) {
        await cancel(c, await job(c, x.id));
        afterCommit(() => abort(x.id));
      }
    if (d === "revoke") afterCommit(() => s?.terminate());
    const state =
      d === "resume" ? "active" : d === "drain" ? "draining" : "revoked";
    await c.query(
      "update targets set state=$2,revision=revision+1 where id=$1",
      [a, state],
    );
    return {
      target_id: a,
      state,
      revision: t.revision + 1,
      unresolved: jobs.length,
    };
  }
  if (k === "jobs") {
    if (!i && post) return create(c, b);
    if (!i && read) {
      const r = await c.query(
        "select data from jobs where ($1::text is null or state=$1) order by created desc,id limit $2 offset $3",
        [q.get("state"), limit + 1, cur],
      );
      return {
        items: r.rows.slice(0, limit).map((x) => x.data),
        next_cursor: r.rows.length > limit ? String(cur + limit) : null,
      };
    }
    const j = await job(c, i);
    if (read) {
      if (!a) return j;
      if (a === "routing-decisions") return list(j.routes ?? []);
      if (["messages", "tasks", "artifacts", "decisions"].includes(a))
        return list(j[a]);
      if (a === "sessions")
        return list(
          j.tasks.map((t: any) => ({
            session_id: t.session_id,
            role: t.role,
            job_id: i,
            pi_session_id: t.pi_session_id,
          })),
        );
      if (a === "operations")
        return list(
          (
            await c.query(
              "select id as operation_id,op->>'tool' as tool,op->>'task_id' as task_id,transport,outcome,outcome as state,result->'value'->'exit_code' as exit_code from operations where job=$1 order by slot",
              [i],
            )
          ).rows,
        );
      if (a === "events" || a==="a2a" || a==="ag-ui") {
        const n = Number(q.get("after_seq") ?? q.get("after") ?? 0);
        check(Number.isSafeInteger(n) && n >= 0);
        const rs = await c.query(
          "select data,seq from events where job=$1 and seq>$2 order by seq limit $3",
          [i, n, limit],
        );
        if(a!=="events"){check(n<=j.latest_event_seq);return view(j,a,rs.rows.map(x=>x.data),Number(rs.rows.at(-1)?.seq??n))}
        return {
          items: rs.rows.map((x) => x.data),
          latest_event_seq: j.latest_event_seq,
        };
      }
    }
    check(post && !terminal(j.state), "JOB_CLOSED", 409);
    if (a === "messages") {
      const m = {
        message_id: id(),
        content: z.string().trim().min(1).max(10000).parse(b.content),
        state: "queued",
        at: now(),
      };
      j.messages.push(m);
      await event(c, j, "job.steering.accepted", m, "owner");
      return { ...m, job_id: i };
    }
    if (a === "decisions") {
      const v = j.decisions.find((x: any) => x.decision_id === d);
      revision(v, b);
      check(
        v.state === "pending" &&
          v.actions.includes(b.action) &&
          !j.cancel_requested,
      );
      v.state = "resolved";
      v.revision++;
      v.action = b.action;
      if (b.action === "retry") {
        if (b.interface_contract !== undefined) {
          const contract = z
            .string()
            .trim()
            .min(1)
            .max(12000)
            .parse(b.interface_contract);
          check(
            j.split &&
              j.integrated &&
              j.round < j.graph.repairs &&
              contract !== j.contract,
            "INVALID_REVISION",
          );
          check(
            !(
              await c.query(
                "select 1 from operations where job=$1 and (outcome is null or outcome not in ('completed','failed','cancelled','not_accepted')) limit 1",
                [i],
              )
            ).rowCount,
            "UNRESOLVED",
          );
          v.previous_contract = canonical(j.contract);
          v.affected = invalidate(j, ["frontend", "backend"], contract);
          j.round++;
          j.contract = contract;
          j.repair = "Owner revised interface " + hash(contract);
          v.contract_digest = canonical(contract);
          j.owner_checks = {};
        }
        j.state = "queued";
        for (const t of j.tasks)
          if (t.state === "blocked") {
            t.state = "pending";
            t.attempt++;
          }
      }
      await event(c, j, "decision.resolved", v, "owner");
      if (b.action === "retry") return j;
    }
    check(a === "cancel" || a === "decisions");
    await cancel(c, j);
    afterCommit(() => abort(i));
    return j;
  }
  if (k === "artifacts" && read) {
    const r = await row(c, "select * from artifacts where id=$1", i);
    check(r, "NOT_FOUND", 404);
    check(hash(r.content) === r.metadata.sha256, "DIGEST_ERROR", 500);
    return a === "content" ? r.content : r.metadata;
  }
  if (k === "capabilities" && read)
    return {
      mode,
      catalog_digest: catalog.active(),
      releaseScope,
      protocol: "agent-team.runner.v1",
      native_clients: "NOT_RUN",
    };
  if (k === "resources" && read) {
    const aliases = await all(c, "alias");
    if(mode==="qml"){
      try{
        const adopted=adoptedActive()
        if(adopted)return {mode,provider:"pi",profiles:aliases.map(a=>({alias:a.alias,admitted:true,digest:adopted.digest,profile_id:adopted.id,service_mode:"adopted"}))}
      }catch{return {mode,provider:"pi",profiles:aliases.map(a=>({alias:a.alias,admitted:false}))}}
    }
    return {
      mode,
      provider: mode === "fixture" ? "fixture" : "pi",
      profiles: aliases.map((a) => {
        try {
          const g = readLive(a.profile_id);
          return { alias: a.alias, admitted: true, digest: g.digest };
        } catch {
          return { alias: a.alias, admitted: false };
        }
      }),
    };
  }
  if (k === "metrics" && read)
    return {
      connected: sockets.size,
      jobs: (
        await c.query(
          "select state,count(*)::int as count from jobs group by state",
        )
      ).rows,
    };
  if (k === "models" && read) return list(await all(c, "profile"));
  check(
    k === "admin" ||
      k === "qualification-runs" ||
      (read && ["catalog", "presets"].includes(k)),
    "NOT_FOUND",
    404,
  );
  return config(c, k === "admin" ? parts.slice(1) : parts, verb, b, list);
}
