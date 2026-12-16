import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { runPi, inspectPi, type PiOptions } from "./index.ts";
import { validateRoute } from "./provider.ts";

test("Pi local-only inference rejects remote host, confusing URL and implicit escalation", () => {
  for (const baseURL of [
    "https://example.org/v1",
    "http://127.0.0.1.example.org/v1",
    "http://one@127.0.0.1/v1",
  ])
    assert.throws(() => validateRoute({ baseURL, model: "synthetic" }));
  assert.throws(() =>
    validateRoute({
      baseURL: "https://example.invalid/v1",
      model: "synthetic",
      external: true,
    }),
  );
});

test("real Pi SDK SYNTHETIC_DEMO OpenAI SSE, runner-only extension dispatch, restart and failure isolation", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "team-pi-"));
  await writeFile(join(dir, "AGENTS.md"), "DO_NOT_INCLUDE_HOST_TRAP");
  const requests: any[] = [],
    events: any[] = [],
    calls: any[] = [];
  let mode = "normal";
  let followed = false;
  const server = createServer(async (req, res) => {
    if (req.url !== "/v1/chat/completions") {
      followed = true;
      res.writeHead(404).end();
      return;
    }
    if (mode === "redirect") {
      res.writeHead(307, { location: "/external" }).end();
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    if (mode === "hang") {
      controller.abort();
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    function send(delta: object, finish_reason: string | null = null) {
      res.write(
        "data: " +
          JSON.stringify({
            id: "chatcmpl-" + requests.length,
            object: "chat.completion.chunk",
            created: 1710000000,
            model: "synthetic",
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          "\n\n",
      );
    }
    send({ role: "assistant" });
    if (mode === "partial" || mode === "malformed") {
      send({
        tool_calls: [
          {
            index: 0,
            id: "invalid",
            type: "function",
            function: {
              name: "workspace_read",
              arguments: mode === "partial" ? '{"path":"a"}' : '{"path":',
            },
          },
        ],
      });
      send({}, "tool_calls");
      res.end(mode === "partial" ? "" : "data: [DONE]\n\n");
      return;
    }
    if (requests.length === 1) {
      send({
        tool_calls: [
          {
            index: 0,
            id: "read1",
            type: "function",
            function: {
              name: "workspace_read",
              arguments: '{"path":"AGENTS.md"}',
            },
          },
        ],
      });
      send({}, "tool_calls");
    } else {
      send({ content: "SYNTHETIC_DEMO ok" });
      send({}, "stop");
    }
    res.end("data: [DONE]\n\n");
  });
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    await rm(dir, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const ad = server.address();
  assert.ok(ad && typeof ad !== "string");
  const controller = new AbortController();
  const options: PiOptions = {
    dir,
    role: "planner",
    session_id: "job-1",
    signal: controller.signal,
    model: "synthetic",
    baseURL: "http://127.0.0.1:" + ad.port + "/v1",
    instructions: "CATALOG_SENTINEL",
    goal: "!touch host-trap",
    async emit(type, payload) {
      events.push({ type, ...payload });
    },
    async dispatch(tool, args) {
      calls.push({ tool, args });
      return { content: "RUNNER_SENTINEL" };
    },
  };
  assert.equal(await runPi(options), "SYNTHETIC_DEMO ok");
  assert.deepEqual(calls, [
    { tool: "workspace.read", args: { path: "AGENTS.md" } },
  ]);
  assert.equal(requests.length, 2);
  assert.match(JSON.stringify(requests[0]), /CATALOG_SENTINEL/);
  assert.match(JSON.stringify(requests[1]), /RUNNER_SENTINEL/);
  assert.doesNotMatch(JSON.stringify(requests), /DO_NOT_INCLUDE_HOST_TRAP/);
  const names = requests[0].tools.map((tool: any) => tool.function.name);
  assert.ok(names.includes("workspace_read"));
  assert.ok(
    !names.some((n: string) =>
      [
        "read",
        "bash",
        "edit",
        "write",
        "terminal_start",
        "workspace_apply_patch",
      ].includes(n),
    ),
  );
  const first = await inspectPi(options);
  assert.ok(first.pi_session_id);
  await assert.rejects(
    runPi({ ...options, model: "unauthorized-change" }),
    /migration required/,
  );
  await runPi({ ...options, goal: "continue" });
  assert.equal((await inspectPi(options)).pi_session_id, first.pi_session_id);
  assert.match(JSON.stringify(requests[2]), /RUNNER_SENTINEL/);
  assert.ok(events.some((e) => e.type === "pi.tool_execution_end" && !e.error));
  assert.ok(events.some((e) => e.type === "pi.attached" && e.resumed));
  await runPi({ ...options, role: "reporter" });
  assert.doesNotMatch(JSON.stringify(requests[3]), /RUNNER_SENTINEL/);
  for (const invalid of ["partial", "malformed"]) {
    mode = invalid;
    const prior: number = calls.length;
    await assert.rejects(
      runPi({ ...options, session_id: invalid, role: "planner" }),
    );
    assert.equal(calls.length, prior);
  }
  mode = "redirect";
  await assert.rejects(runPi({ ...options, role: "frontend" }));
  assert.equal(followed, false);
  mode = "hang";
  await assert.rejects(runPi({ ...options, role: "backend", scope: "test" }), {
    name: "AbortError",
  });
  await assert.rejects(
    runPi({
      ...options,
      role: "backend",
      scope: "next",
      signal: new AbortController().signal,
    }),
    /budget stopped: cancelled/,
  );
});

test("SYNTHETIC_DEMO E2E provider advances through read, patch and review", async (t) => {
  const { serve } = await import("./loopback.ts");
  const endpoint = await serve(["CATALOG_SENTINEL"]);
  const dir = await mkdtemp(join(tmpdir(), "team-pi-demo-"));
  t.after(async () => {
    endpoint.close();
    await rm(dir, { recursive: true, force: true });
  });
  const calls: string[] = [];
  const options: PiOptions = {
    session_id: "job-2",
    role: "backend",
    dir,
    goal: "demo",
    instructions: "CATALOG_SENTINEL",
    model: "synthetic",
    signal: new AbortController().signal,
    baseURL: endpoint.baseURL,
    async emit() {},
    async dispatch(name) {
      calls.push(name);
      return { ok: true };
    },
  };
  await runPi(options);
  assert.match(await runPi({ ...options, role: "reviewer" }), /^APPROVE/);
  assert.deepEqual(calls, [
    "workspace.read",
    "workspace.apply_patch",
    "workspace.read",
  ]);
  assert.deepEqual(
    endpoint.trace.map((t) => t.action),
    [
      "workspace_read",
      "workspace_apply_patch",
      "final",
      "workspace_read",
      "final",
    ],
  );
});

test("admission is enforced again after runner calls", async (t) => {
  const { serve } = await import("./loopback.ts");
  const endpoint = await serve();
  const dir = await mkdtemp(join(tmpdir(), "team-pi-drain-"));
  t.after(async () => {
    endpoint.close();
    await rm(dir, { recursive: true, force: true });
  });
  let sampled = 0;
  await assert.rejects(
    runPi({
      session_id: "job-3",
      role: "backend",
      dir,
      goal: "demo",
      instructions: "",
      model: "synthetic",
      signal: new AbortController().signal,
      baseURL: endpoint.baseURL,
      beforeGeneration() {
        if (++sampled > 1) throw Error("GPU_BLOCKED QA");
      },
      async emit() {},
      async dispatch() {
        return { ok: true };
      },
    }),
    /GPU_BLOCKED QA/,
  );
  assert.equal(endpoint.trace.length, 1);
});

test("SYNTHETIC_DEMO full-stack repair reads a fresh base and never creates the UI twice", async (t) => {
  const { serve } = await import("./loopback.ts");
  const endpoint = await serve([], true);
  const dir = await mkdtemp(join(tmpdir(), "team-pi-stack-"));
  t.after(async () => {
    endpoint.close();
    await rm(dir, { recursive: true, force: true });
  });
  const changes: any[] = [];
  for (const goal of ["initial", "REPAIR: verification failed"])
    for (const role of ["frontend", "backend"]) {
      await runPi({
        session_id: "job-4",
        role,
        dir,
        goal,
        instructions: "",
        model: "synthetic",
        signal: new AbortController().signal,
        baseURL: endpoint.baseURL,
        async emit() {},
        async dispatch(name, args) {
          if (name === "workspace.apply_patch") changes.push(args.changes[0]);
          return { digest: args.path === "api.mjs" ? "version41" : "other" };
        },
      });
    }
  assert.deepEqual(
    changes.map((v) => v.path),
    ["ui.mjs", "api.mjs", "api.mjs"],
  );
  assert.match(changes[1].content, /41/);
  assert.match(changes[2].content, /42/);
  assert.equal(changes[2].expected_digest, "version41");
});
