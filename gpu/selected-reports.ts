import { readFileSync } from "node:fs";
import { select } from "./artifacts.ts";
import { check, hex, validate, type Profile } from "./schedule.ts";
import { verifyReport } from "./trials.ts";

const plan = JSON.parse(
  readFileSync(new URL("./selection.json", import.meta.url), "utf8"),
);
export const required: string[] = [...plan.default, ...plan.fallback];
check(
  plan.default.length &&
    plan.fallback.length &&
    new Set(required).size === required.length,
  "selection incomplete",
);

// Check immutable, stored reports only. This cannot issue a lease or authorize activation.
export function selectedReports(rows: Omit<Profile, "digest">[], root: string) {
  const seen = new Set<string>();
  const ids = new Set<string>();
  const profiles = required.map((model) => {
    const options = rows.filter(
      (p) => p.model === model && p.enabled === true && p.vision === false,
    );
    check(
      options.length === 1,
      "exactly one selected text profile required for " + model,
    );
    const row = options[0];
    const p = { ...row, digest: hex(JSON.stringify(row)) };
    validate(p);
    check("binding" in p && !!p.binding, "missing deployment binding");
    check(
      p.manifest === select(model, false).manifest,
      "selected manifest mismatch",
    );
    check(
      !ids.has(p.id) && !seen.has(p.proof.report),
      "duplicate profile or report",
    );
    ids.add(p.id);
    seen.add(p.proof.report);
    return p;
  });
  for (const p of profiles) verifyReport(root, p);
  return {
    scope: "stored-qualification-only",
    authority: false,
    profiles: profiles.map((p) => ({
      model: p.model,
      profile: p.id,
      report: p.proof.report,
    })),
  };
}
if (import.meta.main) {
  const [profiles, evidence] = process.argv.slice(2);
  check(
    !!profiles && !!evidence,
    "expected selected profile file and evidence directory",
  );
  console.log(
    JSON.stringify(
      selectedReports(JSON.parse(readFileSync(profiles, "utf8")), evidence),
    ),
  );
}
