import {
  scope,
  eligible,
  evidence,
  type Evidence,
  type Scope,
} from "./qualification.ts";
import { DatabaseSync } from "node:sqlite";
import {
  openSync,
  closeSync,
  fsyncSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  renameSync,
  readdirSync,
  existsSync,
} from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { skills } from "./skills.ts";
import {
  checksum,
  digest,
  key,
  path,
  request,
  role,
  validate,
} from "./schema.ts";
import type { Package } from "./schema.ts";
import { invoke } from "./runner.ts";
const candidates = JSON.parse(
  readFileSync(
    new URL(
      "../docs/research/QML_AGENT_PLATFORM_MODEL_AND_CAPABILITY_CATALOG_2026-12-13.json",
      import.meta.url,
    ),
    "utf8",
  ),
).capability_packages as any[];
const reads = [
  "workspace.read",
  "workspace.search",
  "workspace.stat",
  "workspace.list",
  "git.status",
  "git.diff",
  "catalog.read",
  "artifact.read",
  "terminal.status",
  "terminal.output",
];
const writes = [
  "workspace.apply_patch",
  "terminal.start",
  "terminal.cancel",
  "browser.inspect",
  "semantic.hover",
  "script.run",
  "mcp.call",
];
type Snapshot = {
  packages: Package[];
  ids: string[];
  proofs?: Record<string, Evidence>;
};
export function brief(p: Package) {
  const { resources, scripts, ...meta } = p;
  const index = ({ path, sha256 }: Package["resources"][number]) => ({
    path,
    sha256,
  });
  return {
    ...meta,
    resources: resources.map(index),
    script_manifest: scripts.map(index),
  };
}
export class Catalog {
  dir: string;
  target?: Scope;
  constructor(
    dir: string,
    target = process.env.CATALOG_SCOPE
      ? JSON.parse(process.env.CATALOG_SCOPE)
      : undefined,
  ) {
    if (target) this.target = scope.parse(target);
    this.dir = dir;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!existsSync(join(dir, "active.json"))) {
      const lock = new DatabaseSync(join(dir, "promotion.lock"));
      try {
        lock.exec("PRAGMA busy_timeout=3000; BEGIN IMMEDIATE");
        if (existsSync(join(dir, "active.json"))) return;
        if (readdirSync(dir).some((n) => n.startsWith("snap-")))
          throw Error("CATALOG_RECOVERY_REQUIRED");
        this.save("active", {
          digest: this.store({
            packages: skills,
            ids: skills.map((s) => s.id).sort(),
          }),
          revision: 1,
        });
      } finally {
        lock.close();
      }
    }
  }
  private save(name: string, data: unknown) {
    const temp = join(this.dir, randomUUID() + ".tmp");
    writeFileSync(temp, JSON.stringify(data), { mode: 0o600, flush: true });
    renameSync(temp, join(this.dir, name + ".json"));
    if (process.platform === "linux") {
      const fd = openSync(this.dir, "r");
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    }
  }
  private get(name: string) {
    return JSON.parse(readFileSync(join(this.dir, name + ".json"), "utf8"));
  }
  private store(s: Snapshot) {
    const d = digest(s);
    this.save("snap-" + d.slice(7), s);
    return d;
  }
  private load(d: string): Snapshot {
    const s: Snapshot = this.get("snap-" + checksum.parse(d).slice(7));
    if (digest(s) !== d) throw Error("CATALOG_DIGEST_MISMATCH");
    return s;
  }
  active(): string {
    return this.get("active").digest;
  }
  revision(): number {
    return this.get("active").revision;
  }
  list() {
    const pointer = this.get("active");
    return readdirSync(this.dir)
      .filter((n) => /^snap-[a-f0-9]{64}\.json$/.test(n))
      .map((n) => {
        const d = "sha256:" + n.slice(5, -5),
          s = this.load(d);
        return {
          digest: d,
          active: d === pointer.digest,
          revision: pointer.revision,
          packages: [
            ...s.packages.map((p) => {
              const status = this.statusOf(s, p, pointer);
              const enabled =
                s.ids.includes(p.id) &&
                ["BUILTIN", "QUALIFIED_FOR_SCOPE"].includes(status);
              return {
                ...brief(p),
                enabled,
                selected: s.ids.includes(p.id),
                compatibility_status: status,
                lifecycle:
                  status === "REVOKED"
                    ? "REVOKED"
                    : enabled
                      ? "ENABLED"
                      : status === "QUALIFIED_FOR_SCOPE"
                        ? status
                        : "IMPORTED_DISABLED",
                qualification: s.proofs?.[p.digest] ?? null,
              };
            }),
            ...candidates.filter((c) => !s.packages.some((p) => p.id === c.id)),
          ],
        };
      })
      .sort((a, b) => Number(b.active) - Number(a.active));
  }
  private statusOf(s: Snapshot, p: Package, pointer = this.get("active")) {
    if (skills.some((a) => a.digest === p.digest)) return "BUILTIN";
    if (pointer.revoked?.includes(p.digest)) return "REVOKED";
    return eligible(p, brief(p), s.proofs?.[p.digest], this.target)
      ? "QUALIFIED_FOR_SCOPE"
      : "UNQUALIFIED";
  }
  qualify(d: string, id: string, record: unknown) {
    const s = this.load(d),
      p = s.packages.find((p) => p.id === id);
    if (p && this.statusOf(s, p) === "REVOKED") throw Error("REVOKED");
    if (!p || !eligible(p, brief(p), record, this.target))
      throw Error("SCOPE_OR_PROOF_MISMATCH");
    return this.store({
      ...s,
      ids: s.ids.filter((i) => i !== id),
      proofs: { ...s.proofs, [p.digest]: evidence.parse(record) },
    });
  }
  // This is an offline operator entry point. Never route it to a remote caller.
  stage(raw: unknown, evidence: string) {
    const p = validate(raw);
    const candidate = candidates.find((c) => c.id === p.id);
    if (
      skills.some((s) => s.id === p.id) ||
      (candidate &&
        (candidate.source !== p.source ||
          candidate.kind === "alternative_workflow_owner" ||
          p.revision.startsWith("builtin-")))
    )
      throw Error("RESERVED_OR_UNSUPPORTED_PACKAGE");
    if (candidate) {
      const expected =
        candidate.kind === "skill_modules"
          ? "skill"
          : ["agent-browser", "playwright-cli"].includes(p.id)
            ? "cli"
            : "mcp";
      const external = ["context7", "github-mcp"].includes(p.id);
      if (
        p.kind !== expected ||
        p.placement !== (external || expected === "skill" ? "qml" : "runner") ||
        p.network !== (external ? "external" : "none")
      )
        throw Error("INCOMPATIBLE_ADAPTER");
    }
    const artifact_id = p.digest.slice(7);
    this.save("upload-" + artifact_id, {
      package: p,
      lifecycle: "STAGED",
      evidence: z.string().trim().min(8).max(4000).parse(evidence),
    });
    return { artifact_id };
  }
  import(input: unknown) {
    const import_id = randomUUID();
    try {
      const { artifact_id } = z
        .object({ artifact_id: z.string().regex(/^[a-f0-9]{64}$/) })
        .parse(input);
      const upload = this.get("upload-" + artifact_id),
        p = validate(upload.package);
      if (!upload.evidence || p.digest !== "sha256:" + artifact_id)
        throw Error("UNREVIEWED_UPLOAD");
      const base = this.load(this.active());
      const d = this.store({
        packages: [...base.packages.filter((b) => b.id !== p.id), p],
        ids: base.ids.filter((i) => i !== p.id),
        proofs: Object.fromEntries(
          Object.entries(base.proofs ?? {}).filter(([k]) => k !== p.digest),
        ),
      });
      this.save("import-" + import_id, {
        import_id,
        digest: d,
        artifact_id,
        result: "PASS",
        scope: "INTEGRITY_ONLY",
        validation: "VALIDATED",
        lifecycle: "IMPORTED_DISABLED",
        evidence: upload.evidence,
      });
      return { import_id, digest: d };
    } catch {
      this.save("import-" + import_id, {
        import_id,
        result: "FAIL",
        reason: "INVALID_OR_UNREVIEWED_UPLOAD",
      });
      throw Error("INVALID_OR_UNREVIEWED_UPLOAD " + import_id);
    }
  }
  status(id: string) {
    return this.get("import-" + z.uuid().parse(id));
  }
  activate(d: string, selected: string[], revision?: number) {
    return this.promote(d, selected, revision ?? this.revision());
  }
  revoke(id: string, revision: number) {
    const d = this.active(),
      s = this.load(d),
      pkg = s.packages.find((p) => p.id === id);
    if (!pkg || skills.some((p) => p.id === id))
      throw Error("REVOCATION_TARGET");
    return this.promote(
      d,
      s.ids.filter(
        (i) =>
          i !== id &&
          s.packages.some(
            (p) =>
              p.id === i &&
              ["QUALIFIED_FOR_SCOPE", "BUILTIN"].includes(this.statusOf(s, p)),
          ),
      ),
      revision,
      pkg.digest,
    );
  }
  private promote(
    d: string,
    selected: string[],
    revision?: number,
    revoke?: string,
  ) {
    const lock = new DatabaseSync(join(this.dir, "promotion.lock"));
    try {
      lock.exec("PRAGMA busy_timeout=3000; BEGIN IMMEDIATE");
      if (revision !== undefined && revision !== this.revision())
        throw Error("REVISION_CONFLICT");
      const s = this.load(d),
        ids = [...new Set(z.array(key).parse(selected))].sort();
      if (
        ids.some(
          (i) =>
            !s.packages.some(
              (p) =>
                p.id === i &&
                ["BUILTIN", "QUALIFIED_FOR_SCOPE"].includes(
                  this.statusOf(s, p),
                ),
            ),
        )
      )
        throw Error("CAPABILITY_UNQUALIFIED");
      const next = this.store({ ...s, ids });
      const prev = this.get("active");
      this.save("active", {
        history: [
          ...(prev.history ?? []),
          {
            source: prev.digest,
            destination: next,
            revision: prev.revision + 1,
            revoked: revoke ?? null,
            at: new Date().toISOString(),
          },
        ],
        digest: next,
        previous: this.active(),
        revoked: [
          ...(this.get("active").revoked ?? []),
          ...(revoke ? [revoke] : []),
        ],
        revision: this.revision() + 1,
      });
      return next;
    } finally {
      lock.close();
    }
  }
  private enabled(d: string, agent?: string) {
    const s = this.load(d);
    return s.packages.filter(
      (p) =>
        s.ids.includes(p.id) &&
        (skills.some((a) => a.digest === p.digest) ||
          eligible(p, brief(p), s.proofs?.[p.digest], this.target)) &&
        (!agent || p.roles.includes(role.parse(agent))),
    );
  }
  read(d: string, id: string, agent?: string) {
    const [pkg, ...parts] = path
      .parse(id.replace("catalog://" + d + "/", ""))
      .split("/");
    const res = this.enabled(d, agent)
      .find((p) => p.id === pkg)
      ?.resources.find((a) => a.path === parts.join("/"));
    if (!res) throw Error("CATALOG_RESOURCE_UNAVAILABLE");
    return res.content;
  }
  instructions(d: string, agent: string, goal: string) {
    const lines: string[] = [];
    for (const p of this.enabled(d, agent)) {
      if (
        p.keywords.length &&
        !p.keywords.some((w) => goal.toLowerCase().includes(w.toLowerCase()))
      )
        continue;
      if (p.kind !== "skill") {
        lines.push(JSON.stringify(brief(p)));
        continue;
      }
      for (const a of p.resources.filter((r) => r.path.endsWith("SKILL.md"))) {
        const module = a.path.split("/").at(-2);
        if (
          module &&
          p.resources.filter((r) => r.path.endsWith("SKILL.md")).length > 1 &&
          !module
            .split("-")
            .some((w) => w.length >= 3 && goal.toLowerCase().includes(w))
        )
          continue;
        lines.push(
          "catalog://" +
            d +
            "/" +
            p.id +
            "/" +
            a.path +
            "\n" +
            a.content.slice(0, 3500),
        );
        const refs = p.resources
          .filter(
            (r) => r.path !== a.path && r.path.startsWith(a.path.slice(0, -8)),
          )
          .slice(0, 16);
        if (refs.length)
          lines.push(
            "catalog.read IDs " +
              refs.map((r) => p.id + "/" + r.path).join(", "),
          );
      }
    }
    return lines.join("\n").slice(0, 10000);
  }
  allowed(agent: string, tool: string, d?: string): boolean {
    if (!role.safeParse(agent).success) return false;
    if (reads.includes(tool)) return true;
    const writer = ["frontend", "backend"].includes(agent);
    if (tool === "connector.call")
      return (
        !!d &&
        this.enabled(d, agent).some(
          (p) => p.kind === "mcp" && p.placement === "qml",
        )
      );
    if (!writer || !writes.includes(tool)) return false;
    if (tool === "script.run" || tool === "mcp.call")
      return (
        !!d &&
        this.enabled(d, agent).some(
          (p) =>
            p.placement === "runner" &&
            (tool === "script.run"
              ? p.kind === "script"
              : ["mcp", "cli"].includes(p.kind)),
        )
      );
    return true;
  }
  prepare(d: string, agent: string, tool: string, args: any): any {
    if (!this.allowed(agent, tool, d)) throw Error("FORBIDDEN");
    const p = this.enabled(d, agent).find((x) => x.id === args.package_id);
    if (!p || p.placement !== (tool === "connector.call" ? "qml" : "runner"))
      throw Error("CAPABILITY_UNQUALIFIED");
    if (tool === "script.run" && p.kind === "script") {
      const script = p.scripts.find((a) => a.path === args.path);
      if (script) return { manifest: brief(p), script };
    } else if (
      ["mcp.call", "connector.call"].includes(tool) &&
      ["mcp", "cli"].includes(p.kind) &&
      p.tools.includes(args.name)
    ) {
      return { ...request.parse(args), manifest: brief(p) };
    }
    throw Error("FORBIDDEN");
  }
  async central(d: string, agent: string, args: any, allowExternal = false) {
    const input = this.prepare(d, agent, "connector.call", args);
    if (input.manifest.network === "external" && !allowExternal)
      throw Error("EXTERNAL_DISABLED");
    return invoke("connector.call", input, this.dir, this.dir, d, {});
  }
}
