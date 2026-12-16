import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { observe, plan, cpus } from "./resource.ts";
import { identify, releaseSafe } from "./host.ts";
import { ENGINE, hex, serverArgs } from "./schedule.ts";
import { run, cases } from "./task-runner.ts";
import { put, resolveEvidence } from "./trials.ts";
test("QA JSON observer separates blocked, idle, absent and stale states", async () => {
  const at = Date.now();
  let m: any = {
    at,
    samples: 20,
    windowMs: 30000,
    p95: 23,
    errors: 0,
    oom: 0,
    healthy: true,
    drain: false,
  };
  const server = createServer((req, res) =>
    res.end(JSON.stringify({ qa: m })),
  ).listen(0, "127.0.0.1");
  await once(server, "listening");
  const probe = {
    url: "http://127.0.0.1:" + (server.address() as any).port,
    fields: Object.fromEntries(Object.keys(m).map((k) => [k, "qa." + k])),
    minSamples: 10,
    maxQAms: 50,
    windowMs: 30000,
    maxAgeMs: 5000,
  };
  try {
    assert.equal((await observe(probe, at)).status, "healthy");
    await assert.rejects(observe(probe, at + 5001));
    await assert.rejects(observe(probe, at - 1));
    m.healthy = false;
    assert((await observe(probe, at)).drain);
    m = { ...m, healthy: true, samples: 0, p95: null };
    assert.equal((await observe(probe, at)).status, "idle");
    delete m.oom;
    await assert.rejects(observe(probe, at));
  } finally {
    server.close();
    server.closeAllConnections();
  }
  await assert.rejects(observe(probe, at), /observer unavailable/);
});
test("capacity charges simultaneous residents, transition peaks, grant, CPU package and unknown ownership", () => {
  const uuid = "GPU-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const cpu = Array.from({ length: 32 }, (_, i) => [i, i % 16, 0, 0]);
  const policy = {
    diskBytes: 1,
    inodes: 1,
    cpu_affinity: ["0-31"],
    gpu_uuids: [uuid],
    memory_budget_bytes: 1024 ** 3,
    numa_nodes: [0],
    knownPids: [],
  };
  const p: any = {
    binding: "demo",
    engine: ENGINE,
    id: "a",
    model: "demo",
    manifest: hex("m"),
    image: "sha256:" + hex("i"),
    mode: "shared",
    devices: [{ uuid, peak: 100, reserve: 20, ratio: 1 }],
    parser: "x",
    maxQAms: 30,
    maxPsi: 1,
    cpuSet: "0-15",
    numa: "0",
    threads: 16,
    ramPeak: 100,
    ramReserve: 20,
    transitionMiB: 10,
    enabled: false,
    context: 1024,
    concurrency: 4,
    gpuLayers: 8,
    cpuMoe: false,
    vision: false,
  };
  const at = Date.now();
  const live: any = {
    source: "qml-host",
    active: 0,
    at,
    qa: { at, p95: 20, drain: false, oom: 0, errors: 0 },
    topology: cpu,
    disk: 100,
    inodes: 100,
    available: 240,
    psi: 0,
    swapBusy: false,
    devices: [{ uuid, free: 220, total: 400, sm: "7.0" }],
    processes: [],
  };
  const next = { ...p, id: "b", cpuSet: "16-31" };
  assert.deepEqual(cpus("2,4-5"), [2, 4, 5]);
  assert.equal(plan([p, next], live, policy).physicalCores, 16);
  assert(serverArgs(p, "model", undefined, true).includes("4096"));
  assert.throws(() => plan([p, p], live, policy));
  assert.throws(() => plan([p, next], { ...live, available: 239 }, policy));
  assert.throws(() =>
    plan([p], { ...live, processes: [{ uuid, pid: 42, used: 1 }] }, policy),
  );
  live.devices[0].free--;
  assert.throws(() => plan([p, next], live, policy));
});
test("crash recovery refuses name collisions, ambiguous start, surviving allocations", () => {
  const r: any = {
    name: "team",
    nonce: "A",
    p: { image: "image", digest: "profile" },
    state: "starting",
    pids: [7],
  };
  const info = {
    Id: hex("A"),
    Name: "/team",
    State: { Status: "exited" },
    Image: "image",
    Config: {
      Labels: { "agent-team.instance": "A", "agent-team.residency": "profile" },
    },
  };
  assert.equal(identify(r, info).Id, info.Id);
  assert.throws(() => identify({ ...r, nonce: "B" }, info));
  assert(!releaseSafe(r, null, []));
  r.state = "stopping";
  r.cid = info.Id;
  assert(!releaseSafe(r, info, [{ pid: 7 }]));
  assert(releaseSafe(r, info, []));
});
test("six synthetic qualification runners compare actual git and node:test results; evidence is content-bound", () => {
  const root = mkdtempSync(join(tmpdir(), "gpu-test-"));
  try {
    for (const [index, c] of cases.entries()) {
      const result = run(index, c[2]);
      assert(result.accepted);
      const h = put(root, result);
      assert.deepEqual(resolveEvidence(root, h), result);
      writeFileSync(join(root, h + ".json"), "{}");
      assert.throws(() => resolveEvidence(root, h));
    }
    assert(!run(0, "All tests passed!").accepted);
    assert.throws(() => resolveEvidence(root, hex("missing")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

import { runTrial, verifyReport } from "./trials.ts";
test("synthetic HTTP trial exercises streaming, tool return, cancellation, concurrent context, Git tasks and evidence replay", async () => {
  const root = mkdtempSync(join(tmpdir(), "trial-"));
  const server = createServer(async (req, res) => {
    if (req.url === "/slots") {
      res.end(
        JSON.stringify([{ is_processing: false }, { is_processing: false }]),
      );
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const { stream, messages, tools } = JSON.parse(body);
    if (stream) {
      res.write('data: {"choices":[{"delta":{"content":"a"}}]}\n\n');
      return;
    }
    const question = messages[0].content;
    const m = tools
      ? messages.length === 1
        ? {
            tool_calls: [
              {
                id: "a",
                function: { name: "lookup", arguments: '{"key":"alpha"}' },
              },
            ],
          }
        : { content: "7138" }
      : { content: cases.find((c) => question.startsWith(c[0]))?.[2] ?? "17" };
    res.end(
      JSON.stringify({
        choices: [{ message: m }],
        usage: { prompt_tokens: 800 },
        timings: { prompt_per_second: 20, predicted_per_second: 5 },
      }),
    );
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const profile: any = {
      model: "SYNTHETIC",
      context: 1024,
      concurrency: 2,
      maxQAms: 50,
      devices: [{ uuid: "x", peak: 100 }],
      ramPeak: 300,
      proof: {},
    };
    const item = {
      devices: [{ uuid: "x", owned: 20 }],
      peak: 80,
      qa: { p95: 10, errors: 0, oom: 0 },
    };
    const result = await runTrial(
      profile,
      "http://127.0.0.1:" + (server.address() as any).port,
      root,
      () => [item, item],
      15,
      new AbortController().signal,
    );
    assert(result.tasks.every((x) => x.accepted));
    profile.proof.report = put(root, {
      ...result,
      approved: true,
      qaRelease: true,
    });
    verifyReport(root, profile);
    assert.throws(() => verifyReport(root, { ...profile, model: "OTHER" }));
    writeFileSync(join(root, result.operatorLog + ".json"), "{}");
    assert.throws(() => verifyReport(root, profile));
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(root, { recursive: true, force: true });
  }
});
import {diagnose} from './diagnostics.ts'
test('Volta diagnostics reject mismatched devices, missing kernel and CUDA failures',()=>{
 const p:any={gpuLayers:10,devices:[{uuid:'GPU-a'},{uuid:'GPU-b'}]}
 const inventory='GPU-b, 7.0\nGPU-a,7.0'
 const log='offloaded 10/20 layers to GPU\nCUDA0 model buffer size\nCUDA1 model buffer size'
 assert.equal(diagnose(p,inventory,'sm_70',log).layers[0],10)
 for(const arg of [[inventory,'sm_80',log],['GPU-b,7.0','sm_70',log],[inventory,'sm_70',log+' CUDA error'],[inventory,'sm_70',log.replace('CUDA1','CPU')]])assert.throws(()=>diagnose(p,arg[0],arg[1],arg[2]))
})
