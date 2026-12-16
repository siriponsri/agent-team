import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { Runner } from "../runner/engine.ts";
import { git } from "../runner/tools.ts";
import { digest } from "../runner/wire.ts";
import { hash } from "../pi/continuation.ts";

test(
  "SC04 live Pi + runner SQLite survive three SIGKILL boundaries across >40 tools SYNTHETIC_DEMO",
  { timeout: 60000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "pi-crash-"));
    const root = join(dir, "checkout"),
      home = join(dir, "journal"),
      pi = join(dir, "sessions");
    mkdirSync(root);
    mkdirSync(home);
    git(root, "init", "-q");
    writeFileSync(join(root, "large.txt"), "UNTRUSTED_OUTPUT".repeat(300));
    const binding = {
      home,
      root,
      target_id: "target",
      workspace_id: "project",
      profile: "trusted-native",
    };
    let runner = new Runner(binding);
    let stage = "",
      child: ChildProcess,
      turns = 0,
      writeSeq = 0,
      writeDeliveries = 0,
      recovered = 0,
      checkpoints = 0;
    const expires = new Date(Date.now() + 120000).toISOString();
    const observed = new Set<string>();
    const failures: unknown[] = [];
    const server = createServer(async (req, res) => {
      try {
        let body = "";
        for await (const b of req) body += b;
        const input = JSON.parse(body);
        if (req.url === "/dispatch") {
          const { name, args, ordinal } = input;
          assert.ok(Number.isSafeInteger(ordinal));
          const op = {
            operation_id: "op-" + ordinal,
            job_id: "job",
            task_id: "task",
            target_id: "target",
            workspace_id: "project",
            worktree_id: "main",
            grant_id: "project",
            policy_revision: 1,
            writer_generation: 1,
            catalog_digest: "sha256:" + hash("catalog"),
            tool: name,
            tool_version: "1",
            arguments: args,
            timeout_seconds: 60,
            lease_expires_at: expires,
          };
          runner.emit = () => {};
          await runner.dispatch({ ...op, input_digest: digest(op) });
          const receipt: any = runner.query(op.operation_id);
          assert.equal(
            receipt.state,
            "completed",
            JSON.stringify(receipt.error),
          );
          observed.add(op.operation_id);
          if (name === "workspace.apply_patch") {
            writeDeliveries++;
            if (!writeSeq) writeSeq = receipt.receipt_seq;
            assert.equal(receipt.receipt_seq, writeSeq);
            if (stage === "receipt") {
              child.kill("SIGKILL");
              return;
            }
          }
          res.end(
            JSON.stringify({
              ...receipt.result,
              _operation_id: op.operation_id,
            }),
          );
          return;
        }
        if (req.url === "/event") {
          if (input.type === "pi.receipt.recovered") recovered++;
          if (input.type === "pi.checkpoint") checkpoints++;
          if (input.payload.speaker === "assistant") {
            assert.match(input.payload.request_sha256, /^[0-9a-f]{64}$/);
            assert.ok(!body.includes("UNTRUSTED_OUTPUT"));
          }
          res.end("{}");
          return;
        }
        for (const pin of [
          "GOAL_PIN",
          "ACCEPTANCE_PIN",
          "SOURCE_PIN",
          "DECISION_PIN",
          "RISK_PIN",
          "ARTIFACT_PIN",
        ])
          assert.ok(body.includes(pin));
        assert.ok(Buffer.byteLength(body) <= 18432);
        assert.ok(!input.messages[0].content.includes("UNTRUSTED_OUTPUT"));
        turns++;
        if (stage === "generation" && turns === 4) {
          child.kill("SIGKILL");
          return;
        }
        const patch =
          stage === "receipt" || (stage === "finish" && turns === 12);
        const done = turns >= 49;
        const call = {
          index: 0,
          id: "id" + turns,
          type: "function",
          function: {
            name: patch ? "workspace_apply_patch" : "workspace_read",
            arguments: JSON.stringify(
              patch
                ? {
                    changes: [
                      {
                        path: "once.txt",
                        expected_digest: null,
                        content: "written once",
                      },
                    ],
                  }
                : { path: "large.txt", offset: turns },
            ),
          },
        };
        res.writeHead(200, { "content-type": "text/event-stream" });
        const frames = [
          [{ role: "assistant" }, null],
          [done ? { content: "verified" } : { tool_calls: [call] }, null],
          [{}, done ? "stop" : "tool_calls"],
        ];
        for (const [delta, finish_reason] of frames)
          res.write(
            "data: " +
              JSON.stringify({
                id: "cmpl-" + turns,
                object: "chat.completion.chunk",
                model: "synthetic",
                created: 1700000000,
                choices: [{ delta, index: 0, finish_reason }],
              }) +
              "\n\n",
          );
        res.end("data: [DONE]\n\n");
      } catch (error) {
        failures.push(error);
        res.writeHead(400).end();
      }
    });
    t.after(() => {
      child?.kill("SIGKILL");
      server.close();
      server.closeAllConnections();
      runner.close();
      rmSync(dir, { recursive: true, force: true });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    assert.ok(addr && typeof addr !== "string");
    for (stage of ["generation", "checkpoint", "receipt", "finish", "cached"]) {
      child = spawn(
        process.execPath,
        ["pi/segment-worker.ts", pi, "http://127.0.0.1:" + addr.port, stage],
        { stdio: "inherit" },
      );
      const [code, signal] = await once(child, "exit");
      if (failures.length) throw failures[0];
      if (["finish", "cached"].includes(stage)) assert.equal(code, 0);
      else assert.equal(signal, "SIGKILL");
      runner.close();
      runner = new Runner(binding);
    }
    assert.equal(turns, 49);
    assert.equal(recovered, 1);
    assert.ok(checkpoints > 4);
    assert.equal(writeDeliveries, 2);
    assert.ok(observed.size > 40);
    for (const id of observed)
      assert.equal(runner.query(id).state, "completed");
    assert.equal(readFileSync(join(root, "once.txt"), "utf8"), "written once");
  },
);
