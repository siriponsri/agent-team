import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const required = [
  "control/server.ts",
  "control/realign.ts","control/lineage.ts","control/proof.ts","control/scope.ts","control/bridge.ts","gpu/visual.ts",
  "control/team.ts",
  "control/interpreter.ts", "control/acceptance.ts", "control/trace.ts",
  "control/campaign.ts", "control/samples.ts",
  "control/config.ts",
  "control/routes.ts",
  "control/store.ts",
  "control/lab.ts",
  "control/workflow.ts",
  "control/evaluation.ts",
  "control/oracle.ts",
  "control/escalation.ts",
  "pi/continuation.ts",
  "migrations/002_lab.sql",
  "runner/wire.ts",
  "pi/index.ts",
  "ops/migrate.ts",
  "gpu/schedule.ts",
  "catalog/index.ts",
  "migrations/001.sql",
  "web/dist/index.html",
  "web/dist/modelvoyage.svg",
  "web/dist/compare/core.mjs",
  "web/dist/compare/ui.mjs",
  "ops/voyage.py",
  "control/voyage.ts",
  "control/topology.ts",
  "config/examples/team-presets.example.json",
  "pnpm-lock.yaml",
];
for (const f of required) if (!existsSync(f)) throw Error("Missing " + f);
if (process.arch !== "x64" || process.platform !== "linux")
  throw Error("QML image requires amd64 Linux");
const files = readdirSync(".", { recursive: true, encoding: "utf8" }).filter(
  (f) => !f.includes("node_modules"),
);
for (const f of files) {
  if (
    /(^|\/)(?:\.env|\.git|evidence(?:\/|$)|secrets|\.team)|\.(?:gguf|pt|ckpt|safetensors|onnx|part|pem|bin)$/.test(
      f,
    )
  )
    throw Error("Prohibited image payload " + f);
}
console.log(
  JSON.stringify({
    arch: process.arch,
    runtime: process.version,
    files: required.map((f) => [
      f,
      createHash("sha256").update(readFileSync(f)).digest("hex"),
    ]),
  }),
);
