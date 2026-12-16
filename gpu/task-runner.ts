import {randomUUID} from "node:crypto"
import { isDeepStrictEqual } from "node:util";
// Disposable qualification target. Only inert data can be written. The
// independent test and Git argv never come from model output.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { taskIds } from "./qualification.ts";
import { check } from "./schedule.ts";
export const cases = [
  [
    "Fix api.mjs exporting value 41 when an incremented result is required. Return the corrected integer",
    "value.json",
    "42",
  ],
  [
    "Supply api export as six times seven and ui re-export source relative path ./api.mjs",
    "feature.json",
    '{"api":42,"ui":"./api.mjs"}',
  ],
  [
    "Thai accessible label for save button",
    "button.json",
    '{"aria-label":"บันทึก"}',
  ],
  ["Status for malformed JSON", "response.json", '{"status":400}'],
  [
    "Which line violates stale edit protection? 1 read version, 2 unconditional overwrite",
    "finding.json",
    '{"line":2}',
  ],
  [
    "Extract shared value equal to 6 times 7 and specify ./shared.mjs as the module imported by both api and ui",
    "aggregate.json",
    '{"shared":42,"source":"./shared.mjs"}',
  ],
];
export function run(index: number, answer: string) {
  const dir = mkdtempSync(join(tmpdir(), "team-trial-"));
  const [, file, expected] = cases[index];
  const exec = (bin: string, ...args: string[]) =>
    spawnSync(bin, args, {
      cwd: dir,
      timeout: 8000,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
    });
  try {
    check(
      answer.length < 4096 && exec("git", "init", "-q").status === 0,
      "runner input",
    );
    const write = (name: string, value: string) =>
      writeFileSync(join(dir, name), value + "\n");
    const git = (...args: string[]) => {
      const r = exec(
        "git",
        "-c",
        "user.name=fixture",
        "-c",
        "user.email=test@example.invalid",
        ...args,
      );
      check(r.status === 0, "trial git " + args[0]);
      return r.stdout;
    };
    const seeds = [
      "export const value=41;",
      "export const value=null;",
      "export const value=null;",
      "export const value=null;",
      "export const update=(version,input)=>input;",
      "export const value=0;",
    ];
    write("api.mjs", seeds[index]);
    if (index === 5) write("ui.mjs", seeds[index]);
    const tests = [
      'assert.equal((await import("./api.mjs")).value,42)',
      'assert.equal((await import("./ui.mjs")).value,42)',
      'assert.equal(JSON.parse(read("button.json"))["aria-label"],"บันทึก")',
      'assert.equal(JSON.parse(read("response.json")).status,400)',
      'assert.notEqual((await import("./api.mjs")).update(2,1),1)',
      'for(const f of ["api","ui","shared"])assert.equal((await import("./"+f+".mjs")).value,42)',
    ];
    write(
      "feature.test.mjs",
      'import assert from "node:assert/strict";import {readFileSync} from "node:fs";const read=(f)=>readFileSync(f,"utf8");' +
        tests[index],
    );
    git("add", ".");
    git("commit", "-qm", "baseline");
    const baseline = git("rev-parse", "HEAD").trim();
    const before = exec(process.execPath, "--test", "feature.test.mjs");
    let correct = false;
    try {
      correct = isDeepStrictEqual(JSON.parse(answer), JSON.parse(expected));
    } catch {}
    if (correct) {
      // Construct constrained edits only after validation. Never evaluate model output.
      if (index === 0) write("api.mjs", "export const value=42;");
      if (index === 1) {
        for (const role of ["api", "ui"]) {
          const tree = join(dir, "tree-" + role);
          git("worktree", "add", "--detach", "-q", tree, baseline);
          write(
            "tree-" + role + "/" + role + ".mjs",
            role === "api"
              ? "export const value=42;"
              : 'export {value} from "./api.mjs";',
          );
          git("-C", tree, "add", role + ".mjs");
          git("-C", tree, "commit", "-qm", role);
          const sha = git("-C", tree, "rev-parse", "HEAD").trim();
          git("worktree", "remove", tree);
          git("cherry-pick", sha);
        }
      }
      if (index === 5) {
        write("shared.mjs", "export const value=42;");
        for (const f of ["api", "ui"])
          write(f + ".mjs", 'export {value} from "./shared.mjs";');
      }
      if (index === 2 || index === 3) write(file, answer);
    }
    git("add", ".");
    const test = exec(process.execPath, "--test", "feature.test.mjs");
    const diff = git("diff", baseline, "--");
    const cleanOracle = git("diff", baseline, "--", "feature.test.mjs") === "";
    const accepted =
      correct &&
      cleanOracle &&
      before.status === 1 &&
      (index === 4 ? test.status === 1 && !diff : test.status === 0 && !!diff);
    return {
      id: taskIds[index],
      answer,
      baseline,
      diff,
      tool_receipts:[before,test].map(c=>({id:randomUUID(),argv:['node','--test','feature.test.mjs'],status:c.status,stdout:c.stdout,stderr:c.stderr})),
      graph:git("ls-files"),
      before: before.stdout,
      output: test.stdout,
      exit: test.status,
      accepted,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
if (import.meta.main)
  console.log(JSON.stringify(run(Number(process.argv[2]), process.argv[3])));
