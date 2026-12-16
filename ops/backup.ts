import { Client } from "pg";
import { createCipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { open, readFile, readdir, lstat, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { readFileSync } from "node:fs";

import { status, tables, fingerprint, manifest } from "./migrate.ts";
export { tables, fingerprint };
export const original = [
  "targets",
  "jobs",
  "events",
  "operations",
  "receipts",
  "artifacts",
  "settings",
  "audit",
  "requests",
];
export const schema = readFileSync(
  new URL("../migrations/001.sql", import.meta.url),
  "utf8",
);
export const legacyFingerprint = createHash("sha256")
  .update(schema)
  .digest("hex");
export const legacyFormat = "agent-team.recovery.v1";
export const format = "agent-team.recovery.v2";
export const allowed =
  /^(?:catalog\/(?:active|snap-[a-f0-9]{64}|upload-[a-f0-9]{64}|import-[a-f0-9-]{36})\.json|pi\/[a-f0-9]{64}\/(?:sessions\/[a-zA-Z0-9_.-]+\.jsonl|checkpoint\.json|pages\/[a-f0-9]{64}\.json))$/;
export type Config = {
  database: string;
  home: string;
  key: string;
  legacy?: boolean;
  hold?: boolean;
};
export function env(): Config {
  const { DATABASE_URL, TEAM_HOME, BACKUP_KEY_HEX } = process.env;
  if (!DATABASE_URL || !TEAM_HOME || !BACKUP_KEY_HEX)
    throw Error("DATABASE_URL, TEAM_HOME and BACKUP_KEY_HEX required");
  return {
    database: DATABASE_URL,
    home: resolve(TEAM_HOME),
    key: BACKUP_KEY_HEX,
    legacy: process.argv.includes("--legacy-v1"),
  };
}
export function derive(key: string, salt: string, version = format) {
  if (!/^[a-f0-9]{64}$/i.test(key) || !/^[a-f0-9]{64}$/.test(salt))
    throw Error("Invalid key or salt");
  return Buffer.from(
    hkdfSync(
      "sha256",
      Buffer.from(key, "hex"),
      Buffer.from(salt, "hex"),
      version,
      32,
    ),
  );
}
export function nonce(seq: number) {
  const iv = Buffer.alloc(12);
  iv.writeBigUInt64BE(BigInt(seq), 4);
  return iv;
}
export async function locked<T>(
  database: string,
  fn: (c: Client) => Promise<T>,
) {
  const c = new Client({ connectionString: database });
  await c.connect();
  try {
    if (
      !(await c.query("select pg_try_advisory_lock(84325) as acquired")).rows[0]
        .acquired
    )
      throw Error("Service or maintenance lock active");
    await c.query("SET search_path TO public");
    return await fn(c);
  } finally {
    await c.end();
  }
}
async function* stateFiles(home: string, dir: string): AsyncGenerator<string> {
  const info = await lstat(join(home, dir)).catch((e) => {
    if (dir === "pi" && e.code === "ENOENT") return;
    throw e;
  });
  if (!info) return;
  if (!info.isDirectory()) throw Error("Expected private state directory");
  for (const item of await readdir(join(home, dir), { withFileTypes: true })) {
    if (item.isSymbolicLink()) throw Error("Symlink in state");
    const name = dir + "/" + item.name;
    if (
      item.isDirectory() &&
      /^pi\/[a-f0-9]{64}(?:\/(?:sessions|pages))?$/.test(name)
    )
      yield* stateFiles(home, name);
    if (item.isFile() && allowed.test(name)) yield name;
  }
}
export async function backup(file: string, config = env()) {
  const salt = randomBytes(32).toString("hex");
  const version = config.legacy ? legacyFormat : format;
  const key = derive(config.key, salt, version);
  return locked(config.database, async (c) => {
    await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const state = await status(c, !config.legacy);
    if (
      config.legacy &&
      (state.applied.length ||
        state.found.join() !== [...original].sort().join())
    )
      throw Error("Legacy export requires exact original schema");
    const out = await open(file, "wx", 0o600);
    let seq = 0,
      files = 0,
      rows = 0,
      active = false;
    async function send(obj: unknown) {
      const enc = createCipheriv("aes-256-gcm", key, nonce(seq++));
      const blob = Buffer.concat([
        enc.update(JSON.stringify(obj), "utf8"),
        enc.final(),
        enc.getAuthTag(),
      ]);
      await out.writeFile(blob.toString("base64") + "\n");
    }
    try {
      await out.writeFile(version + " " + salt + "\n");
      await send({
        schema: config.legacy ? legacyFingerprint : fingerprint,
        manifest: config.legacy ? undefined : manifest,
        created: new Date().toISOString(),
      });
      for (const table of config.legacy ? original : tables) {
        // Preserve timestamps, bytea and bigint without converting through JS numbers.
        await c.query(
          "DECLARE export_rows CURSOR FOR SELECT row_to_json(t)::text AS value FROM public." +
            table +
            " t",
        );
        while (true) {
          const batch = await c.query("FETCH 16 FROM export_rows");
          for (const row of batch.rows) {
            await send({ table, value: row.value });
            rows++;
          }
          if (batch.rows.length < 16) break;
        }
        await c.query("CLOSE export_rows");
      }
      for (const dir of ["catalog", "pi"])
        for await (const path of stateFiles(config.home, dir)) {
          if (path === "catalog/active.json") active = true;
          await send({
            path,
            data: (await readFile(join(config.home, path))).toString("base64"),
          });
          files++;
        }
      if (!active) throw Error("No active catalog");
      await send({ end: true, files, rows });
      await out.sync();
      await c.query("COMMIT");
      return { files, rows };
    } catch (error) {
      await out.close();
      await unlink(file);
      throw error;
    } finally {
      await out.close();
    }
  });
}
if (import.meta.main) {
  try {
    console.log(await backup(process.argv[2]));
  } catch {
    console.error(
      "Backup failed. Verify maintenance lock, source, new filename and secret configuration.",
    );
    process.exitCode = 1;
  }
}
