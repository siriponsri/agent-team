import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { api } from "../clients/api.ts";
if (!process.env.TEAM_URL || !process.env.OWNER_TOKEN) {
  execFileSync(process.execPath, ["ops/doctor.ts"], { stdio: "inherit" });
  console.log("Set TEAM_URL and OWNER_TOKEN to collect service metrics");
} else {
  const info = {
    at: new Date().toISOString(),
    health: await api("health/ready"),
    metrics: await api("metrics"),
    capabilities: await api("capabilities"),
    resources: await api("resources/status"),
  };
  writeFileSync(
    "evidence/local-diagnostics.json",
    JSON.stringify(info, null, 2),
    { mode: 0o600 },
  );
}
