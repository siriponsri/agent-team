import { readFileSync } from "node:fs";
import { z } from "zod";
import { checksum } from "./schema.ts";
const row = z.strictObject({
  task: z.string().min(1),
  baseline: z.string().min(1),
  profile: z.string().min(1),
  catalog_digest: checksum,
  skills_enabled: z.boolean(),
  job_id: z.string().min(1),
  result: z.enum(["PASS", "FAIL", "BLOCKED", "NOT_RUN"]),
  elapsed_ms: z.number().nonnegative(),
  retries: z.int().nonnegative(),
  human_corrections: z.int().nonnegative(),
  invalid_tools: z.int().nonnegative(),
  receipt: z.string().min(1),
});
export function compare(data: unknown) {
  const rows = z.array(row).min(2).parse(data);
  const keys = [...new Set(rows.map((r) => r.task))];
  if (new Set(rows.map((r) => r.job_id)).size !== rows.length)
    throw Error("DUPLICATE_JOB");
  return keys.map((task) => {
    const pair = rows.filter((r) => r.task === task);
    const on = pair.find((r) => r.skills_enabled),
      off = pair.find((r) => !r.skills_enabled);
    if (
      pair.length !== 2 ||
      !on ||
      !off ||
      on.profile !== off.profile ||
      on.baseline !== off.baseline ||
      on.catalog_digest === off.catalog_digest
    )
      throw Error("UNMATCHED_TRIAL");
    const measured = [on, off].every((r) =>
      ["PASS", "FAIL"].includes(r.result),
    );
    return {
      task,
      on,
      off,
      delta_enabled_minus_disabled: measured
        ? {
            success:
              Number(on.result === "PASS") - Number(off.result === "PASS"),
            elapsed_ms: on.elapsed_ms - off.elapsed_ms,
            retries: on.retries - off.retries,
            human_corrections: on.human_corrections - off.human_corrections,
            invalid_tools: on.invalid_tools - off.invalid_tools,
          }
        : null,
    };
  });
}
if (import.meta.main)
  console.log(
    JSON.stringify(
      compare(JSON.parse(readFileSync(process.argv[2], "utf8"))),
      null,
      2,
    ),
  );
