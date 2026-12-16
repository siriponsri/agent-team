// Minimal round-trip probe, restricted to the explicit private trial endpoint.
import { check } from "./schedule.ts";
export async function probe(origin: string, model: string) {
  const lines: string[] = [];
  const url = new URL(origin);
  check(
    url.origin === origin &&
      url.protocol === "http:" &&
      (url.hostname === "127.0.0.1" ||
        (url.port === "8080" &&
          /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(url.hostname))) &&
      /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname) &&
      model,
    "private trial URL required",
  );
  const messages: any[] = [
    {
      role: "user",
      content:
        "Call lookup once with key alpha. Then reply with only its returned number.",
    },
  ];
  async function ask() {
    const start = performance.now();
    const r = await fetch(origin + "/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(120000),
      body: JSON.stringify({
        model,
        messages,
        max_tokens: 1024,
        temperature: 0,
        tools: [
          {
            type: "function",
            function: {
              name: "lookup",
              description: "Retrieve an integer",
              parameters: {
                type: "object",
                properties: { key: { type: "string" } },
                required: ["key"],
              },
            },
          },
        ],
      }),
    });
    check(r.ok, "HTTP " + r.status);
    const data: any = await r.json();
    lines.push(
      JSON.stringify({
        model,
        elapsedMs: performance.now() - start,
        usage: data.usage,
        timings: data.timings,
      }),
    );
    return data.choices[0].message;
  }
  const m = await ask();
  const t = m.tool_calls?.[0];
  check(
    m.tool_calls?.length === 1 &&
      t.id &&
      t.function.name === "lookup" &&
      JSON.parse(t.function.arguments).key === "alpha",
    "tool call",
  );
  messages.push(
    { role: "assistant", content: m.content, tool_calls: m.tool_calls },
    { role: "tool", tool_call_id: t.id, content: "7138" },
  );
  check((await ask()).content.trim() === "7138", "continuation");
  return (
    lines.join("\n") +
    "\nTool round-trip PASS, remaining profile checks pending"
  );
}
if (import.meta.main)
  console.log(await probe(process.argv[2], process.argv[3]));
