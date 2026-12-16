import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import assert from "node:assert/strict";
import { binding, sealQualification } from "./qualification.ts";
import { Catalog, brief } from "./index.ts";
import { pack, hash, digest, assetOf } from "./schema.ts";
import { runnerCall } from "./runner.ts";
import { skills } from "./skills.ts";
function setup(t: any) {
  const dir = mkdtempSync(join(tmpdir(), "at-catalog-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cat = new Catalog(dir, {
    os: process.platform,
    runtime: "node24",
    tool_version: "test-1",
    profile: "fixture",
    workflow: "synthetic",
  });
  return { cat, dir };
}
function proof(cat: Catalog, p: any) {
  return sealQualification(
    {
      ...binding(p, brief(p)),
      scope: cat.target,
      evaluator: "synthetic",
      evaluator_version: "1",
      run_id: "fixture",
      receipt_digest: digest("fixture"),
      result: "PASS",
      canary: "PASS",
      effects: "PASS",
      valid_until: new Date(Date.now() + 600000).toISOString(),
    },
    {
      behavior: digest("test-behavior"),
      canary: digest("test-canary"),
      effects: digest("test-effects"),
    },
  );
}
function qualify(cat: Catalog, p: any, d: string) {
  cat.target!.runtime = p.runtime;
  return cat.qualify(d, p.id, proof(cat, p));
}
const common = {
  source: "synthetic",
  revision: "a".repeat(40),
  license: "Private",
  notice: "test only",
  os: ["linux", "win32", "darwin"] as ["linux", "win32", "darwin"],
  artifacts: ["text/plain"],
  roles: ["backend"] as ["backend"],
  network: "none" as const,
  resources: [],
  scripts: [],
  keywords: [],
  runtime: "node24",
};
test("G01 G03 G06 discovery, progressive role context, stale edits, immutable rollback and restart", (t) => {
  const { cat, dir } = setup(t);
  assert.equal(cat.list()[0]!.packages.length, 16);
  const first = cat.active();
  assert.match(
    cat.instructions(first, "backend", "SQL"),
    /transaction boundaries/,
  );
  assert.doesNotMatch(
    cat.instructions(first, "frontend", "SQL"),
    /transaction boundaries/,
  );
  assert.throws(() => cat.read(first, "team-core/../../secret"));
  assert.throws(() => cat.activate(first, ["bmad"]));
  assert.equal(cat.active(), first);
  assert.equal(cat.allowed("reviewer", "terminal.start"), false);
  assert.equal(cat.allowed("backend", "terminal.start"), true);
  assert.equal(cat.allowed("backend", "admin.catalog"), false);
  assert.equal(cat.allowed("backend", "mcp.call", first), false);
  const second = cat.activate(first, [], 1);
  assert.throws(() => cat.activate(first, [], 1), /REVISION/);
  assert.equal(new Catalog(dir).active(), second);
  assert.equal(cat.instructions(second, "main", "report"), "");
  assert.throws(() => cat.read(second, "team-core/SKILL.md"));
  assert.match(cat.read(first, "team-core/verification.md"), /requirement/);
  assert.equal(
    cat.activate(
      first,
      skills.map((s) => s.id),
      2,
    ),
    first,
  );
});
test("G02 digest, OS, local grant, version check and actual helper materialization", async (t) => {
  const { cat, dir } = setup(t);
  const script = assetOf("probe.mjs", "console.log(process.cwd())");
  const p = pack({
    ...common,
    id: "probe",
    placement: "runner",
    kind: "script",
    tools: ["script.run"],
    scripts: [script],
  });
  assert.throws(() => cat.stage({ ...p, id: "edited" }, "test evidence"));
  assert.throws(() => cat.import({ package: p }));
  const imported = cat.import(cat.stage(p, "test evidence"));
  assert.equal(cat.status(imported.import_id).result, "PASS");
  assert.throws(() => cat.activate(imported.digest, [p.id], 1), /UNQUALIFIED/);
  assert.throws(() =>
    cat.qualify(imported.digest, p.id, { ...proof(cat, p), canary: "FAIL" }),
  );
  const d = cat.activate(qualify(cat, p, imported.digest), [p.id]);
  const other = new Catalog(dir, { ...cat.target, tool_version: "different" });
  assert.throws(() => other.activate(d, [p.id], 2), /UNQUALIFIED/);
  cat.revoke(p.id, 2);
  assert.throws(() => cat.activate(d, [p.id], 3), /UNQUALIFIED/);
  assert.equal(cat.allowed("backend", "script.run", d), true);
  const input = { package_id: p.id, path: script.path };
  assert.throws(() => cat.prepare(d, "frontend", "script.run", input));
  const args = cat.prepare(d, "backend", "script.run", input);
  const call = (a: any) => runnerCall("script.run", a, dir, dir, d, {});
  await assert.rejects(call(args));
  writeFileSync(
    join(dir, p.id + "-" + d.slice(7) + ".grant.json"),
    JSON.stringify({
      enabled: true,
      catalog_digest: d,
      manifest_digest: digest(args.manifest),
      tools: p.tools,
    }),
  );
  await assert.rejects(
    call({ ...args, manifest: { ...args.manifest, os: [] } }),
  );
  await assert.rejects(
    call({ ...args, script: { ...script, content: "bad" } }),
  );
  assert.equal(((await call(args)) as any).stdout.trim(), dir);
  writeFileSync(join(dir, script.sha256.slice(7) + ".mjs"), "tampered");
  await assert.rejects(call(args), /INTEGRITY/);
});
test("MCP real stdio negotiation, allowlist, central vs runner, external deny and shutdown", async (t) => {
  const { cat, dir } = setup(t);
  const peer = join(import.meta.dirname, "peer.ts");
  for (const placement of ["runner", "qml"] as const) {
    const p = pack({
      ...common,
      id: "peer",
      placement,
      kind: "mcp",
      tools: ["echo"],
      network: placement === "qml" ? "external" : "none",
    });
    const d = cat.activate(
      qualify(cat, p, cat.import(cat.stage(p, "peer test evidence")).digest),
      ["peer"],
    );
    const tool = placement === "runner" ? "mcp.call" : "connector.call";
    const input = {
      package_id: p.id,
      name: "echo",
      arguments: { value: "SYNTHETIC_DEMO" },
    };
    assert.throws(() =>
      cat.prepare(d, "backend", tool, { ...input, name: "other" }),
    );
    const args = cat.prepare(d, "backend", tool, input);
    writeFileSync(
      join(dir, p.id + "-" + d.slice(7) + ".grant.json"),
      JSON.stringify({
        enabled: true,
        external: true,
        catalog_digest: d,
        manifest_digest: digest(args.manifest),
        tools: p.tools,
        command: process.execPath,
        executable_digest: hash(readFileSync(process.execPath)),
        args: [peer],
        files: [{ path: peer, sha256: hash(readFileSync(peer)) }],
      }),
    );
    if (placement === "qml")
      await assert.rejects(
        cat.central(d, "backend", input),
        /EXTERNAL_DISABLED/,
      );
    const result =
      placement === "qml"
        ? await cat.central(d, "backend", input, true)
        : await runnerCall(tool, args, dir, dir, d, {});
    assert.equal((result as any).response.content[0].text, "SYNTHETIC_DEMO");
  }
});

