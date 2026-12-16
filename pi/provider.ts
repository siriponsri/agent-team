import {request as unix} from 'node:http'
export function broker(body:string,pin:string,signal:AbortSignal,socketPath:string|number='/monitor/coding.sock'){
 return new Promise<Response>((resolve,reject)=>{
 const req=unix({...(typeof socketPath==='string'?{socketPath}:{host:'127.0.0.1',port:socketPath}),method:'POST',path:'/v1/chat/completions',signal,headers:{'X-Profile':pin,'Content-Length':Buffer.byteLength(body),'Content-Type':'application/json'}},res=>{
 const chunks:Buffer[]=[]
 let size=0
 res.on('data',(b:Buffer)=>{size+=b.length;if(size>8388608)res.destroy(Error('response too large'));else chunks.push(b)})
 res.on('error',reject)
 res.on('end',()=>resolve(new Response(Buffer.concat(chunks),{status:res.statusCode})))
 })
 req.on('error',reject);req.end(body)
 })
}
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";
import { randomUUID } from "node:crypto";

export type Endpoint = {
  baseURL: string;
  adoptedDigest?: string;
  model: string;
  external?: boolean;
  project?: (body: any) => Promise<string>;
  beforeGeneration?: () => unknown;
};
export function validateRoute({ baseURL, model, external }: Endpoint) {
  const u = new URL(baseURL);
  if (
    !model ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    u.pathname !== "/v1"
  )
    throw Error("Invalid inference profile");
  if (external) {
    if (
      u.protocol !== "https:" ||
      baseURL !== process.env.PI_EXTERNAL_URL ||
      !process.env.PI_EXTERNAL_KEY
    )
      throw Error("External provider not approved");
  } else if (
    u.protocol !== "http:" ||
    (!["127.0.0.1", "[::1]"].includes(u.hostname) &&
      !/^http:\/\/inference-[0-9a-f]{16}:8080\/v1$/.test(baseURL) &&
      !(
        baseURL === "http://inference:8080/v1" &&
        baseURL === process.env.PI_LOCAL_URL
      ))
  ) {
    throw Error("Local-only policy denied inference route");
  }
  return new URL("/v1/chat/completions", u);
}

// An isolated loopback bridge stops HTTP redirects, bounds turn count and keeps
// the real credential out of Pi's provider configuration and session transcript.
export async function openBridge(profile: Endpoint, signal: AbortSignal) {
  const url = validateRoute(profile);
  if(profile.adoptedDigest && (!profile.beforeGeneration||profile.external||!/^([a-f0-9]{64})$/.test(profile.adoptedDigest)))throw Error("Invalid adoption")
  if (url.hostname.startsWith("inference") && !profile.beforeGeneration)
    throw Error("GPU admission required");
  const key = profile.external
    ? process.env.PI_EXTERNAL_KEY
    : process.env.PI_LOCAL_KEY;
  const nonce = randomUUID();

  let denied: Error | undefined;
  const server = createServer(async (req, res) => {
    try {
      if (
        req.method !== "POST" ||
        req.url !== "/v1/chat/completions" ||
        req.headers.authorization !== "Bearer " + nonce
      ) {
        res.writeHead(403).end();
        return;
      }

      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 4_000_000) throw Error("Request size limit");
      }
      if (JSON.parse(body).model !== profile.model)
        throw Error("Unexpected model");
      if (denied) throw denied;
      if (profile.project) {
        try {
          body = await profile.project(JSON.parse(body));
        } catch (err) {
          denied = err as Error;
          throw err;
        }
      }
      for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted();
        try {
          await profile.beforeGeneration?.();
          break;
        } catch (error) {
          if (
            attempt < 2 &&
            error instanceof Error &&
            error.message === "GPU_BLOCKED busy"
          ) {
            await delay(1600, undefined, { signal });
            continue;
          }
          denied =
            error instanceof Error ? error : Error("GPU_BLOCKED admission");
          throw denied;
        }
      }
      const response = profile.adoptedDigest ? await broker(body,profile.adoptedDigest,signal) : await fetch(url, {
        method: "POST",
        redirect: "error",
        signal,
        body,
        headers: {
          "content-type": "application/json",
          ...(key ? { authorization: "Bearer " + key } : {}),
        },
      });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw Error("Inference failed");
      }
      // Never send an unfinished tool call to Pi. Limit the entire generation
      // and verify the SSE frames before releasing the response to the engine.
      try {
        const reader = response.body.getReader();
        const chunks: Buffer[] = [];
        let size = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 8_388_608) {
            await reader.cancel();
            throw Error("RESPONSE_LIMIT");
          }
          chunks.push(Buffer.from(value));
        }
        const bytes = Buffer.concat(chunks);
        validateFrames(new TextDecoder("utf8", { fatal: true }).decode(bytes));
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(bytes);
      } catch (e) {
        denied = Error("INVALID_MODEL_STREAM");
        throw e;
      }
    } catch {
      if (!res.headersSent) res.writeHead(400);
      res.end("Model request rejected or unavailable");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw Error("Missing server address");
  return {
    baseUrl: "http://127.0.0.1:" + address.port + "/v1",
    apiKey: nonce,
    assertAdmitted() {
      if (denied) throw denied;
    },
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
export function validateFrames(s: string) {
  let finish: string | null = null,
    done = false;
  const calls = new Map<number, string>();
  for (const line of s.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith(":")) continue;
    if (done || !line.startsWith("data:")) throw Error("UNEXPECTED_FRAME");
    const data = line.slice(5).trim();
    if (data === "[DONE]") {
      done = true;
      continue;
    }
    const packet = JSON.parse(data);
    if (!Array.isArray(packet.choices) || packet.choices.length > 1)
      throw Error("BAD_CHOICES");
    if (!packet.choices.length) continue;
    const c = packet.choices[0];
    if (finish || c.index !== 0 || !c.delta) throw Error("INVALID_DELTA");
    for (const a of c.delta.tool_calls ?? []) {
      if (!Number.isSafeInteger(a.index) || a.index < 0 || a.index > 64)
        throw Error("INVALID_CALL");
      calls.set(
        a.index,
        (calls.get(a.index) ?? "") + (a.function?.arguments ?? ""),
      );
    }
    if (c.finish_reason != null) finish = c.finish_reason;
  }
  if (!done || finish !== (calls.size ? "tool_calls" : "stop"))
    throw Error("INCOMPLETE_RESPONSE");
  for (const args of calls.values()) {
    const v = JSON.parse(args);
    if (!v || Array.isArray(v) || typeof v !== "object")
      throw Error("INVALID_ARGUMENTS");
  }
}
