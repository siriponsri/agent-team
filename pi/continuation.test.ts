import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { checkpoint, page, hash } from "./continuation.ts";
import { runPi } from "./index.ts";
import { once } from "node:events";
import { createServer } from "node:http";

test("SC05 UTF8 metadata survives paging, scoped integrity and stale cursors", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "chunk-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cp = checkpoint(dir, { async emit() {} });
  const original = {
    content: "ไฟล์ทดสอบ🚀".repeat(7000),
    next: 49152,
    digest: "file-id",
    eof: false,
  };
  let current = await cp.tool(
    "workspace.read",
    { path: "large" },
    async () => original,
  );
  const id = current.id;
  let all = "";
  for (;;) {
    all += current.content;
    if (current.eof) break;
    current = page(dir, id, current.next);
  }
  assert.deepEqual(JSON.parse(all), original);
  assert.equal(hash(all), id.slice(5));
  assert.throws(() => page(dir, id, -1));
  assert.throws(() => page(join(dir, "other"), id));
  writeFileSync(join(dir, "pages", id.slice(5) + ".json"), "{}");
  assert.throws(() => page(dir, id));
});

test("SC04 repeated failing edits stop after persisted restart budget", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "repeat-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let effects = 0,
    reason = "";
  const boot = () =>
    checkpoint(dir, {
      budget: { repeatLimit: 3 },
      async emit(_, e) {
        reason = e.stop;
      },
    });
  for (let i = 0; i < 3; i++)
    await assert.rejects(
      boot().tool("workspace.apply_patch", {}, async () => {
        effects++;
        throw Error("version mismatch");
      }),
    );
  assert.equal(effects, 3);
  assert.equal(reason, "repeated failure");
  assert.throws(boot, /budget stopped/);
});

test("SC04 SYNTHETIC_DEMO real Pi across 44 calls with bounded context projection", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "segments-"));
  let rounds = 0,
    calls = 0,
    bounds = 0;
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const buf of req) raw += buf;
    const body = JSON.parse(raw);
    assert.ok(Buffer.byteLength(raw) <= 18432);
    assert.match(raw, /GOAL_PIN/);
    assert.match(raw, /ACCEPTANCE_PIN/);
    assert.doesNotMatch(body.messages[0].content, /UNTRUSTED_OUTPUT/);
    rounds++;
    const data =
      rounds <= 44
        ? {
            tool_calls: [
              {
                index: 0,
                id: "call" + rounds,
                type: "function",
                function: {
                  name: "workspace_read",
                  arguments: JSON.stringify({ path: "input", offset: rounds }),
                },
              },
            ],
          }
        : { content: "verified" };
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const [delta, finish_reason] of [
      [{ role: "assistant" }, null],
      [data, null],
      [{}, rounds <= 44 ? "tool_calls" : "stop"],
    ]) {
      res.write(
        "data: " +
          JSON.stringify({
            id: "cmpl-" + rounds,
            created: 1720000000,
            model: "fixture",
            object: "chat.completion.chunk",
            choices: [{ delta, index: 0, finish_reason }],
          }) +
          "\n\n",
      );
    }
    res.end("data: [DONE]\n\n");
  });
  t.after(() => {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const a = server.address();
  assert.ok(a && typeof a !== "string");
  const text = await runPi({
    dir,
    role: "planner",
    session_id: "long",
    signal: AbortSignal.timeout(30000),
    model: "fixture",
    baseURL: "http://127.0.0.1:" + a.port + "/v1",
    instructions: "ACCEPTANCE_PIN",
    goal: "GOAL_PIN",
    async dispatch() {
      return { next: ++calls, content: "UNTRUSTED_OUTPUT".repeat(80) };
    },
    async emit(type) {
      if (type === "pi.checkpoint") bounds++;
    },
  });
  assert.equal(text, "verified");
  assert.equal(calls, 44);
  assert.ok(bounds > 1);
});

test("SC04 accepted model switch creates a fenced successor without resetting generation budget", async (t) => {
  const { serve } = await import("./loopback.ts");
  const endpoint = await serve();
  const dir = mkdtempSync(join(tmpdir(), "segments-"));
  t.after(() => {
    endpoint.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const opts = {
    dir,
    scope: "task/0/0",
    role: "planner",
    session_id: "first",
    budget: { totalTurns: 4 },
    signal: AbortSignal.timeout(8000),
    model: "model-A",
    baseURL: endpoint.baseURL,
    goal: "review",
    instructions: "read",
    async dispatch() {
      return {};
    },
    async emit() {},
  };
  await runPi(opts);
  const next = {
    ...opts,
    session_id: "next",
    model: "model-B",
    scope: "task/0/1",
    transition: {
      fromSession: "first",
      fromModel: "model-A",
      decision_sha256: hash("pin"),
    },
  };
  await runPi(next);
  await assert.rejects(runPi(opts), /superseded/);
  await assert.rejects(
    runPi({ ...next, scope: "task/0/2" }),
    /generation limit/,
  );
});
