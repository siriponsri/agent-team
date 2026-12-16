// SYNTHETIC_DEMO only. Start this explicitly from tests using disposable repositories.
import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";

export async function serve(
  expected: string[] = [],
  fullStack = false,
  managed = false,
) {
  const trace: { role: string; action: string }[] = [];
  const server = createServer(async (req, res) => {
    try {
      if (req.url !== "/v1/chat/completions" || req.method !== "POST")
        throw Error("endpoint");
      let data = "";
      for await (const chunk of req) {
        data += chunk;
        if (data.length > 4000000) throw Error("oversize");
      }
      const { messages, tools, model, stream } = JSON.parse(data);
      const system = messages.find((m: any) => m.role === "system")?.content;
      const role = /^You are the (\w+) on a remote coding team/.exec(
        system,
      )?.[1];
      if (!role || !stream || !expected.every((v) => system.includes(v)))
        throw Error("fixture context mismatch");
      const toolNames = new Set((tools ?? []).map((t: any) => t.function.name));
      const prior = messages.slice(
        messages.findLastIndex((m: any) => m.role === "user") + 1,
      );
      const actions = prior.filter((m: any) => m.role === "tool");
      const executor = ["frontend", "backend"].includes(role);
      const repair =
        fullStack && messages.filter((m: any) => m.role === "user").length > 1;
      const restage = repair && role === "backend";
      const reads = restage ? 2 : 1;
      const action =
        actions.length < reads && role !== "reporter"
          ? "workspace_read"
          : actions.length === reads && executor && (!repair || restage)
            ? "workspace_apply_patch"
            : managed && executor && actions.length === 2
              ? "terminal_start"
              : "final";
      if (action !== "final" && !toolNames.has(action))
        throw Error("expected runner tool missing");
      trace.push({ role, action });
      const id = "chatcmpl-" + randomUUID();
      res.writeHead(200, { "content-type": "text/event-stream" });
      function send(delta: object, finish_reason: string | null = null) {
        res.write(
          "data: " +
            JSON.stringify({
              id,
              object: "chat.completion.chunk",
              created: 1710000000,
              model,
              choices: [{ index: 0, delta, finish_reason }],
            }) +
            "\n\n",
        );
      }
      send({ role: "assistant" });
      if (action === "final") {
        const verdict = role === "reviewer" ? "APPROVE " : "";
        send({ content: verdict + "SYNTHETIC_DEMO " + role + " complete" });
        send({}, "stop");
      } else {
        const path = fullStack
          ? role === "backend"
            ? "api.mjs"
            : "ui.mjs"
          : "pi-demo.txt";
        let expected_digest = null;
        if (action === "workspace_apply_patch" && restage) {
          const payload = actions[1].content;
          expected_digest = JSON.parse(
            typeof payload === "string" ? payload : payload[0].text,
          ).digest;
          if (!expected_digest) throw Error("Missing version in repair turn");
        }
        const content = !fullStack
          ? "SYNTHETIC_DEMO\n"
          : role === "frontend"
            ? "import {result} from './api.mjs'\nexport const value=result\n"
            : "export const result=" + (restage ? "42" : "41") + "\n";
        const args =
          action === "terminal_start"
            ? {
                argv: [
                  "node",
                  "-e",
                  'setTimeout(()=>console.log("runner handle"),450)',
                ],
              }
            : action === "workspace_read"
              ? { path: actions.length === 0 ? "AGENTS.md" : path }
              : { changes: [{ path, expected_digest, content }] };
        send({
          tool_calls: [
            {
              index: 0,
              id: "call_" + randomUUID(),
              type: "function",
              function: { name: action, arguments: JSON.stringify(args) },
            },
          ],
        });
        send({}, "tool_calls");
      }
      res.end("data: [DONE]\n\n");
    } catch {
      if (!res.headersSent) res.writeHead(400);
      res.end("SYNTHETIC_DEMO rejected request");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw Error("Missing loopback address");
  return {
    baseURL: "http://127.0.0.1:" + address.port + "/v1",
    trace,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
