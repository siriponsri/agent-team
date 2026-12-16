/** Read-only protocol verification for a recently-created real platform job. */
import { client, methods, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { AhpClient } from "@microsoft/agent-host-protocol/client";
import { WebSocketTransport } from "@microsoft/agent-host-protocol/ws";
import { mkdtempSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { type AddressInfo } from "node:net";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Links, id } from "./api.ts";
import { forwarding } from "./acp.ts";
import { serveAHP } from "./ahp.ts";
import { mcpHttp } from "./mcp.ts";

export async function probe(jobId: string) {
  const expected = JSON.parse(
    (
      await promisify(execFile)(
        process.execPath,
        [
          fileURLToPath(new URL("./cli.ts", import.meta.url)),
          "show",
          id(jobId),
        ],
        { maxBuffer: 16 * 1024 * 1024 },
      )
    ).stdout.toString(),
  );
  const verify = (data: any) => {
    for (const field of [
      "session_id",
      "target_id",
      "workspace_id",
      "job_id",
      "worktree_id",
      "catalog_digest",
      "model_policy_id",
    ]) {
      assert.ok(expected[field], field + " absent");
      assert.equal(data[field], expected[field], field + " mismatch");
    }
  };
  verify(expected);
  const dir = mkdtempSync(join(tmpdir(), "agent-team-read-probe-"));
  const env = { ...process.env };
  try {
    process.env.TEAM_CLIENT_DIR = dir;
    process.env.TEAM_MCP_TOKEN = randomUUID();
    process.env.TEAM_AHP_TOKEN = randomUUID();
    const links = new Links();
    try {
      const c = client({ name: "team-probe" });
      let update;
      c.onNotification(methods.client.session.update, ({ params }) => {
        if (
          params.update.sessionUpdate === "agent_message_chunk" &&
          params.update.content.type === "text"
        )
          update = JSON.parse(params.update.content.text);
      });
      await c.connectWith(forwarding(links), async (ctx) => {
        await ctx.request(methods.agent.initialize, {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: {},
        });
        await ctx.request(methods.agent.session.load, {
          sessionId: "job_" + jobId,
          cwd: dir,
          mcpServers: [],
        });
      });
      verify(update);
    } finally {
      links.db.close();
    }
    const s = mcpHttp().listen(0, "127.0.0.1");
    await once(s, "listening");
    const m = new Client({ name: "team-probe", version: "1.0.0" });
    try {
      const url = new URL(
        "http://127.0.0.1:" + (s.address() as AddressInfo).port + "/mcp",
      );
      await m.connect(
        new StreamableHTTPClientTransport(url, {
          requestInit: {
            headers: { Authorization: "Bearer " + process.env.TEAM_MCP_TOKEN },
          },
        }),
      );
      const result = await m.callTool({
        name: "get_job",
        arguments: { job_id: jobId },
      });
      assert.ok(!result.isError && Array.isArray(result.content));
      verify(JSON.parse(result.content[0].text));
    } finally {
      await m.close();
      s.close();
    }
    const stdio = new Client({ name: "editor-probe", version: "1.0.0" });
    try {
      await stdio.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [
            fileURLToPath(new URL("./mcp.ts", import.meta.url)),
            "--stdio",
          ],
          env: Object.fromEntries(
            [
              "TEAM_TARGET",
              "TEAM_WORKSPACE",
              "OWNER_TOKEN",
              "TEAM_URL",
              "NODE_EXTRA_CA_CERTS",
            ].flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : [])),
          ),
        }),
      );
      const result = await stdio.callTool({
        name: "get_job",
        arguments: { job_id: jobId },
      });
      assert.ok(!result.isError && Array.isArray(result.content));
      verify(JSON.parse(result.content[0].text));
    } finally {
      await stdio.close();
    }
    const service = await serveAHP(0);
    try {
      const peer = new AhpClient(
        await WebSocketTransport.connect(
          "ws://127.0.0.1:" +
            service.port +
            "/?tkn=" +
            process.env.TEAM_AHP_TOKEN,
        ),
      );
      try {
        peer.connect();
        await peer.initialize({
          clientId: "team-probe",
          protocolVersions: ["1.1.0"],
          initialSubscriptions: ["ahp-root://"],
        });
        const list = await peer.request("listSessions", {
          channel: "ahp-root://",
        });
        const uri = "qml:/" + jobId;
        assert.ok(
          list.items.some((row) => row.resource === uri),
          "job not on first AHP page",
        );
        const result = await peer.subscribe(uri);
        const state = result.result.snapshot!.state as { defaultChat: string };
        const chat = await peer.subscribe(state.defaultChat);
        const transcript = JSON.stringify(chat.result);
        assert.ok(
          transcript.includes(expected.session_id) &&
            transcript.includes(expected.job_id),
          "AHP transcript identity mismatch",
        );
      } finally {
        await peer.shutdown();
      }
    } finally {
      await service.close();
    }
    console.log(
      "PASS CLI, ACP v1, MCP HTTP and stdio, AHP 1.1 shared job and session (protocol peers)",
    );
  } finally {
    process.env = env;
    rmSync(dir, { recursive: true, force: true });
  }
}
if (import.meta.main) await probe(process.argv[2]);
