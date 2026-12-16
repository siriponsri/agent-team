import {
  createHost,
  listen,
  fileSessions,
  type Agent,
  type Session,
  type Start,
  type Bag,
} from "@ahpd/sdk";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  Links,
  api,
  cancel,
  id,
  required,
  snapshot,
  stateDir,
  summary,
} from "./api.ts";

function listed(j: any) {
  return {
    id: id(j.job_id),
    title: j.goal,
    createdAt: j.created_at,
    modifiedAt: j.updated_at ?? j.created_at,
    workingDirectories: [],
    _meta: { job_id: j.job_id, session_id: j.session_id, state: j.state },
  };
}
function history(j: any) {
  return [
    {
      id: "snapshot-" + id(j.job_id),
      startedAt: j.created_at,
      message: { text: j.goal, origin: { kind: "user" as const } },
      state: "complete" as const,
      usage: undefined,
      responseParts: [
        { kind: "markdown", id: "snapshot", content: summary(j) },
      ],
    },
  ];
}
async function create(start: Start, links: Links): Promise<Session> {
  const key = "ahp:" + start.chatUri;
  links.begin(key, start.resume);
  const j = links.current(key);
  const prior = j ? await snapshot(j) : undefined;
  const turns: Bag[] = prior ? history(prior) : [];
  let title = prior?.goal ?? "Agent Team";
  let modified =
    prior?.updated_at ?? prior?.created_at ?? new Date().toISOString();
  let active: Bag | undefined,
    draft: Bag | undefined,
    pending: Promise<string> | undefined;
  const status = () => (active ? 8 : 1);
  const chat = () => ({
    resource: start.chatUri,
    title,
    status: status(),
    modifiedAt: modified,
  });
  const disabled = async () => false;
  return {
    uri: start.uri,
    chatUri: start.chatUri,
    models: () => [],
    agentId: () => links.current(key) ?? undefined,
    customizations: () => [],
    allTurns: () => turns,
    status,
    activity: () => (active ? "Forwarding" : undefined),
    title: () => title,
    modifiedAt: () => modified,
    workingDirectories: () => [],
    settings: () => ({}),
    sessionState: () => ({
      provider: "qml",
      title,
      status: status(),
      lifecycle: "ready",
      activeClients: [],
      chats: [chat()],
      defaultChat: start.chatUri,
    }),
    chatState: () => ({
      ...chat(),
      turns,
      activeTurn: active,
      draft,
      pendingMessages: [],
      inputRequests: [],
    }),
    async sendMessage(turnId, text) {
      const now = Date.now();
      if (!links.current(key)) title = text.slice(0, 140);
      active = {
        id: turnId,
        startedAt: new Date(now).toISOString(),
        message: { text, origin: { kind: "user" } },
        responseParts: [],
      };
      const retry = createHash("sha256")
        .update(JSON.stringify([key, turnId]))
        .digest("hex");
      pending = links.send(key, text, retry);
      let content: string;
      try {
        content = await pending;
      } catch (e) {
        active = undefined;
        throw e;
      } finally {
        pending = undefined;
      }
      const part = { id: turnId + "-job", kind: "markdown", content };
      start.emit("chat", { type: "chat/responsePart", turnId, part });
      const duration = Date.now() - now;
      turns.push({
        ...active,
        responseParts: [part],
        state: "complete",
        duration,
      });
      modified = new Date().toISOString();
      active = undefined;
      start.emit("chat", { type: "chat/turnComplete", turnId, duration });
    },
    async abort() {
      await pending?.catch(() => {});
      const current = links.current(key);
      if (current) await cancel(current);
    },
    setDraft(value) {
      draft = value;
    },
    changeModel() {
      throw Error("Model is controlled by the team profile");
    },
    changeAgent() {
      throw Error("Fixed team");
    },
    confirm: () => false,
    answer: () => false,
    setCustomizationEnabled: disabled,
    startMcpServer: disabled,
    stopMcpServer: disabled,
    close() {},
  };
}
export function backend(
  links: Links,
  store: ReturnType<typeof fileSessions>,
): Agent {
  function canonical(j: any) {
    const row = listed(j);
    if (!store.provider(row.id)) {
      store.setProvider(row.id, "qml");
      store.setExternal?.(row.id, false);
      store.setUri?.(row.id, "qml:/" + row.id);
    }
    return row;
  }
  return {
    provider: "qml",
    displayName: "QML Agent Team",
    schema: () => ({ properties: {} }),
    defaults: () => ({}),
    async list() {
      const result = [];
      let cursor;
      do {
        const page = await api(
          "jobs" + (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""),
        );
        result.push(...page.items.map(canonical));
        cursor = page.next_cursor;
      } while (cursor);
      return result;
    },
    async find(j) {
      try {
        return canonical(await snapshot(j));
      } catch (e) {
        if (String(e).includes("404 ")) return undefined;
        throw e;
      }
    },
    transcript: async (j) => history(await snapshot(j)),
    create: (start) => create(start, links),
  };
}
export async function serveAHP(
  port = Number(process.env.TEAM_AHP_PORT ?? 4313),
) {
  const token = required("TEAM_AHP_TOKEN");
  if (token.length < 24 || token === required("OWNER_TOKEN"))
    throw Error("Use a separate AHP secret (24+ characters)");
  const links = new Links();
  const sessions = fileSessions({ dir: join(stateDir(), "sessions") });
  const host = createHost({
    path: stateDir(),
    agents: [backend(links, sessions)],
    sessions,
  });
  const listener = await listen({ host: "127.0.0.1", port, token }, (peer) =>
    host.accept(peer),
  );
  return {
    port: listener.port,
    async close() {
      await listener.close();
      await host.close();
      links.db.close();
    },
  };
}
if (import.meta.main) {
  const service = await serveAHP();
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => void service.close());
}
