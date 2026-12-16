import {
  agent,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  type AgentContext,
} from "@agentclientprotocol/sdk";
import { Writable, Readable } from "node:stream";
import { randomUUID } from "node:crypto";
import { Links, api, id, snapshot, summary, cancel } from "./api.ts";

const output = (client: AgentContext, sessionId: string, text: string) =>
  client.notify(methods.client.session.update, {
    sessionId,
    update: {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text },
    },
  });

export function forwarding(links: Links) {
  const app = agent({ name: "agent-team" });
  const session = methods.agent.session;
  const key = (s: string) => "acp:" + id(s);
  const active = new Map<string, Promise<string>>();
  app.onRequest(methods.agent.initialize, () => ({
    protocolVersion: PROTOCOL_VERSION,
    agentInfo: { name: "agent-team", version: "1.0.0" },
    agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
  }));
  app.onRequest(session.new, () => {
    const sessionId = randomUUID();
    links.begin(key(sessionId));
    return { sessionId };
  });
  app.onRequest(session.list, async ({ params }) => {
    const result = await api(
      "jobs" +
        (params.cursor ? "?cursor=" + encodeURIComponent(params.cursor) : ""),
    );
    return {
      sessions: result.items.map((j: any) => ({
        sessionId: "job_" + j.job_id,
        cwd: params.cwd ?? process.cwd(),
        title: j.goal,
        updatedAt: j.updated_at ?? j.created_at,
      })),
      nextCursor: result.next_cursor ?? undefined,
    };
  });
  app.onRequest(session.load, async ({ params: { sessionId }, client }) => {
    if (sessionId.startsWith("job_"))
      links.begin(key(sessionId), sessionId.slice(4));
    const j = links.current(key(sessionId));
    await output(
      client,
      sessionId,
      j
        ? summary(await snapshot(j))
        : "No acknowledged job. Retry the original goal with the same session.",
    );
    return {};
  });
  app.onRequest(
    session.prompt,
    async ({ params: { sessionId, prompt }, client }) => {
      if (!prompt.every((p) => p.type === "text"))
        throw Error("Only text prompts are supported");
      if (active.has(sessionId)) throw Error("Session busy");
      const task = links.send(
        key(sessionId),
        prompt.map((p) => p.text).join("\n"),
      );
      active.set(sessionId, task);
      try {
        await output(client, sessionId, await task);
        return { stopReason: "end_turn" as const };
      } finally {
        active.delete(sessionId);
      }
    },
  );
  app.onNotification(session.cancel, async ({ params: { sessionId } }) => {
    await active.get(sessionId)?.catch(() => {});
    const j = links.current(key(sessionId));
    if (j) await cancel(j);
  });
  return app;
}
if (import.meta.main) {
  const stream = ndJsonStream(
    Writable.toWeb(process.stdout),
    Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
  );
  await forwarding(new Links()).connect(stream).closed;
}
