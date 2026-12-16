import { evaluate } from "../gpu/qualification.ts";
import { hash } from "./store.ts";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { Catalog } from "../catalog/index.ts";
import { readLive, getProfile, validate } from "../gpu/schedule.ts";
import {
  tx,
  id,
  get,
  all,
  put,
  check,
  canonical,
  now,
  type DB,
} from "./store.ts";
export const home = resolve(process.env.TEAM_HOME || ".team");
export const catalog = new Catalog(resolve(home, "catalog"));
export const mode = process.env.TEAM_MODE || "qml";
check(["fixture", "pi-loopback", "qml"].includes(mode));
export const demo = mode === "fixture" ? "SYNTHETIC_DEMO" : "SYNTHETIC_PI";
const read = (name: string) =>
  JSON.parse(readFileSync(new URL("../" + name, import.meta.url), "utf8"));
export const roles = [
  "main",
  "planner",
  "frontend",
  "backend",
  "reviewer",
  "reporter",
];
export const code = z.string().regex(/^[a-zA-Z0-9_.-]{1,96}$/);
export const title = z.string().trim().min(1).max(128);
export const sha = z.string().regex(/^[a-f0-9]{64}$/);
const manifest = z.strictObject({
  profile_id: code,
  model: code,
  artifact_digest: sha,
  runtime_digest: sha,
  template_digest: sha,
  parser: title,
});
export async function seed() {
  await tx(async (c) => {
    for (const p of read("config/examples/team-presets.example.json").presets) {
      if (await get(c, "preset", p.id)) continue;
      const v = {
        version_id: id(),
        name: p.id,
        roles: p.roles.map((x: string) => x.replace("_executor", "")),
        requirements: p.requirements,
      };
      await put(c, "preset", p.id, {
        preset_id: p.id,
        ...v,
        revision: 1,
        versions: [v],
        published_version_id: v.version_id,
      });
    }
    for (const m of read(
      "docs/research/QML_AGENT_PLATFORM_MODEL_AND_CAPABILITY_CATALOG_2026-12-13.json",
    ).models)
      if (!(await get(c, "profile", m.id)))
        await put(c, "profile", m.id, {
          model: m.id,
          profile_id: m.id,
          qualification: "unqualified",
          revision: 1,
          candidate: true,
        });
    if (mode !== "qml") {
      await put(c, "profile", demo, {
        model: demo,
        profile_id: demo,
        qualification: "SYNTHETIC_DEMO",
        revision: 1,
      });
    }
    for (const alias of ["main", "planner", "coder", "reviewer"])
      if (!(await get(c, "alias", alias)))
        await put(c, "alias", alias, {
          alias,
          profile_id: mode === "qml" ? null : demo,
          revision: 1,
        });
  });
}
export function revision(r: any, b: any) {
  check(r && r.revision === b.expected_revision, "REVISION_CONFLICT", 409);
}
function qualify(p: any, live = false) {
  const g = live ? readLive(p.profile_id, p.digest) : getProfile(p.profile_id);
  validate(g);
  check(
    g.model === p.model &&
      g.manifest === p.artifact_digest &&
      g.image === "sha256:" + p.runtime_digest &&
      g.template === p.template_digest &&
      g.parser === p.parser,
    "PROFILE_MISMATCH",
    422,
  );
  return g;
}
export async function config(
  c: DB,
  path: string[],
  verb: string,
  b: any,
  list: (a: any[]) => any,
) {
  const [k, i, act] = path,
    read = verb === "GET";
  if (k === "presets") {
    const p = i ? await get(c, "preset", i) : null;
    if (read) return i ? p : list(await all(c, "preset"));
    if (i) revision(p, b);
    if (verb === "DELETE") {
      p.archived = true;
      p.revision++;
      await put(c, "preset", i, p);
      return p;
    }
    if (act === "publish") {
      const v = p.versions.find((v: any) => v.version_id === b.version_id);
      check(v && !p.archived);
      Object.assign(p, v, {
        published_version_id: v.version_id,
        revision: p.revision + 1,
      });
      await put(c, "preset", i, p);
      return p;
    }
    check(i ? verb === "PATCH" : verb === "POST");
    const spec = z
      .strictObject({
        name: title,
        roles: z.array(z.enum(roles)).min(2),
        expected_revision: z.number().optional(),
      })
      .parse(b);
    const rs = spec.roles;
    check(
      rs[0] === "main" &&
        rs.at(-1) === "reporter" &&
        rs.every((r, n) => !n || roles.indexOf(r) > roles.indexOf(rs[n - 1])) &&
        (!rs.some((r) => ["frontend", "backend"].includes(r)) ||
          rs.includes("reviewer")),
      "INVALID_GRAPH",
    );
    const v = { name: spec.name, roles: rs, version_id: id() };
    const d = p ?? { ...v, preset_id: id(), versions: [], revision: 0 };
    d.versions.push(v);
    d.revision++;
    await put(c, "preset", d.preset_id, d);
    return d;
  }
  if (k === "catalog") {
    if (i === "imports") return read ? catalog.status(act) : catalog.import(b);
    if (i === "snapshots") {
      if (read) return list(catalog.list());
      check(path[3] === "activate" && Number.isInteger(b.expected_revision));
      return {
        digest: catalog.activate(
          act,
          b.selected_package_ids,
          b.expected_revision,
        ),
        revision: catalog.revision(),
      };
    }
    if (i === "resources" && read)
      return { content: catalog.read(act, path.slice(3).join("/")) };
  }
  if (k === "model-profiles") {
    if (read) return list(await all(c, "profile"));
    if (!i) {
      const m = manifest.parse(b);
      check(!(await get(c, "profile", m.profile_id)), "DUPLICATE", 409);
      const p = {
        ...m,
        revision: 1,
        qualification: "unqualified",
        manifest_digest: canonical(m),
      };
      await put(c, "profile", m.profile_id, p);
      return p;
    }
    const p = await get(c, "profile", i);
    check(p);
    if (act === "validate") {
      try {
        return { result: "PASS", digest: qualify(p).digest, scope: "metadata" };
      } catch {
        return { result: "BLOCKED", reason: "PROFILE_EVIDENCE_MISSING" };
      }
    }
    check(act === "archive" && !p.candidate && i !== demo);
    revision(p, b);
    p.archived = true;
    p.revision++;
    await put(c, "profile", i, p);
    return p;
  }
  if (k === "qualification-runs") {
    if (read) return get(c, "run", i);
    const p = await get(c, "profile", b.profile_id);
    check(p && !p.archived);
    const r: any = {
      run_id: id(),
      profile_id: p.profile_id,
      at: now(),
      scope: "local runtime evidence and live admission",
    };
    try {
      const g = qualify(p, true);
      const raw = readFileSync(
        resolve(
          process.env.GPU_REPORT_DIR || "/data/agent-team/config/reports",
          g.proof.report + ".json",
        ),
      );
      check(hash(raw) === g.proof.report, "REPORT_MISMATCH");
      evaluate(g, JSON.parse(raw.toString()));
      Object.assign(r, {
        result: "PASS",
        digest: g.digest,
        report: g.proof.report,
      });
      Object.assign(p, {
        digest: g.digest,
        qualification: "qualified",
        revision: p.revision + 1,
        qualification_run_id: r.run_id,
      });
      await put(c, "profile", p.profile_id, p);
    } catch {
      Object.assign(r, {
        result: "BLOCKED",
        reason: "ENV_BLOCKED",
        details: "Matched qualified runtime and fresh telemetry required",
      });
    }
    await put(c, "run", r.run_id, r);
    return r;
  }
  if (k === "model-aliases") {
    if (read) return list(await all(c, "alias"));
    const a = await get(c, "alias", i);
    revision(a, b);
    const p = await get(c, "profile", b.profile_id);
    check(
      verb === "PUT" &&
        p &&
        !p.archived &&
        (mode === "qml"
          ? p.qualification === "qualified" &&
            p.qualification_run_id === b.qualification_run_id
          : p.profile_id === demo),
      "CAPABILITY_UNQUALIFIED",
      422,
    );
    a.profile_id = p.profile_id;
    a.revision++;
    await put(c, "alias", i, a);
    return a;
  }
  check(false, "NOT_FOUND", 404);
}