test("G02 trusted-native runner receipts bind the approved helper to the workspace, once", async (t) => {
  const { cat, dir } = setup(t);
  const { Runner } = await import("../runner/engine.ts");
  const { digest: wire } = await import("../runner/wire.ts");
  const { mkdirSync } = await import("node:fs");
  const root = join(dir, "workspace"),
    home = join(dir, "home"),
    cache = join(home, "cache");
  mkdirSync(root);
  mkdirSync(cache, { recursive: true });
  const script = assetOf(
    "probe.mjs",
    "import fs from 'node:fs'; fs.appendFileSync('result.txt','once');console.log('done')",
  );
  const p = pack({
    ...common,
    id: "bound",
    placement: "runner",
    kind: "script",
    tools: ["script.run"],
    scripts: [script],
  });
  const d = cat.activate(
    qualify(cat, p, cat.import(cat.stage(p, "bound helper evidence")).digest),
    [p.id],
  );
  const args = cat.prepare(d, "backend", "script.run", {
    package_id: p.id,
    path: script.path,
  });
  writeFileSync(
    join(cache, p.id + "-" + d.slice(7) + ".grant.json"),
    JSON.stringify({
      enabled: true,
      catalog_digest: d,
      manifest_digest: digest(args.manifest),
      tools: p.tools,
    }),
  );
  const runner = new Runner({
    target_id: "target",
    workspace_id: "workspace",
    root,
    home,
    profile: "trusted-native",
  });
  try {
    const op = {
      operation_id: "invoke",
      job_id: "job",
      task_id: "task",
      target_id: "target",
      workspace_id: "workspace",
      worktree_id: "main",
      grant_id: "workspace",
      policy_revision: 1,
      writer_generation: 1,
      catalog_digest: d,
      tool: "script.run",
      tool_version: "1",
      arguments: args,
      timeout_seconds: 10,
      lease_expires_at: new Date(Date.now() + 60000).toISOString(),
      input_digest: "",
    };
    op.input_digest = wire(op);
    await runner.dispatch(op);
    assert.equal(runner.query("invoke").state, "completed");
    await runner.dispatch(op);
    assert.equal(readFileSync(join(root, "result.txt"), "utf8"), "once");
  } finally {
    runner.close();
  }
});

