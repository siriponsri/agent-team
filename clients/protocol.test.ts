import { probe } from "./probe.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { type AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { spawn, execFileSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  client,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
} from "@agentclientprotocol/sdk";
import { AhpClient } from "@microsoft/agent-host-protocol/client";
import { WebSocketTransport } from "@microsoft/agent-host-protocol/ws";
import { Readable, Writable } from "node:stream";
import { mcpHttp } from "./mcp.ts";
import { serveAHP } from "./ahp.ts";

test(
  "SYNTHETIC_DEMO protocol peers with loopback API fixture",
  { timeout: 20000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "team-links-"));
    const env = { ...process.env };
    const jobs: any[] = [];
    const owner = randomUUID(),
      mcp = randomUUID(),
      ahp = randomUUID();
    const server = createServer(async (req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (req.headers.authorization !== "Bearer " + owner) {
        res.writeHead(401).end("{}");
        return;
      }
      const path = req.url!.slice("/api/v1/".length);
      let raw = "";
      for await (const data of req) raw += data;
      if (req.method === "POST" && !req.headers["idempotency-key"]) {
        res.writeHead(400).end("{}");
        return;
      }
      if (path === "jobs") {
        if (req.method === "POST") {
          const created = {
            ...JSON.parse(raw),
            job_id: randomUUID(),
            session_id: randomUUID(),
            created_at: new Date().toISOString(),
            state: "queued",
            worktree_id: "main",
            catalog_digest: "sha256:test",
            model_policy_id: "local-only",
          };
          jobs.push(created);
          res.end(JSON.stringify(created));
        } else res.end(JSON.stringify({ items: jobs }));
        return;
      }
      const j = jobs.find(
        (x) => "jobs/" + x.job_id === path.split("/").slice(0, 2).join("/"),
      );
      if (!j) {
        res.writeHead(404).end("{}");
        return;
      }
      if (path.endsWith("/cancel")) j.state = "cancelling";
      if (path.endsWith("/messages")) j.last = JSON.parse(raw).content;
      res.end(JSON.stringify(j));
    }).listen(0, "127.0.0.1");
    await once(server, "listening");
    Object.assign(process.env, {
      TEAM_CLIENT_DIR: dir,
      OWNER_TOKEN: owner,
      TEAM_MCP_TOKEN: mcp,
      TEAM_AHP_TOKEN: ahp,
      TEAM_TARGET: "target",
      TEAM_WORKSPACE: "workspace",
      TEAM_URL: "http://127.0.0.1:" + (server.address() as AddressInfo).port,
    });
    t.after(() => {
      server.close();
      process.env = env;
      rmSync(dir, { force: true, recursive: true });
    });
    await t.test("CLI submit", async () => {
      const proc = spawn(process.execPath, [
        "clients/cli.ts",
        "submit",
        "SYNTHETIC_DEMO CLI",
      ]);
      let output = "";
      proc.stdout.on("data", (d) => (output += d));
      assert.equal((await once(proc, "close"))[0], 0);
      assert.equal(JSON.parse(output).job_id, jobs[0].job_id);
    });
    await t.test(
      "installed editor fragments reconnect to CLI job over real MCP stdio",
      async () => {
        const run = (...args: string[]) =>
          JSON.parse(
            execFileSync(process.execPath, ["clients/install.ts", ...args], {
              encoding: "utf8",
              env: { ...process.env, OWNER_TOKEN: "", TEAM_JOB_TOKEN: owner },
            }),
          );
        const install = run("install");
        const profiles = run("profile");
        assert.deepEqual(profiles.t3.args, [install.launch, "acp"]);
        assert.ok(!JSON.stringify(profiles).includes(owner));
        assert.deepEqual(run("profile", "cursor"), profiles.cursor);
        assert.deepEqual(
          profiles.copilot.mcpServers.agentTeam,
          profiles.vscode.servers.agentTeam,
        );
        const [command, ...args] = profiles.orca.mcp.agentTeam.command;
        for (const fragment of [
          profiles.cursor.mcpServers.agentTeam,
          profiles.vscode.servers.agentTeam,
          profiles.generic.mcpServers.agentTeam,
          { command, args },
        ]) {
          assert.deepEqual(
            { command: fragment.command, args: fragment.args },
            profiles.stdio,
          );
          const client = new Client({
            name: "editor-mcp-test",
            version: "1.0.0",
          });
          try {
            await client.connect(
              new StdioClientTransport({ ...fragment, cwd: dir }),
            );
            const j = jobs[0];
            const result = await client.callTool({
              name: "get_job",
              arguments: { job_id: j.job_id },
            });
            assert.ok(!result.isError && Array.isArray(result.content));
            assert.deepEqual(JSON.parse(result.content[0].text), j);
            if (fragment === profiles.cursor.mcpServers.agentTeam) {
              const steer = await client.callTool({
                name: "send_job_message",
                arguments: {
                  job_id: j.job_id,
                  content: "same canonical job",
                  request_id: randomUUID(),
                },
              });
              assert.ok(!steer.isError);
            }
          } finally {
            await client.close();
          }
        }
        assert.equal(jobs.length, 1);
        assert.equal(jobs[0].last, "same canonical job");
        run("uninstall");
      },
    );
    await t.test(
      "AHP 1.1 WebSocket initialization, list and subscribe CLI job",
      async () => {
        const service = await serveAHP(0);
        const peer = new AhpClient(
          await WebSocketTransport.connect(
            "ws://127.0.0.1:" + service.port + "/?tkn=" + ahp,
          ),
        );
        try {
          peer.connect();
          const init = await peer.initialize({
            clientId: "test",
            protocolVersions: ["1.1.0"],
            initialSubscriptions: ["ahp-root://"],
          });
          assert.equal(init.protocolVersion, "1.1.0");
          const result = await peer.request("listSessions", {
            channel: "ahp-root://",
          });
          const uri = "qml:/" + jobs[0].job_id;
          assert.equal(result.items[0]?.resource, uri);
          const subscribed = await peer.subscribe(uri);
          const chat = (
            subscribed.result.snapshot!.state as { defaultChat: string }
          ).defaultChat;
          await peer.subscribe(chat);
          peer.dispatch(chat, {
            type: "chat/turnStarted",
            turnId: randomUUID(),
            startedAt: new Date().toISOString(),
            message: { text: "steer CLI", origin: { kind: "user" } },
          } as Parameters<AhpClient["dispatch"]>[1]);
          for (let i = 0; i < 60 && jobs[0].last !== "steer CLI"; i++)
            await new Promise((r) => setTimeout(r, 25));
          assert.equal(jobs[0].last, "steer CLI");
          assert.ok(JSON.stringify(subscribed.result).includes(jobs[0].goal));
          const channel = "ahp-session:/" + randomUUID();
          await peer.request("createSession", { channel, provider: "qml" });
          const opened = await peer.subscribe(channel);
          const chat2 = (
            opened.result.snapshot!.state as { defaultChat: string }
          ).defaultChat;
          await peer.subscribe(chat2);
          peer.dispatch(chat2, {
            type: "chat/turnStarted",
            turnId: randomUUID(),
            startedAt: new Date().toISOString(),
            message: { text: "AHP new goal", origin: { kind: "user" } },
          } as Parameters<AhpClient["dispatch"]>[1]);
          for (let i = 0; i < 60 && jobs.length < 2; i++)
            await new Promise((r) => setTimeout(r, 25));
          assert.equal(jobs[1]?.goal, "AHP new goal");
          await assert.rejects(
            peer.request("resourceRead", {
              channel: "ahp-root://",
              uri: "file:///not-a-workspace",
            }),
          );
        } finally {
          await peer.shutdown();
          await service.close();
        }
      },
    );
    await t.test(
      "ACP 1 create, reload after bridge restart and steer",
      async () => {
        let sessionId = "";
        const updates: string[] = [];
        for (let i = 0; i < 2; i++) {
          const child = spawn(process.execPath, ["clients/acp.ts"]);
          const stream = ndJsonStream(
            Writable.toWeb(child.stdin),
            Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
          );
          try {
            const c = client({ name: "fixture" });
            c.onNotification(methods.client.session.update, ({ params }) => {
              updates.push(JSON.stringify(params));
            });
            await c.connectWith(stream, async (ctx) => {
              const s = methods.agent.session;
              const init = await ctx.request(methods.agent.initialize, {
                protocolVersion: PROTOCOL_VERSION,
                clientCapabilities: {},
              });
              assert.equal(init.protocolVersion, 1);
              if (i === 0)
                sessionId = (
                  await ctx.request(s.new, { cwd: dir, mcpServers: [] })
                ).sessionId;
              else
                await ctx.request(s.load, {
                  sessionId,
                  cwd: dir,
                  mcpServers: [],
                });
              await ctx.request(s.prompt, {
                sessionId,
                prompt: [
                  {
                    type: "text",
                    text: i === 0 ? "SYNTHETIC_DEMO ACP" : "follow-up",
                  },
                ],
              });
            });
          } finally {
            child.stdin.end();
            if (child.exitCode === null && child.signalCode === null) {
              const done = once(child, "close");
              child.kill();
              await done;
            }
          }
        }
        assert.equal(jobs.length, 3);
        assert.equal(jobs[2].last, "follow-up");
        assert.ok(updates.join("").includes(jobs[2].session_id));
      },
    );
    await t.test(
      "MCP Streamable HTTP authentication and cancellation of ACP job",
      async () => {
        const s = mcpHttp().listen(0, "127.0.0.1");
        await once(s, "listening");
        const url = new URL(
          "http://127.0.0.1:" + (s.address() as AddressInfo).port + "/mcp",
        );
        const c = new Client({ name: "fixture", version: "1.0.0" });
        try {
          assert.equal((await fetch(url)).status, 401);
          await c.connect(
            new StreamableHTTPClientTransport(url, {
              requestInit: { headers: { Authorization: "Bearer " + mcp } },
            }),
          );
          assert.equal((await c.listTools()).tools.length, 8);
          const result = await c.callTool({
            name: "cancel_job",
            arguments: { job_id: jobs[2].job_id, request_id: randomUUID() },
          });
          assert.ok(!result.isError);
          assert.equal(jobs[2].state, "cancelling");
          const call = async (name:string,args:any) => {
            const item = await c.callTool({name,arguments:args});
            assert.ok(!item.isError && Array.isArray(item.content));
            return JSON.parse(item.content[0].text);
          };
          const added = await call("submit_job",{goal:"B04 MCP lifecycle",request_id:randomUUID()});
          const ref = {job_id:added.job_id};
          const current = await call("get_job",ref);
          assert.equal(current.session_id,added.session_id);
          assert.equal(current.goal,"B04 MCP lifecycle");
          await call("cancel_job",{...ref,request_id:randomUUID()});
          assert.equal((await call("get_job",ref)).state,"cancelling");
          assert.equal(jobs[0].last,"steer CLI");
          console.log("B04 MCP HTTP submit, status, cancel and identity");
          const bad = await c.callTool({
            name: "get_job",
            arguments: { job_id: "../admin/targets" },
          });
          assert.equal(bad.isError, true);
        } finally {
          await c.close();
          s.close();
        }
      },
    );
    await t.test("cross-client read-only probe", async () =>
      probe(jobs[0].job_id),
    );
  },
);
