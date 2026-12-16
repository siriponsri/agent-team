import { architecture } from "./gguf.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  admit,
  ENGINE,
  hex,
  serverArgs,
  getProfile,
  readLive,
  type Profile,
  type Telemetry,
} from "./schedule.ts";
import { registry, select, verify } from "./artifacts.ts";
import { evaluate, fingerprint, taskIds } from "./qualification.ts";

const h = hex("synthetic");
function fixture(n = 1) {
  const devices = Array.from({ length: n }, (_, i) => ({
    uuid: "GPU-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa" + i,
    ratio: i + 1,
    reserve: 30,
    peak: 100,
  }));
  const p: Profile = {
    id: "test",
    model: "synthetic",
    digest: h,
    enabled: true,
    mode: n === 1 ? "shared" : "layer",
    image: "sha256:" + h,
    engine: ENGINE,
    manifest: h,
    parser: "synthetic",
    template: h,
    context: 500,
    gpuLayers: 30,
    cpuMoe: false,
    vision: false,
    threads: 4,
    ramPeak: 20,
    ramReserve: 10,
    maxPsi: 1,
    maxQAms: 200,
    concurrency: 1,
    numa: "0",
    devices,
    proof: {
      sm70: true,
      topology: true,
      bandwidth: true,
      qa: true,
      tools: true,
      recovery: true,
      report: h,
    },
  };
  const at = Date.now();
  const t: Telemetry = {
    at,
    source: "qml-host",
    qa: { at, drain: false, p95: 30, errors: 0, oom: 0 },
    available: 30,
    psi: 0,
    swapBusy: false,
    resident: h,
    active: 0,
    devices: devices.map((d) => ({
      uuid: d.uuid,
      free: 130,
      total: 300,
      sm: "7.0",
    })),
  };
  return { p, t };
}
test("synthetic single GPU denies pressure, stale data, QA drain and unqualified grants", () => {
  const { p, t } = fixture();
  admit(p, t);
  for (const patch of [
    { available: 29 },
    { psi: 1.1 },
    { at: t.at + 20000 },
    { at: 0 },
    { active: 1 },
    { swapBusy: true },
    { resident: "other" },
    { source: "snapshot" },
  ]) {
    assert.throws(() => admit(p, { ...t, ...patch }));
  }
  for (const qa of [
    { drain: true },
    { errors: 1 },
    { oom: 1 },
    { p95: 201 },
    { at: 0 },
  ])
    assert.throws(() => admit(p, { ...t, qa: { ...t.qa, ...qa } }));
  assert.throws(() => admit({ ...p, enabled: false }, t));
  assert.throws(() => admit({ ...p, concurrency: 2 }, t));
  assert.throws(() =>
    admit(
      p,
      { ...t, resident: null, available: 29, ramOwned: 1 },
      t.at,
      "load",
    ),
  );
  admit(p, { ...t, resident: null }, t.at, "load");
  p.devices[0]!.reserve = NaN;
  assert.throws(() => admit(p, t));
});
test("two and three GPUs use explicit layers and per-device peak accounting", () => {
  for (const n of [2, 3]) {
    const { p, t } = fixture(n);
    const args = serverArgs(p, "main.gguf");
    assert(args.includes("layer") && args.includes(n === 2 ? "1,2" : "1,2,3"));
    admit(p, t);
    t.devices[0]!.free = 300;
    const g = t.devices[1]!;
    g.free = 45;
    assert.throws(() => admit(p, t));
    g.owned = 85;
    admit(p, t);
    g.free--;
    assert.throws(() => admit(p, t, t.at, "watch"));
    g.free++;
    p.proof.topology = false;
    assert.throws(() => admit(p, t));
  }
});
test("CPU offloading requires measured bandwidth, NUMA and available RAM", () => {
  const { p, t } = fixture();
  p.mode = "offload";
  p.cpuMoe = true;
  assert(serverArgs(p, "main.gguf").includes("--cpu-moe"));
  p.proof.bandwidth = false;
  assert.throws(() => admit(p, t));
  p.proof.bandwidth = true;
  p.numa = "unknown";
  assert.throws(() => admit(p, t));
});
test("registry pins full GGUF and optional F16 projector separately and rejects tampering", async () => {
  assert.equal(registry.length, 7);
  for (const row of registry) {
    const m = select(row.id, false);
    assert.match(row.revision, /^[0-9a-f]{40}$/);
    assert(
      m.files.length >= 1 &&
        m.files.every(
          (f) => /^[0-9a-f]{64}$/.test(f.sha256) && f.bytes > 0 && !f.vision,
        ),
    );
    if (row.files.some((f) => f.vision))
      assert.notEqual(m.manifest, select(row.id, true).manifest);
  }
  const dir = mkdtempSync(join(tmpdir(), "pins-"));
  try {
    const f = { bytes: 9, path: join(dir, "tmp"), vision: false, sha256: h };
    writeFileSync(f.path, "synthetic");
    await verify(f.path, f);
    writeFileSync(f.path, "corrupted");
    await assert.rejects(verify(f.path, f));
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
test("live admission pins profile and detects policy rotation", () => {
  const { p, t } = fixture();
  const dir = mkdtempSync(join(tmpdir(), "policy-"));
  const old = process.env;
  try {
    process.env = {
      ...old,
      GPU_POLICY_FILE: join(dir, "p"),
      GPU_TELEMETRY_FILE: join(dir, "t"),
    };
    writeFileSync(join(dir, "p"), JSON.stringify([p]));
    const { digest } = getProfile("test");
    writeFileSync(join(dir, "t"), JSON.stringify({ ...t, resident: digest }));
    assert.equal(readLive("test", digest).digest, digest);
    writeFileSync(join(dir, "p"), JSON.stringify([{ ...p, threads: 5 }]));
    assert.throws(() => readLive("test", digest), /changed/);
  } finally {
    process.env = old;
    rmSync(dir, { force: true, recursive: true });
  }
});
test("synthetic report validates full task set and profile binding", () => {
  const { p } = fixture();
  const report = {
    profileHash: fingerprint(p),
    approved: true,
    errors: 0,
    oom: 0,
    baselineMs: 20,
    coexistenceMs: 25,
    ramMiB: 20,
    prefillTps: 1,
    decodeTps: 1,
    ttftMs: 1,
    toolMs: 1,
    context: p.context,
    concurrency: 1,
    peakMiB: { [p.devices[0]!.uuid]: 90 },
    operatorLog: h,
    placement: true,
    cancel: true,
    toolRoundTrip: true,
    qaRelease: true,
    vision: false,
    tasks: taskIds.map((id) => ({
      id,
      accepted: true,
      retries: 0,
      elapsedMs: 1,
      corrections: 0,
      receipt: h,
    })),
  };
  evaluate(p, report);
  assert.throws(() => evaluate({ ...p, context: 600 }, report));
  assert.throws(() => evaluate(p, { ...report, tasks: [] }));
  assert.throws(() => evaluate(p, { ...report, oom: 1 }));
});

test("GGUF preflight checks the declared architecture instead of inferring support from file names", () => {
  const n = (x: number) => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(BigInt(x));
    return b;
  };
  const str = (s: string) => Buffer.concat([n(s.length), Buffer.from(s)]);
  const header = (name: string) =>
    Buffer.concat([
      Buffer.from("GGUF"),
      n(3).subarray(0, 4),
      n(1),
      n(1),
      str("general.architecture"),
      n(8).subarray(0, 4),
      str(name),
    ]);
  assert.equal(architecture(header("qwen35")), "qwen35");
  assert.throws(() => architecture(header("unreviewed")));
  assert.throws(() => architecture(header("qwen35").subarray(0, 32)));
});
test('E03 pinned projector path is mandatory only for vision profile',()=>{
 const {p}=fixture()
 const files=select('qwen3.5-9b',true).files
 const main=files.find(f=>!f.vision)!.path
 const projector=files.find(f=>f.vision)!.path
 assert.throws(()=>serverArgs(p,main,projector))
 p.vision=true
 assert.throws(()=>serverArgs(p,main))
 assert.throws(()=>serverArgs(p,main,'../untrusted.gguf'))
 assert.deepEqual(serverArgs(p,main,projector).slice(-2),['--mmproj','/models/'+projector])
})
