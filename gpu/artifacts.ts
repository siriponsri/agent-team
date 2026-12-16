import { inspectFirstShard } from "./gguf.ts";
import { createReadStream, readFileSync, lstatSync } from "node:fs";
import { join, dirname } from "node:path";

import { createHash } from "node:crypto";
import { check, hex } from "./schedule.ts";
type FilePin = { path: string; sha256: string; bytes: number; vision: boolean };
type Pin = {
  id: string;
  repo: string;
  revision: string;
  files: FilePin[];
  license: string;
};
export const registry: Pin[] = JSON.parse(
  readFileSync(new URL("./models.lock.json", import.meta.url), "utf8"),
);
export function select(id: string, vision: boolean) {
  const row = registry.find((r) => r.id === id);
  check(
    row && (!vision || row.files.some((f) => f.vision)),
    "candidate or projector unavailable",
  );
  const files = row.files.filter((f) => !f.vision || vision);
  return {
    row,
    files,
    manifest: hex(JSON.stringify({ row, vision })),
    directory: join(
      "/data/agent-team/models/objects",
      hex(JSON.stringify({ row, vision })),
    ),
  };
}
export async function verify(path: string, f: FilePin) {
  const stats = lstatSync(path);
  check(stats.isFile() && stats.size === f.bytes, "artifact size");
  const sum = createHash("sha256");
  for await (const buf of createReadStream(path)) sum.update(buf);
  check(sum.digest("hex") === f.sha256, "artifact SHA256");
}
if (import.meta.main) {
  const [cmd, id] = process.argv.slice(2);
  check(
    id && cmd && ["show", "verify"].includes(cmd),
    "usage: node gpu/artifacts.ts show|verify MODEL [--vision]",
  );
  const record = select(id, process.argv.includes("--vision"));
  const { row, files, directory } = record;
  console.log(JSON.stringify(record, null, 2));
  for (const f of files) {
    const path = join(directory, f.path);
    if (cmd === "verify") await verify(path, f);
  }
  if (cmd === "verify")
    console.log(
      JSON.stringify({
        architecture: inspectFirstShard(
          join(directory, files.find((f) => !f.vision)!.path),
        ),
      }),
    );
}
