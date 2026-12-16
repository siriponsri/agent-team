// Subprocess fixture. Only a loopback test peer may supply synthetic data.
import { runPi } from "./index.ts";
import assert from "node:assert/strict";
const [dir, base, stage] = process.argv.slice(2);
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
async function post(path: string, value: unknown) {
  const r = await fetch(base + path, {
    method: "POST",
    body: JSON.stringify(value),
  });
  assert.equal(r.status, 200);
  return await r.json();
}
const output = await runPi({
  dir,
  scope: "task/0/0/",
  role: "backend",
  session_id: "shared",
  model: "synthetic",
  signal: AbortSignal.timeout(30000),
  baseURL: base + "/v1",
  budget: { segmentTools: 7, segmentTurns: 9, totalTurns: 64 },
  goal: "GOAL_PIN ACCEPTANCE_PIN",
  instructions: "Only use the disposable test files.",
  invariant: {
    head: "SOURCE_PIN",
    decision: "DECISION_PIN",
    risk: "RISK_PIN",
    artifact: "ARTIFACT_PIN",
  },
  async emit(type, payload) {
    if (type === "pi.checkpoint" && stage === "checkpoint")
      process.kill(process.pid, "SIGKILL");
    if (
      ["pi.message_end", "pi.receipt.recovered", "pi.checkpoint"].includes(type)
    )
      await post("/event", { type, payload });
  },
  dispatch: (name, args, ordinal) => post("/dispatch", { name, args, ordinal }),
});
assert.equal(output, "verified");
