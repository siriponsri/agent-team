import { test } from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const core = await import(
  pathToFileURL(resolve("web/public/compare/core.mjs")).href
);
test("ModelVoyage single checkout, 20 simulated pairs, barrier and frozen report", async () => {
  const cases = Array.from({ length: 20 }, (_, i) => ({
    case_id: "demo-case-" + i,
    input_origin: "NONCLINICAL_SYNTHETIC",
    width: 128,
    height: 128,
    mime: "image/png",
    bytes: 512,
  }));
  const spec = { profile_id: "retfound-cfp", cases, scenario: "clean" };
  const manifest = core.createManifest(spec);
  assert.throws(
    () => core.createManifest({ ...spec, cases: [...cases, cases[0]] }),
    /FILE_COUNT_LIMIT/,
  );
  const mock = core.createMockAdapter({ playback_scale: 0 });
  const busy = new Set<string>();
  let previous = 0,
    peak = 0;
  const engine = new core.PairEngine(manifest, {
    adapter: async (ctx: any) => {
      if (busy.size && previous !== ctx.case.case_index)
        throw Error("pair overlap");
      previous = ctx.case.case_index;
      assert(!busy.has(ctx.target_id));
      busy.add(ctx.target_id);
      peak = Math.max(peak, busy.size);
      try {
        return await mock(ctx);
      } finally {
        busy.delete(ctx.target_id);
      }
    },
  });
  await engine.start();
  const snapshot = engine.snapshot();
  assert.equal(peak, 2);
  assert.equal(
    snapshot.trace.filter(
      (x: any) => x.kind === "PAIR_BARRIER" && x.reliable_terminal,
    ).length,
    20,
  );
  for (const row of snapshot.rows)
    for (const target of core.TARGETS)
      assert.equal(row.results[target].status, "SUCCEEDED");
  const report = core.freezeReport(snapshot);
  assert(Object.isFrozen(report));
  assert.equal(report.execution_mode, "MOCK_SIMULATION");
  assert(!JSON.stringify(report).includes("demo-case-"));
});
