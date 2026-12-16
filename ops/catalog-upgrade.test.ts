import { execFileSync } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  renameSync,
} from "node:fs";
import { Catalog, brief } from "../catalog/index.ts";
import { binding, sealQualification } from "../catalog/qualification.ts";
import { digest, assetOf, pack, type Package } from "../catalog/schema.ts";
import { Runner } from "../runner/engine.ts";
import { bind, revoke } from "../runner/grant.ts";
import { digest as wire } from "../runner/wire.ts";
import { compare } from "../catalog/compare.ts";

const scope = {
  os: "linux",
  runtime: "node24",
  profile: "trusted-native",
  workflow: "normalize-text",
  tool_version: process.version,
};
function temporary(t: any) {
  const dir = mkdtempSync(join(tmpdir(), "qualification-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = join(dir, "catalog");
  return { dir, store, c: new Catalog(store, scope) };
}
function helper(version: string) {
  return pack({
    id: "normalize-text",
    kind: "script",
    placement: "runner",
    network: "none",
    os: ["linux"],
    roles: ["backend"],
    runtime: "node24",
    tools: ["script.run"],
    keywords: ["normalize"],
    artifacts: ["text/plain"],
    source: "SYNTHETIC_DEMO",
    license: "Private",
    notice: "Qualification fixture only",
    revision: version.repeat(40),
    resources: [],
    scripts: [
      assetOf(
        "normalize.mjs",
        `import fs from 'node:fs';fs.writeFileSync('answer.txt',fs.readFileSync('input.txt','utf8').trim().toLowerCase()); // version ${version}`,
      ),
    ],
  });
}
function proof(p: Package) {
  return sealQualification(
    {
      ...binding(p, brief(p)),
      scope,
      evaluator: "synthetic-contract",
      evaluator_version: "1",
      run_id: p.revision,
      valid_until: new Date(Date.now() + 60000).toISOString(),
      result: "PASS",
      effects: "PASS",
      canary: "PASS",
    },
    {
      behavior: digest(["contract", p.digest]),
      canary: digest(["canary", p.digest]),
      effects: digest(["effects", p.digest]),
    },
  );
}
function install(c: Catalog, p: Package) {
  const imported = c.import(c.stage(p, "Reviewed license, SYNTHETIC_DEMO"));
  assert.equal(c.status(imported.import_id).scope, "INTEGRITY_ONLY");
  const snapshot = c.qualify(imported.digest, p.id, proof(p));
  return c.activate(snapshot, [p.id], c.revision());
}
test("SC08 G03 H08 H11 J12 K05 stale proofs, failed canary, interrupted promotion and restart rollback", (t) => {
  const { c, store } = temporary(t);
  const v1 = helper("a"),
    v2 = helper("b");
  const first = install(c, v1);
  const d = c.import(c.stage(v2, "validated provenance")).digest;
  assert.equal(
    c
      .list()
      .find((x) => x.digest === d)!
      .packages.find((p) => p.id === v2.id).lifecycle,
    "IMPORTED_DISABLED",
  );
  assert.throws(() => c.qualify(d, v2.id, proof(v1)));
  const record = proof(v2);
  for (const override of [
    { effects: "FAIL" },
    { canary: "FAIL" },
    { valid_until: "2001-01-01T00:00:00Z" },
    { runs: { ...record.runs, behavior: digest("tamper") } },
    { receipt_digest: digest("fake") },
  ]) {
    assert.throws(() => c.qualify(d, v2.id, { ...record, ...override }));
  }
  const qualified = c.qualify(d, v2.id, record);
  for (const mismatch of [
    { os: "win32" },
    { runtime: "python" },
    { profile: "sandbox" },
    { tool_version: "other" },
    { workflow: "other" },
  ]) {
    const changed = new Catalog(store, { ...scope, ...mismatch });
    assert.throws(() => changed.activate(qualified, [v2.id], 2), /UNQUALIFIED/);
  }
  const save = (c as any).save.bind(c);
  (c as any).save = (name: string, data: unknown) => {
    if (name === "active") throw Error("INTERRUPTED");
    save(name, data);
  };
  assert.throws(() => c.activate(qualified, [v2.id], 2), /INTERRUPTED/);
  const recovered = new Catalog(store, scope);
  assert.equal(recovered.active(), first);
  const second = recovered.activate(qualified, [v2.id], 2);
  assert.equal(
    recovered.prepare(first, "backend", "script.run", {
      package_id: v1.id,
      path: "normalize.mjs",
    }).manifest.digest,
    v1.digest,
  );
  assert.equal(
    recovered.prepare(second, "backend", "script.run", {
      package_id: v2.id,
      path: "normalize.mjs",
    }).manifest.digest,
    v2.digest,
  );
  recovered.revoke(v2.id, 3);
  const revoked = recovered
    .list()
    .find((x) => x.digest === second)!
    .packages.find((p) => p.id === v2.id);
  assert.equal(revoked.lifecycle, "REVOKED");
  assert.equal(revoked.enabled, false);
  assert.throws(() => recovered.activate(second, [v2.id], 4), /UNQUALIFIED/);
  assert.equal(recovered.activate(first, [v1.id], 4), first);
  assert.equal(new Catalog(store, scope).revision(), 5);
  renameSync(join(store, "active.json"), join(store, "missing.json"));
  assert.throws(() => new Catalog(store, scope), /RECOVERY_REQUIRED/);
});
test(
  "G02 G07 SC08 H11 Linux paired helper execution and grant revocation",
  { skip: process.platform !== "linux" },
  async (t) => {
    const { dir, store, c } = temporary(t);
    const p = helper("a"),
      enabled = install(c, p),
      disabled = c.activate(enabled, [], 2);
    const rows = [];
    for (const [i, pin] of [disabled, enabled].entries()) {
      const root = join(dir, "repo" + i),
        home = join(dir, "home" + i),
        cache = join(home, "cache");
      mkdirSync(root);
      mkdirSync(cache, { recursive: true });
      const input = "  TeaM  ";
      writeFileSync(join(root, "input.txt"), input);
      const b = {
        target_id: "target",
        workspace_id: "workspace",
        root,
        home,
        profile: "trusted-native",
        enrolled: true,
      };
      const runner = new Runner(b);
      try {
        writeFileSync(
          join(home, "identity.json"),
          JSON.stringify({
            target_id: b.target_id,
            workspace_id: b.workspace_id,
          }),
        );
        writeFileSync(join(home, "journal.bound"), runner.journal_id);
        const request = { package_id: p.id, path: "normalize.mjs" };
        let started = performance.now();
        const job_id = "job" + i;
        const call = async (name: string, tool: string, args: any) => {
          const op = {
            operation_id: name,
            job_id,
            task_id: "task",
            target_id: b.target_id,
            workspace_id: b.workspace_id,
            worktree_id: "main",
            grant_id: b.workspace_id,
            policy_revision: 1,
            writer_generation: 1,
            catalog_digest: pin,
            tool,
            tool_version: "1",
            arguments: args,
            timeout_seconds: 10,
            lease_expires_at: new Date(Date.now() + 10000).toISOString(),
            input_digest: "",
          };
          op.input_digest = wire(op);
          await runner.dispatch(op);
          return runner.query(name);
        };
        const receipts = [];
        if (i) {
          writeFileSync(
            join(cache, p.id + "-" + pin.slice(7) + ".grant.json"),
            JSON.stringify({
              enabled: true,
              catalog_digest: pin,
              manifest_digest: digest(brief(p)),
              tools: p.tools,
            }),
          );
          bind(
            b,
            p.id,
            pin,
            JSON.parse(
              readFileSync(
                join(store, "snap-" + pin.slice(7) + ".json"),
                "utf8",
              ),
            ),
          );
          const args = c.prepare(pin, "backend", "script.run", request);
          started = performance.now();
          receipts.push(await call("helper", "script.run", args));
        } else {
          assert.throws(() => c.prepare(pin, "backend", "script.run", request));
          started = performance.now();
          const read = await call("read", "workspace.read", {
            path: "input.txt",
          });
          receipts.push(
            read,
            await call("patch", "workspace.apply_patch", {
              changes: [
                {
                  path: "answer.txt",
                  content: read.result.content.trim().toLowerCase(),
                  expected_digest: null,
                },
              ],
            }),
          );
        }
        assert.ok(receipts.every((r) => r.state === "completed"));
        assert.equal(readFileSync(join(root, "answer.txt"), "utf8"), "team");
        rows.push({
          task: scope.workflow,
          profile: scope.profile,
          baseline: digest(input),
          catalog_digest: pin,
          skills_enabled: !!i,
          job_id,
          result: "PASS",
          elapsed_ms: performance.now() - started,
          retries: 0,
          human_corrections: 0,
          invalid_tools: 0,
          receipt: digest(receipts),
        });
        if (i) {
          revoke(b, p.id, pin);
          assert.notEqual(
            (
              await call(
                "revoked",
                "script.run",
                c.prepare(pin, "backend", "script.run", request),
              )
            ).state,
            "completed",
          );
        }
      } finally {
        runner.close();
      }
    }
    const pair = compare(rows)[0];
    assert.equal(pair.delta_enabled_minus_disabled!.success, 0);
    t.diagnostic(
      JSON.stringify({
        scope: "SYNTHETIC_DEMO local helper contract only",
        pair,
      }),
    );
  },
);

test("SC08 seal validates independent reports and rejects failed canary before promotion", (t) => {
  const { dir, c } = temporary(t);
  const p = helper("c");
  const imported = c.import(c.stage(p, "SYNTHETIC_DEMO license checked"));
  const { runs, receipt_digest, ...fields } = proof(p);
  const files = ["fields", "behavior", "canary", "effects"].map((name) =>
    join(dir, name + ".json"),
  );
  const reports = ["behavior", "canary", "effects"].map((kind) => ({
    kind,
    run_id: fields.run_id,
    evaluator: fields.evaluator,
    evaluator_version: fields.evaluator_version,
    scope,
    package_digest: p.digest,
    result: "PASS",
    observations: ["SYNTHETIC_DEMO " + kind],
  }));
  [fields, ...reports].forEach((report, i) =>
    writeFileSync(files[i], JSON.stringify(report)),
  );
  const seal = () =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [join(import.meta.dirname, "../catalog/manage.ts"), "seal", ...files],
        { encoding: "utf8", stdio: "pipe" },
      ),
    );
  const valid = seal();
  assert.equal(valid.runs.canary, digest(reports[1]));
  const qualified = c.qualify(imported.digest, p.id, valid);
  assert.notEqual(qualified, c.active());
  writeFileSync(files[2], JSON.stringify({ ...reports[1], result: "FAIL" }));
  assert.throws(seal, /INVALID_RUN_canary/);
  assert.equal(c.revision(), 1);
});
