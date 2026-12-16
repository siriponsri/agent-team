import test from "node:test";
import assert from "node:assert/strict";
import { required, selectedReports } from "./selected-reports.ts";
import { ENGINE, hex } from "./schedule.ts";
import { select } from "./artifacts.ts";
const h = hex("fixture");
const profiles = required.map((model) => ({
  id: model,
  model,
  binding: "fixture",
  enabled: true,
  mode: "single" as const,
  image: "sha256:" + h,
  engine: ENGINE,
  manifest: select(model, false).manifest,
  template: h,
  parser: "fixture",
  context: 512,
  gpuLayers: 1,
  threads: 1,
  vision: false,
  cpuMoe: false,
  ramPeak: 100,
  ramReserve: 100,
  maxPsi: 1,
  maxQAms: 100,
  concurrency: 1,
  numa: "0",
  devices: [
    {
      uuid: "GPU-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      peak: 100,
      reserve: 100,
      ratio: 1,
    },
  ],
  proof: {
    report: hex(model),
    sm70: true,
    qa: true,
    recovery: true,
    tools: true,
    topology: true,
    bandwidth: false,
  },
}));
test("one model, disabled fallback, extra candidate or duplicate cannot satisfy the pair", () => {
  assert.deepEqual(required, ["qwen3-coder-30b", "qwen3.5-9b"]);
  const [a, b] = profiles;
  for (const rows of [
    [a],
    [b],
    [a, { ...b, enabled: false }],
    [a, { ...b, model: "qwen4-35b-a3b" }],
    [a, b, a],
    [a, { ...b, vision: true }],
  ])
    assert.throws(() => selectedReports(rows, "missing"), /exactly one/);
});
test("reject swapped artifacts and reused report IDs before reading evidence", () => {
  const [a, b] = profiles;
  assert.throws(
    () => selectedReports([a, { ...b, manifest: a.manifest }], "missing"),
    /manifest mismatch/,
  );
  assert.throws(
    () => selectedReports([a, { ...b, proof: a.proof }], "missing"),
    /duplicate/,
  );
  assert.throws(() => selectedReports(profiles, "missing"));
});
