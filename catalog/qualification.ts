import { z } from "zod";
import { checksum, digest, type Package } from "./schema.ts";

const label = z.string().trim().min(1).max(128);
export const scope = z.strictObject({
  os: z.enum(["linux", "darwin", "win32"]),
  runtime: label,
  tool_version: label,
  profile: label,
  workflow: label,
});
const runs = z.strictObject({
  behavior: checksum,
  canary: checksum,
  effects: checksum,
});
const rawEvidence = z.strictObject({
  runs,
  package_digest: checksum,
  manifest_digest: checksum,
  code_digest: checksum,
  contract_digest: checksum,
  scope,
  evaluator: label,
  evaluator_version: label,
  run_id: label,
  receipt_digest: checksum,
  valid_until: z.iso.datetime(),
  result: z.literal("PASS"),
  canary: z.literal("PASS"),
  effects: z.literal("PASS"),
});
export const evidence = rawEvidence.refine(
  ({ receipt_digest, ...rest }) => receipt_digest === digest(rest),
  "INVALID_RECEIPT_BINDING",
);
export function sealQualification(
  record: Record<string, unknown>,
  receipts: unknown,
) {
  const { receipt_digest, ...rest } = record;
  const body = { ...rest, runs: runs.parse(receipts) };
  return evidence.parse({ ...body, receipt_digest: digest(body) });
}
export type Evidence = z.infer<typeof evidence>;
export type Scope = z.infer<typeof scope>;
export function binding(p: Package, manifest: unknown) {
  return {
    package_digest: p.digest,
    manifest_digest: digest(manifest),
    code_digest: digest([
      p.source,
      p.revision,
      ...p.scripts.map((a) => a.sha256),
      ...p.resources.map((a) => a.sha256),
    ]),
    contract_digest: digest([
      p.placement,
      p.network,
      p.roles,
      p.os,
      p.runtime,
      p.tools,
      p.artifacts,
    ]),
  };
}
export function eligible(
  p: Package,
  manifest: unknown,
  input: unknown,
  target: Scope | undefined,
) {
  const e = evidence.safeParse(input);
  return (
    !!target &&
    e.success &&
    Date.parse(e.data.valid_until) > Date.now() &&
    p.os.includes(target.os) &&
    target.runtime === p.runtime &&
    digest(e.data.scope) === digest(target) &&
    Object.entries(binding(p, manifest)).every(
      ([key, value]) => e.data[key as keyof Evidence] === value,
    )
  );
}
