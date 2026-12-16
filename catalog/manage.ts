import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  rmSync,
  mkdtempSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { binding, sealQualification } from "./qualification.ts";
import { Catalog, brief } from "./index.ts";
import { hash, digest, pack, validate, assetOf } from "./schema.ts";
import { invoke } from "./runner.ts";
const [cmd, ...a] = process.argv.slice(2);
const read = (f: string) => JSON.parse(readFileSync(f, "utf8"));
const write = (f: string, v: unknown) =>
  writeFileSync(f, JSON.stringify(v, null, 2) + "\n", {
    mode: 0o600,
    flag: "wx",
  });
const results = (v: unknown) => console.log(JSON.stringify(v, null, 2));
const seeds = () => {
  const dir = mkdtempSync(join(tmpdir(), "seed-"));
  try {
    return new Catalog(dir).list()[0].packages;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
function gitPack(id: string, dir: string, rev: string, config: any) {
  const item = seeds().find((p) => p.id === id && !p.enabled);
  if (!item || !/^([a-f0-9]{40}|[a-f0-9]{64})$/.test(rev))
    throw Error("UNKNOWN_PACKAGE_OR_REVISION");
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      maxBuffer: 4194304,
      env: {
        ...process.env,
        GIT_NO_REPLACE_OBJECTS: "1",
        GIT_NO_LAZY_FETCH: "1",
      },
    }).trimEnd();
  if (
    git("rev-parse", rev + "^{commit}") !== rev ||
    git("remote", "get-url", "origin").replace(/\.git$/, "") !== item.source
  )
    throw Error("VERIFY_SOURCE");
  if (item.kind === "alternative_workflow_owner")
    throw Error("WORKFLOW_OWNER_UNSUPPORTED");
  const tree = git("ls-tree", "-r", rev)
    .split("\n")
    .filter((s) => /^100(644|755) blob /.test(s))
    .map((s) => s.split("\t")[1]);
  const modules: string[] = item.select;
  const kind = modules.length
    ? "skill"
    : ["playwright-cli", "agent-browser"].includes(id)
      ? "cli"
      : "mcp";
  const external = ["context7", "github-mcp"].includes(id);
  const files: string[] = tree.filter(
    (p) =>
      /^(LICENSE|NOTICE)(\.|$)/i.test(p) ||
      modules.some(
        (s) =>
          p.startsWith("skills/" + s + "/") &&
          (/\.md$/i.test(p) || /\/(LICENSE|NOTICE)(\.|$)/i.test(p)),
      ),
  );
  for (const s of modules)
    if (!files.includes("skills/" + s + "/SKILL.md"))
      throw Error("MISSING_MODULE " + s);
  if (
    !files.some((p) => /(^|\/)LICENSE(\.|$)/i.test(p)) &&
    !config.license_evidence
  )
    throw Error("PROVIDE_LICENSE_EVIDENCE");
  const resources = files.map((path) =>
    assetOf(
      path,
      execFileSync("git", ["-C", dir, "cat-file", "blob", rev + ":" + path], {
        encoding: "utf8",
        maxBuffer: 512000,
        env: {
          ...process.env,
          GIT_NO_REPLACE_OBJECTS: "1",
          GIT_NO_LAZY_FETCH: "1",
        },
      }),
    ),
  );
  if (config.license_evidence)
    resources.push(
      assetOf(
        "verified-license.txt",
        readFileSync(config.license_evidence, "utf8"),
      ),
    );
  return pack({
    id,
    source: item.source,
    revision: rev,
    license: config.license,
    notice: config.notice,
    kind,
    placement: external || kind === "skill" ? "qml" : "runner",
    network: external ? "external" : "none",
    roles: config.roles,
    keywords: config.keywords,
    os: config.os,
    runtime: config.runtime,
    tools: kind === "skill" ? ["catalog.read"] : config.tools,
    artifacts: config.artifacts,
    resources,
    scripts: [],
  });
}
switch (cmd) {
  case "seed":
    results(seeds());
    break;
  case "verify": {
    if (
      digest(seeds()) !==
      digest(read(join(import.meta.dirname, "CAPABILITY_MANIFEST.json")))
    )
      throw Error("SEED_MISMATCH");
    for (const f of a) validate(read(f));
    results({ result: "PASS", seed: digest(seeds()), verified: a.length });
    break;
  }
  case "git-pack":
    write(a[4], gitPack(a[0], a[1], a[2], read(a[3])));
    break;
  case "pack": {
    const fields = read(a[0]);
    for (const key of ["scripts", "resources"])
      fields[key] = fields[key].map((item: any) =>
        assetOf(item.path, item.content),
      );
    write(a[1], pack(fields));
    break;
  }
  case "probe": {
    const [packageFile, policyFile, requestFile] = a;
    const p = validate(read(packageFile));
    const manifest = brief(p);
    const dir = mkdtempSync(join(tmpdir(), "cap-probe-"));
    const cwd = join(dir, "workspace");
    mkdirSync(cwd);
    try {
      if (p.kind === "skill") throw Error("TEST_SKILL_WITH_JOB");
      const cfg = read(policyFile);
      if (cfg.package_digest !== p.digest) throw Error("VERIFY_PACKAGE");
      const d = digest({ probe: p.digest });
      const args = read(requestFile);
      const method =
        p.kind === "script"
          ? "script.run"
          : p.placement === "qml"
            ? "connector.call"
            : "mcp.call";
      write(join(dir, p.id + "-" + d.slice(7) + ".grant.json"), {
        ...cfg,
        catalog_digest: d,
        manifest_digest: digest(manifest),
      });
      const request =
        method === "script.run"
          ? { manifest, script: p.scripts.find((s) => s.path === args.path) }
          : {
              manifest,
              package_id: p.id,
              name: args.name,
              arguments: args.arguments,
            };
      const result = await invoke(method, request, cwd, dir, d, {
        PATH: process.env.PATH || "",
      });
      results({
        result: "PASS",
        scope: "invocation-only",
        digest: p.digest,
        target: process.platform + "-" + process.arch,
        receipt: digest(result),
        manifest_digest: digest(manifest),
      });
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
    break;
  }
  case "seal": {
    const fields = read(a[0]);
    const runs = Object.fromEntries(
      ["behavior", "canary", "effects"].map((label, i) => {
        const report = read(a[i + 1]);
        if (
          report.kind !== label ||
          report.result !== "PASS" ||
          report.run_id !== fields.run_id ||
          report.package_digest !== fields.package_digest ||
          digest(report.scope) !== digest(fields.scope) ||
          report.evaluator !== fields.evaluator ||
          report.evaluator_version !== fields.evaluator_version ||
          !Array.isArray(report.observations) ||
          !report.observations.length
        )
          throw Error("INVALID_RUN_" + label);
        return [label, digest(report)];
      }),
    );
    results(sealQualification(fields, runs));
    break;
  }
  case "binding": {
    const p = validate(read(a[0]));
    results(binding(p, brief(p)));
    break;
  }
  case "qualify":
    results(new Catalog(a[0]).qualify(a[1], a[2], read(a[3])));
    break;
  case "revoke":
    results(new Catalog(a[0]).revoke(a[1], Number(a[2])));
    break;
  case "stage": {
    const p = validate(read(a[1]));
    const evidence = read(a[2]);
    if (
      evidence.result !== "PASS" ||
      evidence.digest !== p.digest ||
      evidence.license_reviewed !== true ||
      !evidence.target ||
      !evidence.receipt
    )
      throw Error("QUALIFICATION_REQUIRED");
    results(new Catalog(a[0]).stage(p, JSON.stringify(evidence)));
    break;
  }
  case "list":
    results(new Catalog(a[0]).list());
    break;
  case "import":
    results(new Catalog(a[0]).import({ artifact_id: a[1] }));
    break;
  case "activate":
    results(new Catalog(a[0]).activate(a[1], a.slice(3), Number(a[2])));
    break;
  case "grant": {
    const [source, dest, id, policy] = a;
    const snap = new Catalog(source).list().find((s) => s.active)!;
    const pkg = snap.packages.find((p) => p.id === id && p.enabled);
    if (!pkg || pkg.kind === "skill") throw Error("NO_EXECUTABLE");
    const {
      enabled,
      compatibility_status,
      lifecycle,
      qualification,
      selected,
      ...manifest
    } = pkg;
    if (compatibility_status !== "QUALIFIED_FOR_SCOPE")
      throw Error("SCOPE_REQUIRED");
    const cfg = read(policy);
    const fileDigest = (f: string) => hash(readFileSync(f));
    if (
      cfg.manifest_digest !== digest(manifest) ||
      cfg.catalog_digest !== snap.digest
    )
      throw Error(
        "REVIEW_DIGESTS " +
          JSON.stringify({
            manifest_digest: digest(manifest),
            catalog_digest: snap.digest,
          }),
      );
    if (pkg.kind !== "script") {
      if (fileDigest(cfg.command) !== cfg.executable_digest)
        throw Error("EXECUTABLE_DIGEST_MISMATCH");
      for (const f of cfg.files ?? [])
        if (fileDigest(f.path) !== f.sha256)
          throw Error("AUXILIARY_DIGEST_MISMATCH");
    }
    mkdirSync(dest, { recursive: true, mode: 0o700 });
    write(join(dest, id + "-" + snap.digest.slice(7) + ".grant.json"), cfg);
    break;
  }
  default:
    throw Error(
      "Use seed | verify | git-pack | pack | probe | stage | list | import | activate | grant. See catalog/README.md",
    );
}
