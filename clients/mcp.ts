import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  api,
  artifact,
  binding,
  cancel,
  events,
  job,
  required,
  resolveDecision,
  snapshot,
} from "./api.ts";

const identifier = z.string().regex(/^[a-zA-Z0-9_-]{1,180}$/);
const request_id = identifier.describe(
  "Unique retry key. Reuse only for exactly the same operation.",
);
const job_id = identifier;
function message(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data) }] };
}
export function gateway() {
  const server = new McpServer({ name: "agent-team", version: "1.0.0" });
  server.registerTool(
    "submit_job",
    {
      description:
        "Submit the requested change once. Generate the retry key yourself and keep the returned job_id for follow-ups. Give a concise summary in the user language. Never ask users to type IDs. Use get_job for status and never submit a second job just to check progress.",
      inputSchema: { goal: z.string().min(1).max(16000), request_id },
    },
    async ({ goal, request_id }) =>
      message(await api("jobs", { ...binding(), goal }, request_id)),
  );
  server.registerTool("get_job", { inputSchema: { job_id } }, async (p) =>
    message(await snapshot(p.job_id)),
  );
  server.registerTool(
    "list_jobs",
    { inputSchema: { cursor: z.string().optional() } },
    async (p) =>
      message(
        await api(
          "jobs" + (p.cursor ? "?cursor=" + encodeURIComponent(p.cursor) : ""),
        ),
      ),
  );
  server.registerTool(
    "send_job_message",
    {
      inputSchema: {
        job_id,
        content: z.string().min(1).max(10000),
        request_id,
      },
    },
    async (p) =>
      message(
        await api(
          job(p.job_id) + "/messages",
          { content: p.content },
          p.request_id,
        ),
      ),
  );
  server.registerTool(
    "cancel_job",
    { inputSchema: { job_id, request_id } },
    async (p) => message(await cancel(p.job_id, p.request_id)),
  );
  server.registerTool(
    "get_job_artifacts",
    { inputSchema: { job_id, artifact_id: identifier.optional() } },
    async (p) =>
      message(
        p.artifact_id
          ? await artifact(p.job_id, p.artifact_id)
          : await api(job(p.job_id) + "/artifacts"),
      ),
  );
  server.registerTool(
    "get_job_events",
    { inputSchema: { job_id, after: z.number().int().nonnegative() } },
    async (p) => message(await events(p.job_id, p.after)),
  );
  server.registerTool(
    "resolve_job_decision",
    {
      inputSchema: {
        job_id,
        decision_id: identifier,
        action: z.enum(["retry", "cancel"]),
        expected_revision: z.number().int().nonnegative(),
        request_id,
      },
    },
    async (p) =>
      message(
        await resolveDecision(
          p.job_id,
          p.decision_id,
          p.action,
          p.expected_revision,
          p.request_id,
        ),
      ),
  );
  return server;
}
export function mcpHttp() {
  const secret = required("TEAM_MCP_TOKEN");
  if (secret.length < 24 || secret === required("OWNER_TOKEN"))
    throw Error("Use a separate MCP secret (24+ characters)");
  const expected = Buffer.from("Bearer " + secret);
  return createServer(async (req, res) => {
    if (req.url !== "/mcp" || req.headers.origin) {
      res.writeHead(403).end();
      return;
    }
    const token = Buffer.from(req.headers.authorization ?? "");
    if (token.length !== expected.length || !timingSafeEqual(token, expected)) {
      res.writeHead(401).end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { Allow: "POST" }).end();
      return;
    }
    const server = gateway();
    try {
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on("close", () => void server.close());
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
}
if (import.meta.main) {
  if (process.argv.includes("--stdio"))
    await gateway().connect(new StdioServerTransport());
  else mcpHttp().listen(Number(process.env.TEAM_MCP_PORT ?? 4312), "127.0.0.1");
}
