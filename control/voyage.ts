import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { all, get, put, check, now, id, hash, type DB } from "./store.ts";
const label = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .regex(/^[^\x00-\x1f]+$/);
const n = z.number().nonnegative().optional(),
  pct = z.number().min(0).max(100).optional();
const sample = z.strictObject({
  cpu: pct,
  ram: n,
  ramTotal: n,
  disk: n,
  diskTotal: n,
  netIn: n,
  netOut: n,
  uptime: n,
  gpus: z
    .array(
      z.strictObject({
        name: label,
        uuid: label.optional(),
        util: pct,
        vram: n,
        vramTotal: n,
        temp: z.number().min(-100).max(250).optional(),
        watts: n,
      }),
    )
    .max(64)
    .default([]),
  models: z
    .array(
      z.strictObject({
        name: label,
        runtime: label,
        status: z.enum(["loaded", "available", "offline", "error"]),
        latency: n,
        tokensPerSec: n,
        queue: n,
        requests: n,
        errors: n,
        context: n,
      }),
    )
    .max(512)
    .default([]),
  issues: z.array(label).max(32).default([]),
});
const host = "voyage-host",
  alias = "voyage-model";
const token = (server: string, nonce: string) =>
  server +
  "." +
  createHmac("sha256", process.env.OWNER_TOKEN!)
    .update("voyage:" + server + ":" + nonce)
    .digest("hex");
export async function issue(c: DB, v: any) {
  if (!v.pairNonce) return;
  const h = await get(c, host, v.id);
  check(h?.nonce === v.pairNonce, "PAIR_EXPIRED", 409);
  v.token = token(v.id, h.nonce);
  delete v.pairNonce;
}
export async function heartbeat(c: DB, b: any, bearer = "") {
  check(/^[a-f0-9-]{36}\.[a-f0-9]{64}$/.test(bearer), "PAIR_REQUIRED", 401);
  const key = bearer.split(".")[0]!,
    h = await get(c, host, key);
  check(
    h?.enabled &&
      timingSafeEqual(
        Buffer.from(hash(bearer)),
        Buffer.from(hash(token(key, h.nonce))),
      ),
    "PAIR_DENIED",
    403,
  );
  check(Buffer.byteLength(JSON.stringify(b)) <= 262144, "TOO_LARGE", 413);
  const s = sample.parse(b);
  check(
    !h.lastSeen || Date.now() - Date.parse(h.lastSeen) >= 2000,
    "RATE_LIMIT",
    429,
  );
  const at = now();
  // Store the full latest sample, plus bounded numeric history. No agent-provided timestamps.
  const { models, issues, ...metrics } = s;
  check(
    new Set(models.map((m) => m.name)).size === models.length,
    "DUPLICATE_MODEL",
  );
  const alerts = [...issues];
  if (s.diskTotal && (s.disk ?? 0) / s.diskTotal >= 0.9)
    alerts.push("disk-high");
  if (s.ramTotal && (s.ram ?? 0) / s.ramTotal >= 0.9) alerts.push("ram-high");
  if (s.gpus.some((g) => g.vramTotal && (g.vram ?? 0) / g.vramTotal >= 0.9))
    alerts.push("vram-high");
  if (s.gpus.some((g) => (g.temp ?? 0) >= 85)) alerts.push("gpu-hot");

  h.history = [...h.history, { ...metrics, at, models: [], issues: [] }].slice(
    -60,
  );
  h.sample = { ...s, issues: alerts, at };
  h.lastSeen = at;
  await put(c, host, key, h);
  return { at };
}
export async function voyage(c: DB, parts: string[], method: string, b: any) {
  const [, kind, key] = parts;
  if (method === "GET" && parts.length === 1) {
    const servers = (await all(c, host)).map(({ nonce, ...v }) => ({
      ...v,
      online: !!(
        v.enabled &&
        v.lastSeen &&
        Date.now() - Date.parse(v.lastSeen) < 60000 &&
        Date.now() >= Date.parse(v.lastSeen)
      ),
    }));
    return { servers, models: await all(c, alias) };
  }
  check(
    method === "POST" &&
      ["model", "server"].includes(kind!) &&
      parts.length <= 3 &&
      key !== "",
  );
  const bucket = kind === "model" ? alias : host;
  if (!key) {
    const key = id();
    if (bucket === alias) {
      const data = z
        .strictObject({ name: label, serverId: z.uuid(), match: label })
        .parse(b);
      check(await get(c, host, data.serverId), "UNKNOWN_SERVER", 404);
      check(
        !(await all(c, alias)).some(
          (m) => m.serverId === data.serverId && m.match === data.match,
        ),
        "ALREADY_REGISTERED",
        409,
      );
      await put(c, alias, key, { ...data, id: key, enabled: true });
      return { id: key };
    }
    const { name, environment } = z.strictObject({ name: label, environment: label.optional() }).parse(b);
    const nonce = id();
    await put(c, host, key, {
      id: key,
      name,
      ...(environment ? { environment } : {}),
      nonce,
      enabled: true,
      lastSeen: null,
      sample: null,
      history: [],
    });
    return { id: key, pairNonce: nonce };
  }
  const v = await get(c, bucket, key);
  check(v, "NOT_FOUND", 404);
  const d = z
    .strictObject({
      name: label.optional(),
      ...(bucket === host ? { environment: label.nullable().optional() } : {}),
      enabled: z.boolean().optional(),
      remove: z.literal(true).optional(),
      rotate: z.literal(true).optional(),
    })
    .parse(b);
  check(Object.keys(d).length && (!d.rotate || bucket === host));
  if (d.remove) {
    check(Object.keys(d).length === 1);
    await c.query(
      "delete from settings where (kind=$1 and id=$2) or ($1='voyage-host' and kind='voyage-model' and data->>'serverId'=$2)",
      [bucket, key],
    );
    return { id: key };
  }
  if (d.name) v.name = d.name;
  if ("environment" in d) {
    if (d.environment === null) delete v.environment;
    else if (d.environment) v.environment = d.environment;
  }
  if (d.enabled !== undefined) v.enabled = d.enabled;
  if (d.rotate) v.nonce = id();
  if (bucket === host && (d.rotate || !v.enabled)) {
    v.lastSeen = null;
    v.sample = null;
    v.history = [];
  }
  await put(c, bucket, key, v);
  return { id: key, ...(d.rotate ? { pairNonce: v.nonce } : {}) };
}
