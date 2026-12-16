import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

export const ENGINE = "1e9833634c24256df310081363d95835989b54fe";
export const hex = (data: string) =>
  createHash("sha256").update(data).digest("hex");
export function check(ok: unknown, why: string): asserts ok {
  if (!ok) throw Error("GPU_BLOCKED " + why);
}
const valid = (n: number) => Number.isFinite(n) && n > 0;
const hash = (s: string) => /^[a-f0-9]{64}$/.test(s);
export type Profile = {
  id: string;
  model: string;
  digest: string;
  enabled: boolean;
  mode: "shared" | "single" | "layer" | "offload";
  image: string;
  engine: string;
  manifest: string;
  parser: string;
  template: string;
  context: number;
  gpuLayers: number;
  vision: boolean;
  cpuMoe: boolean;
  threads: number;
  ramPeak: number;
  ramReserve: number;
  maxPsi: number;
  maxQAms: number;
  concurrency: number;
  numa: string;
  devices: { uuid: string; peak: number; reserve: number; ratio: number }[];
  proof: {
    sm70: boolean;
    topology: boolean;
    qa: boolean;
    bandwidth: boolean;
    tools: boolean;
    recovery: boolean;
    report: string;
    measuredSlots?: number;
  };
};
export type Telemetry = {
  at: number;
  source: string;
  qa: { at: number; drain: boolean; errors: number; oom: number; p95: number };
  available: number;
  ramOwned?: number;
  psi: number;
  swapBusy: boolean;
  resident: string | null;
  active: number;
  devices: {
    uuid: string;
    owned?: number;
    free: number;
    sm: string;
    total: number;
  }[];
};
export function validate(p: Profile, trial = false, planning = false) {
  if (trial) check(p.enabled === false, "trial requires disabled profile");
  else
    check(
      p.enabled === true &&
        (p.proof?.measuredSlots ?? 1) === p.concurrency &&
        p.proof?.sm70 === true &&
        p.proof.qa === true &&
        p.proof.tools === true &&
        p.proof.recovery === true &&
        hash(p.proof.report),
      "unqualified",
    );
  check(
    /^[\w.-]+$/.test(p.id) &&
      /^[\w.-]+$/.test(p.model) &&
      hash(p.manifest) &&
      (trial || hash(p.template)) &&
      p.engine === ENGINE &&
      ((planning && trial && p.image === null) ||
        /^sha256:[a-f0-9]{64}$/.test(p.image)) &&
      p.parser?.trim(),
    "identity",
  );
  check(
    [
      p.ramPeak,
      p.ramReserve,
      p.maxPsi,
      p.maxQAms,
      p.threads,
      p.context,
      p.gpuLayers,
    ].every(valid) &&
      [p.context, p.gpuLayers, p.threads].every(Number.isInteger) &&
      Number.isSafeInteger(p.concurrency) &&
      p.concurrency > 0 &&
      Number.isSafeInteger(p.context * p.concurrency),
    "limits",
  );
  const n = p.devices.length;
  check(
    ["shared", "single", "layer", "offload"].includes(p.mode) &&
      n >= 1 &&
      n <= 3 &&
      (p.mode === "layer" ? n >= 2 : p.mode === "offload" || n === 1),
    "placement",
  );
  check(n === 1 || p.proof.topology === true, "topology");
  check(
    typeof p.vision === "boolean" &&
      typeof p.cpuMoe === "boolean" &&
      (p.mode === "offload"
        ? p.proof.bandwidth === true && /^\d+(,\d+)*$/.test(p.numa)
        : !p.cpuMoe),
    "offload",
  );
  check(new Set(p.devices.map((d) => d.uuid)).size === n, "duplicate GPU");
  for (const d of p.devices)
    check(
      /^GPU-[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(d.uuid) &&
        [d.peak, d.reserve, d.ratio].every(valid),
      "GPU budget",
    );
}
// Capacity in MiB. Credit only allocations attributed to this runtime PID.
export function admit(
  p: Profile,
  t: Telemetry,
  now = Date.now(),
  phase: "load" | "generate" | "watch" = "generate",
  trial = false,
  planning = false,
) {
  validate(p, trial, planning);
  check(
    t.source === "qml-host" &&
      [t.at, t.qa.at].every(
        (v) => Number.isSafeInteger(v) && v <= now && now - v <= 10000,
      ),
    "telemetry",
  );
  check(
    t.qa.drain === false &&
      t.qa.errors === 0 &&
      t.qa.oom === 0 &&
      valid(t.qa.p95) &&
      t.qa.p95 <= p.maxQAms,
    "QA",
  );
  const load = phase === "load";
  check(load ? t.resident === null : t.resident === p.digest, "residency");
  check(
    Number.isInteger(t.active) &&
      t.active >= 0 &&
      (phase === "watch"
        ? t.active <= p.concurrency
        : t.active < p.concurrency),
    "busy",
  );
  check(
    t.swapBusy === false &&
      Number.isFinite(t.psi) &&
      t.psi >= 0 &&
      t.psi <= p.maxPsi &&
      valid(t.available) &&
      (t.ramOwned ?? 0) >= 0 &&
      (t.ramOwned ?? 0) <= p.ramPeak &&
      Number.isFinite(t.ramOwned ?? 0) &&
      t.available >= p.ramReserve + p.ramPeak - (load ? 0 : (t.ramOwned ?? 0)),
    "RAM or pressure",
  );
  for (const d of p.devices) {
    const matches = t.devices.filter((g) => g.uuid === d.uuid),
      g = matches[0];
    check(
      matches.length === 1 &&
        g &&
        g.sm === "7.0" &&
        valid(g.total) &&
        valid(g.free) &&
        g.free <= g.total &&
        valid((g.owned ?? 0) + 1) &&
        (g.owned ?? 0) >= 0 &&
        (g.owned ?? 0) <= d.peak &&
        g.free >= d.reserve + d.peak - (load ? 0 : (g.owned ?? 0)),
      "capacity " + d.uuid,
    );
  }
}
export function getProfile(id: string, trial = false): Profile {
  const rows: Profile[] = JSON.parse(
    readFileSync(
      process.env.GPU_POLICY_FILE || "/data/agent-team/config/profiles.json",
      "utf8",
    ),
  );
  const selected = rows.filter((x) => x.id === id);
  check(selected.length === 1, "profile missing or ambiguous");
  const p = selected[0]!;
  validate(p, trial);
  return { ...p, digest: hex(JSON.stringify(p)) };
}
export function readLive(id: string, digest?: string): Profile {
  const p = getProfile(id);
  check(digest === undefined || digest === p.digest, "profile changed");
  const t: Telemetry = JSON.parse(
    readFileSync(
      (
        process.env.GPU_TELEMETRY_FILE ||
        "/data/agent-team/state/monitor/live-{id}.json"
      ).replace("{id}", id),
      "utf8",
    ),
  );
  admit(p, t);
  return p;
}
export function serverArgs(
  p: Profile,
  file: string,
  vision?: string,
  trial = false,
) {
  validate(p, trial);
  check(p.vision===!!vision && (!vision || (/^[a-zA-Z0-9._-]+\.gguf$/.test(vision) && file!==vision)), "projector binding");
  return [
    "--host",
    "0.0.0.0",
    "--port",
    "8080",
    "--no-webui",
    "--slots",
    "--alias",
    p.model,
    "--model",
    "/models/" + file,
    "--jinja",
    "--ctx-size",
    String(p.context * p.concurrency),
    "--threads",
    String(p.threads),
    "--parallel",
    String(p.concurrency),
    "--gpu-layers",
    String(p.gpuLayers),
    "--fit",
    "off",
    "--flash-attn",
    "off",
    "--cache-type-k",
    "f16",
    "--cache-type-v",
    "f16",
    "--split-mode",
    p.devices.length > 1 ? "layer" : "none",
    ...(p.devices.length > 1
      ? ["--tensor-split", p.devices.map((d) => d.ratio).join(",")]
      : []),
    ...(p.cpuMoe ? ["--cpu-moe"] : []),
    ...(vision ? ["--mmproj", "/models/" + vision] : []),
  ];
}

export const endpoint = (p: Profile) =>
  "http://inference-" + p.digest.slice(0, 16) + ":8080/v1";
