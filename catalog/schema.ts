import { createHash } from "node:crypto";
import { z } from "zod";
export function hash(data: string | Uint8Array) {
  return "sha256:" + createHash("sha256").update(data).digest("hex");
}
export function digest(data: unknown) {
  return hash(
    JSON.stringify(data, (_k, v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(
            Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
          )
        : v,
    ),
  );
}
export const key = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
export const checksum = z.string().regex(/^sha256:[a-f0-9]{64}$/);
export const role = z.enum([
  "main",
  "planner",
  "frontend",
  "backend",
  "reviewer",
  "reporter",
]);
export const path = z
  .string()
  .max(240)
  .regex(/^(?:[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\/)*[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/);
const text = z.string().trim().min(1).max(4096);
const asset = z.strictObject({
  path,
  content: z.string().min(1).max(512000),
  sha256: checksum,
});
const schema = z.strictObject({
  id: key,
  source: text,
  revision: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64}|builtin-v[0-9]+)$/),
  license: text,
  notice: text,
  kind: z.enum(["skill", "mcp", "script", "cli"]),
  placement: z.enum(["qml", "runner"]),
  network: z.enum(["none", "external"]),
  roles: z.array(role).min(1),
  os: z.array(z.enum(["linux", "win32", "darwin"])).min(1),
  runtime: text,
  tools: z.array(text).max(100),
  artifacts: z.array(text).min(1),
  keywords: z.array(text).max(60),
  resources: z.array(asset).max(300),
  scripts: z.array(asset).max(12),
  digest: checksum,
});
export type Package = z.infer<typeof schema>;
export function validate(raw: unknown): Package {
  const p = schema.parse(raw);
  const { digest: expected, ...fields } = p;
  if (digest(fields) !== expected) throw Error("CATALOG_DIGEST_MISMATCH");
  const paths = new Set<string>();
  for (const a of [...p.resources, ...p.scripts]) {
    if (
      paths.has(a.path.toLowerCase()) ||
      a.sha256 !== hash(a.content) ||
      a.content.includes("\0")
    )
      throw Error("INVALID_RESOURCE");
    paths.add(a.path.toLowerCase());
  }
  if (
    p.kind === "skill" &&
    (!p.resources.some(
      (r) =>
        r.path.endsWith("SKILL.md") &&
        /^---\r?\n[\s\S]*?\bname: .+[\s\S]*?\bdescription: .+[\s\S]*?\r?\n---/.test(
          r.content,
        ),
    ) ||
      p.placement !== "qml")
  )
    throw Error("INVALID_SKILL");
  if (
    p.kind === "script" &&
    (p.scripts.length === 0 ||
      p.runtime !== "node24" ||
      p.scripts.some((s) => !s.path.endsWith(".mjs")) ||
      p.tools.join() !== "script.run")
  )
    throw Error("INVALID_SCRIPT");
  if (p.kind !== "script" && p.scripts.length)
    throw Error("INVALID_SCRIPT_PLACEMENT");
  if ((p.kind === "mcp" || p.kind === "cli") && !p.tools.length)
    throw Error("EMPTY_TOOL_SET");
  if (["script", "cli"].includes(p.kind) && p.placement !== "runner")
    throw Error("INVALID_PLACEMENT");
  if ((p.placement === "runner" || p.kind === "skill") && p.network !== "none")
    throw Error("EXTERNAL_DISABLED");
  return p;
}
export const assetOf = (path: string, content: string) => ({
  path,
  content,
  sha256: hash(content),
});
export const pack = (fields: Omit<Package, "digest">) =>
  validate({ ...fields, digest: digest(fields) });
export const request = z.strictObject({
  package_id: key,
  name: text,
  arguments: z.record(z.string(), z.unknown()),
});