test("G07 paired synthetic fixture reports enabled and disabled context costs without inferring quality", async (t) => {
  const { compare } = await import("./compare.ts");
  const { cat } = setup(t);
  const a = cat.active(),
    b = cat.activate(a, []);
  const trials = [a, b].map((d, i) => {
    const start = performance.now();
    const prompt = cat.instructions(d, "backend", "API contract");
    return {
      task: "API contract",
      baseline: "SYNTHETIC_DEMO",
      profile: "context-only",
      catalog_digest: d,
      skills_enabled: i === 0,
      job_id: "probe-" + i,
      result: "PASS",
      elapsed_ms: performance.now() - start,
      retries: 0,
      human_corrections: 0,
      invalid_tools: 0,
      receipt: "Context bytes " + Buffer.byteLength(prompt),
    };
  });
  const comparison = compare(trials);
  assert.equal(comparison[0].off.receipt, "Context bytes 0");
  assert.notEqual(comparison[0].on.receipt, comparison[0].off.receipt);
  assert.throws(() => compare([trials[0], trials[0]]));
  t.diagnostic(JSON.stringify(comparison));
});

test("install reviewed Git modules from pinned tree, ignore untracked modifications and rollback", async (t) => {
  const { cat, dir } = setup(t);
  const { execFileSync } = await import("node:child_process");
  const { mkdirSync } = await import("node:fs");
  const repo = join(dir, "repo");
  mkdirSync(repo);
  const run = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  run("init", "-q");
  run("remote", "add", "origin", "https://github.com/supabase/agent-skills");
  const id = "supabase-agent-skills",
    s = "supabase-postgres-best-practices";
  mkdirSync(join(repo, "skills", s), { recursive: true });
  const file = join(repo, "skills", s, "SKILL.md");
  writeFileSync(
    file,
    "---\nname: demo\ndescription: test docs\n---\nSYNTHETIC_DEMO",
  );
  writeFileSync(join(repo, "LICENSE"), "Private fixture");
  run("add", ".");
  run(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "--no-gpg-sign",
    "-qm",
    "fixture",
  );
  writeFileSync(file, "uncommitted content");
  const cfg = join(dir, "config.json"),
    packFile = join(dir, "package.json"),
    evidence = join(dir, "review.json");
  writeFileSync(
    cfg,
    JSON.stringify({ ...common, keywords: ["sql"], runtime: "text/markdown" }),
  );
  const manage = (...args: string[]) =>
    execFileSync(
      process.execPath,
      [join(import.meta.dirname, "manage.ts"), ...args],
      {
        encoding: "utf8",
        env: { ...process.env, CATALOG_SCOPE: JSON.stringify(cat.target) },
      },
    );
  manage("git-pack", id, repo, run("rev-parse", "HEAD"), cfg, packFile);
  const p = JSON.parse(readFileSync(packFile, "utf8"));
  writeFileSync(
    evidence,
    JSON.stringify({
      result: "PASS",
      digest: p.digest,
      license_reviewed: true,
      target: "synthetic",
      receipt: "local fixture",
    }),
  );
  const upload = JSON.parse(manage("stage", dir, packFile, evidence));
  const before = cat.active();
  const after = cat.activate(qualify(cat, p, cat.import(upload).digest), [id]);
  assert.match(cat.instructions(after, "backend", "SQL"), /SYNTHETIC_DEMO/);
  assert.equal(cat.instructions(after, "backend", "other"), "");
  assert.equal(
    cat.activate(
      before,
      skills.map((s) => s.id),
    ),
    before,
  );
});

