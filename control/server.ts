import { coding, codingMutation, codingJob, releaseScope } from "./scope.ts";
import { topology } from "./topology.ts";
import { heartbeat, issue } from "./voyage.ts";
import { trainerTick } from "./lab.ts";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { createHmac, timingSafeEqual } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { init, tx, hash, id, row, canonical, check, pool } from "./store.ts";
import { seed, mode } from "./config.ts";
import { scheduler } from "./team.ts";
import { attach } from "./bridge.ts";
import { route, secret } from "./routes.ts";
const host = process.env.HOST || "127.0.0.1",
  owner = process.env.OWNER_TOKEN;
check(
  owner && owner.length >= 32 && process.env.DATABASE_URL,
  "CONFIG_REQUIRED",
);
const verifier = Buffer.from(hash(owner));
const secure = !!process.env.PUBLIC_ORIGIN?.startsWith("https://");
check(
  host === "127.0.0.1" || (secure && mode === "qml"),
  "PRIVATE_BIND_REQUIRED",
);
const sessions = new Map<string, { csrf: string; expires: number }>();
await init();
await seed();
if (!coding && process.env.TRAINING_ENABLED === "1") {
  const poll = async () => {
    try {
      await trainerTick();
    } catch {
      console.error("Trainer reconciliation pending");
    } finally {
      setTimeout(poll, 1000).unref();
    }
  };
  void poll();
}
const server = createServer(async (req, res) => {
  const request_id = id();
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Request-ID", request_id);
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'",
  );
  const reply = (data: any, status = 200) => {
    if (Buffer.isBuffer(data)) {
      res.writeHead(status, {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": "attachment",
      });
      res.end(data);
      return;
    }
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ...data, request_id }));
  };
  try {
    const u = new URL(req.url || "/", "http://localhost"),
      p = u.pathname,
      verb = req.method!,
      read = verb === "GET",
      q = u.searchParams;
    if (!p.startsWith("/api/v1/")) {
      if (read && p === "/voyage.py")
        return reply(
          await readFile(new URL("../ops/voyage.py", import.meta.url)),
        );
      const path =
        p === "/"
          ? "/index.html"
          : p === "/compare/"
            ? "/compare/index.html"
            : p;
      check(
        read &&
          /^\/(index\.html|modelvoyage\.svg|compare\/(index\.html|workspace\.css|(?:core|ui|mount)\.mjs)|assets\/[\w.-]+)$/.test(
            path,
          ),
        "NOT_FOUND",
        404,
      );
      const content = await readFile(
        new URL("../web/dist" + path, import.meta.url),
      );
      const types: Record<string, string> = {
        ".html": "text/html",
        ".css": "text/css",
        ".mjs": "text/javascript",
        ".js": "text/javascript",
        ".svg": "image/svg+xml",
      };
      res.writeHead(200, {
        "Content-Type": types[extname(path)] || "application/octet-stream",
      });
      res.end(content);
      return;
    }
    const key = p.slice(8),
      parts = key.split("/").map(decodeURIComponent);
    if (key === "health/live") return reply({ live: true });
    if (key === "health/ready") {
      await pool.query("select 1");
      return reply({ ready: true });
    }
    if (req.headers.origin)
      check(
        req.headers.origin ===
          (process.env.PUBLIC_ORIGIN || "http://" + req.headers.host),
        "ORIGIN_DENIED",
        403,
      );
    let b: any = {};
    if (!read) {
      check(
        req.headers["content-type"]?.startsWith("application/json"),
        "JSON_REQUIRED",
        415,
      );
      let raw = "";
      req.setEncoding("utf8");
      for await (const s of req) {
        raw += s;
        check(raw.length < 1024 * 1024, "TOO_LARGE", 413);
      }
      b = JSON.parse(raw || "{}");
      // JSON.parse coalesces duplicate keys. Track decoded key strings at each object depth.
      const scopes: Set<string>[] = [];
      for (const match of raw.matchAll(/"(?:[^"\\]|\\.)*"|[{}]/g)) {
        const token = match[0];
        if (token === "{") scopes.push(new Set());
        else if (token === "}") scopes.pop();
        else if (/^\s*:/.test(raw.slice(match.index + token.length))) {
          const name = JSON.parse(token);
          const seen = scopes.at(-1)!;
          check(!seen.has(name), "DUPLICATE_KEY");
          seen.add(name);
        }
      }

      check(b && typeof b === "object" && !Array.isArray(b));
    }
    const auth = (value: string) =>
      typeof value === "string" &&
      timingSafeEqual(verifier, Buffer.from(hash(value)));
    const cookie =
        req.headers.cookie?.match(/(?:^|; *)team=([a-f0-9]+)/)?.[1] || "",
      session = sessions.get(cookie);
    if (key === "auth/login" && verb === "POST") {
      check(auth(b.token), "UNAUTHORIZED", 401);
      const sid = secret(),
        csrf = secret();
      sessions.set(sid, { csrf, expires: Date.now() + 8 * 3600000 });
      res.setHeader(
        "Set-Cookie",
        "team=" +
          sid +
          "; HttpOnly; Path=/; SameSite=Strict; Max-Age=28800" +
          (secure ? "; Secure" : ""),
      );
      return reply({ csrf, releaseScope });
    }
    if (key === "runner-enrollments/redeem" && verb === "POST")
      return reply(await tx((c) => route(c, parts, verb, b, q, () => {})));
    const bearer = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    if (key === "voyage/heartbeat" && verb === "POST")
      return reply(await tx((c) => heartbeat(c, b, bearer)));
    const scoped =
      !!bearer &&
      !!process.env.TEAM_JOB_TOKEN &&
      process.env.TEAM_JOB_TOKEN.length >= 32 &&
      timingSafeEqual(
        Buffer.from(hash(bearer)),
        Buffer.from(hash(process.env.TEAM_JOB_TOKEN)),
      );
    if (scoped) {
      check(
        parts[0] === "jobs" ||
          (read &&
            [
              "targets",
              "workspaces",
              "artifacts",
              "presets",
              "capabilities",
            ].includes(parts[0])),
        "JOB_SCOPE_ONLY",
        403,
      );
      check(
        !b.canary_id && !b.workflow && b.interface_contract===undefined &&
          (!b.model_policy_id || b.model_policy_id === "local-only"),
        "JOB_SCOPE_ONLY",
        403,
      );
    } else if (!bearer || !auth(bearer)) {
      check(session && session.expires > Date.now(), "UNAUTHORIZED", 401);
      if (!read)
        check(req.headers["x-csrf-token"] === session.csrf, "CSRF", 403);
    }
    if (read && key === "voyage/live") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "X-Accel-Buffering": "no",
      });
      res.flushHeaders();
      let previous = "",
        last = 0;
      while (
        !res.destroyed &&
        ((bearer && auth(bearer)) ||
          (sessions.get(cookie)?.expires ?? 0) > Date.now())
      ) {
        const data = JSON.stringify(await topology());
        if (data !== previous || Date.now() - last >= 3000) {
          if (!res.write("data: " + data + "\n\n")) {
            await new Promise<void>((resolve) => {
              const done = () => {
                res.off("drain", done);
                res.off("close", done);
                resolve();
              };
              res.once("drain", done);
              res.once("close", done);
            });
          }
          previous = data;
          last = Date.now();
        }
        await sleep(600);
      }
      res.end();
      return;
    }
    if (key === "auth/session") return reply({ csrf: session?.csrf, releaseScope });
    if (key === "auth/logout" && !read) {
      sessions.delete(cookie);
      return reply({ ok: true });
    }
    if (
      read &&
      parts[0] === "jobs" &&
      parts[2] === "events" &&
      q.get("format") !== "json"
    ) {
      const last = req.headers["last-event-id"],
        start = q.get("after_seq") ?? q.get("after");
      check(!last || !start || last === start, "AMBIGUOUS_CURSOR");
      let n = Number(last || start || 0);
      check(Number.isSafeInteger(n) && n >= 0);
      check(
        (await pool.query("select id from jobs where id=$1", [parts[1]]))
          .rowCount,
        "NOT_FOUND",
        404,
      );
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "X-Accel-Buffering": "no",
      });
      res.flushHeaders();
      while (
        !res.destroyed &&
        (scoped ||
          (bearer && auth(bearer)) ||
          (sessions.get(cookie) && session!.expires > Date.now()))
      ) {
        const result = await pool.query(
          "select data from events where job=$1 and seq>$2 order by seq limit 100",
          [parts[1], n],
        );
        for (const { data: v } of result.rows) {
          res.write(
            "id: " +
              v.seq +
              "\nevent: " +
              v.type +
              "\ndata: " +
              JSON.stringify(v) +
              "\n\n",
          );
          n = v.seq;
        }
        if (!result.rowCount) res.write(": keepalive\n\n");
        await sleep(750);
      }
      res.end();
      return;
    }
    if(coding && !read){
      if(parts[0]==="lab")check(codingMutation(b),"RESEARCH_DISABLED",403)
      if(parts[0]==="jobs" && parts.length===1)check(!b.canary_id && (!b.model_policy_id || b.model_policy_id==="local-only"),"LOCAL_CODING_ONLY",403)
    }
    const callbacks: Function[] = [];
    const data = await tx(async (c) => {
      const action = (scoped ? "job:" : "") + verb + " " + key,
        k = req.headers["idempotency-key"],
        digest = canonical(b);
      if (!read) {
        check(
          typeof k === "string" && k.length && k.length <= 180,
          "IDEMPOTENCY_KEY_REQUIRED",
        );
        const r = await row(
          c,
          "select * from requests where route=$1 and key=$2",
          action,
          k,
        );
        if (r) {
          if(coding && key==="jobs")check(codingJob(r.response),"RELEASE_SCOPE_CONFLICT",409)
          check(r.digest === digest, "IDEMPOTENCY_CONFLICT", 409);
          if (key === "runner-enrollments")
            r.response.secret = createHmac("sha256", owner)
              .update(r.response.target_id)
              .digest("hex");
          if (key === "lab" && r.response.kind === "memory") {
            const latest = await row(
              c,
              "select revision from lab where id=$1",
              r.response.id,
            );
            check(
              latest?.revision === r.response.revision,
              "REVISION_EXPIRED",
              409,
            );
            return latest
              ? await row(c, "select * from lab where id=$1", r.response.id)
              : r.response;
          }
          if (parts[0] === "voyage") await issue(c, r.response);
          return r.response;
        }
      }
      if (key === "jobs" && verb === "POST" && !b.client_context) {
        const label = String(req.headers["x-team-adapter"] || "api");
        b.client_context = {
          adapter_id: session
            ? "web"
            : ["cli", "acp", "mcp", "ahp"].includes(label)
              ? label
              : "api",
          client_request_id: hash(String(k)),
        };
      }
      const value: any = await route(c, parts, verb, b, q, (cb) =>
        callbacks.push(cb),
      );
      check(value, "NOT_FOUND", 404);
      if (!read) {
        const audit_id = id();
        value.audit_id = audit_id;
        const copy = { ...value };
        if (parts[0] === "voyage") await issue(c, value);
        if (key === "lab" && value.kind === "memory") delete copy.data;
        if (key === "lab" && b.action === "retrieve")
          copy.items = copy.items.map(({ id, digest, revision }: any) => ({
            id,
            digest,
            revision,
          }));
        if (key === "runner-enrollments") {
          value.secret = createHmac("sha256", owner)
            .update(value.target_id)
            .digest("hex");
          delete copy.secret;
          await c.query("update targets set enrollment=$2 where id=$1", [
            value.target_id,
            hash(value.secret),
          ]);
        }
        await c.query("insert into requests values($1,$2,$3,$4)", [
          action,
          k,
          digest,
          copy,
        ]);
        await c.query(
          "insert into audit(id,route,request_hash) values($1,$2,$3)",
          [audit_id, action, digest],
        );
      }
      return value;
    });
    callbacks.forEach((cb) => cb());
    reply(data, verb === "POST" && key === "jobs" ? 202 : 200);
  } catch (err: any) {
    if (res.headersSent) {
      res.end();
      return;
    }
    const code = err.status
      ? err.message
      : err.message === "REVISION_CONFLICT"
        ? "REVISION_CONFLICT"
        : err.name === "ZodError"
          ? "VALIDATION_FAILED"
          : "REQUEST_FAILED";
    if (process.env.DEBUG_TEST === "1")
      console.error(err.name, err.code, err.stack?.split("\n")[1]);
    reply(
      { error: { code, message: code, request_id, retryable: false } },
      err.status ?? (code === "REVISION_CONFLICT" ? 409 : 400),
    );
  }
});
attach(server);
server.listen(Number(process.env.PORT || 4310), host, () => {
  console.log("Control ready", mode);
  scheduler();
});