test("fixed CLI probe, exact approved executable, grant and revocation", async (t) => {
  const { cat, dir } = setup(t);
  const { execFileSync } = await import("node:child_process");
  const { unlinkSync } = await import("node:fs");
  const p = pack({
    ...common,
    id: "cli-probe",
    placement: "runner",
    kind: "cli",
    tools: ["version"],
  });
  const files = ["fields", "policy", "request"].map((name) =>
    join(dir, name + ".json"),
  );
  const policy = {
    package_digest: p.digest,
    enabled: true,
    tools: p.tools,
    command: process.execPath,
    executable_digest: hash(readFileSync(process.execPath)),
    args: ["--version"],
  };
  const input = { package_id: p.id, name: "version", arguments: {} };
  const manage = (...args: string[]) =>
    execFileSync(
      process.execPath,
      [join(import.meta.dirname, "manage.ts"), ...args],
      {
        encoding: "utf8",
        env: { ...process.env, CATALOG_SCOPE: JSON.stringify(cat.target) },
      },
    );
  for (const [i, v] of [p, policy, input].entries())
    writeFileSync(files[i], JSON.stringify(v));
  const probe = JSON.parse(manage("probe", ...files));
  assert.equal(probe.scope, "invocation-only");
  const d = cat.activate(
    qualify(cat, p, cat.import(cat.stage(p, "version probe evidence")).digest),
    [p.id],
  );
  writeFileSync(
    files[1],
    JSON.stringify({
      ...policy,
      manifest_digest: probe.manifest_digest,
      catalog_digest: d,
    }),
  );
  manage("grant", dir, dir, p.id, files[1]);
  const run = (params: any) =>
    runnerCall(
      "mcp.call",
      cat.prepare(d, "backend", "mcp.call", params),
      dir,
      dir,
      d,
      {},
    );
  assert.equal(((await run(input)) as any).stdout.trim(), process.version);
  await assert.rejects(run({ ...input, arguments: { url: "dummy" } }));
  unlinkSync(join(dir, p.id + "-" + d.slice(7) + ".grant.json"));
  await assert.rejects(run(input));
});

test("SC08 CAS across independent operator processes has exactly one winner", async (t) => {
  const { cat, dir } = setup(t);
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const initial = cat.active();
  const invoke = (id: string) =>
    promisify(execFile)(process.execPath, [
      join(import.meta.dirname, "manage.ts"),
      "activate",
      dir,
      initial,
      "1",
      id,
    ]);
  const results = await Promise.allSettled([
    invoke("team-core"),
    invoke("backend-contract"),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(cat.revision(), 2);
  assert.equal(cat.list().filter((r) => r.active).length, 1);
  assert.match(cat.read(initial, "team-core/SKILL.md"), /repository/);
});
