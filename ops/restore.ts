import { createDecipheriv } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import {
  allowed,
  derive,
  env,
  fingerprint,
  format,
  locked,
  nonce,
  legacyFormat,
  legacyFingerprint,
  tables,
  original,
} from "./backup.ts";
import { migrate, manifest } from "./migrate.ts";
import { checkRestored } from "./restore-check.ts";

export async function restore(file: string, config = env()) {
  return locked(config.database, async (c) => {
    if (
      (
        await c.query(
          "SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace LIMIT 1",
        )
      ).rowCount
    )
      throw Error("Empty destination database required");
    await mkdir(config.home, { mode: 0o700 });
    let committing = false;
    try {
      await c.query("BEGIN");
      await migrate(c, true);
      const version = config.legacy ? legacyFormat : format;
      let key: ReturnType<typeof derive> | undefined;
      let seq = 0,
        files = 0,
        rows = 0,
        ended = false,
        active = false;
      const stream = createReadStream(file);
      try {
        for await (const line of createInterface({
          input: stream,
          crlfDelay: Infinity,
        })) {
          if (!key) {
            if (!line.startsWith(version + " ")) throw Error("Wrong format");
            key = derive(config.key, line.slice(version.length + 1), version);
            continue;
          }
          if (ended || !line) throw Error("Unexpected record");
          const bytes = Buffer.from(line, "base64");
          const dec = createDecipheriv("aes-256-gcm", key, nonce(seq++));
          dec.setAuthTag(bytes.subarray(-16));
          const record = JSON.parse(
            Buffer.concat([
              dec.update(bytes.subarray(0, -16)),
              dec.final(),
            ]).toString(),
          );
          if (
            seq === 1 &&
            (config.legacy
              ? record.schema === legacyFingerprint
              : record.schema === fingerprint &&
                JSON.stringify(record.manifest) === JSON.stringify(manifest))
          )
            continue;
          if (seq === 1) throw Error("Restore with matching source migration");
          if ((config.legacy ? original : tables).includes(record.table)) {
            await c.query(
              "INSERT INTO public." +
                record.table +
                " SELECT * FROM json_populate_record(NULL::public." +
                record.table +
                ",$1)",
              [record.value],
            );
            rows++;
          } else if (
            typeof record.path === "string" &&
            allowed.test(record.path)
          ) {
            const path = join(config.home, record.path);
            await mkdir(dirname(path), { recursive: true, mode: 0o700 });
            await writeFile(path, Buffer.from(record.data, "base64"), {
              flag: "wx",
              mode: 0o600,
              flush: true,
            });
            if (record.path === "catalog/active.json") active = true;
            files++;
          } else if (
            record.end === true &&
            record.files === files &&
            record.rows === rows
          )
            ended = true;
          else throw Error("Corrupt backup record");
        }
      } finally {
        stream.destroy();
      }
      if (!ended || !active) throw Error("Incomplete backup");
      await c.query(
        "SELECT setval(pg_get_serial_sequence('lab_events','seq'),COALESCE(MAX(seq),1),COUNT(*)>0) FROM lab_events",
      );
      const verified = await checkRestored(c, config.home);
      if (config.hold || verified.unresolved_operations || verified.unresolved_jobs || verified.unresolved_training)
        await c.query(
          "INSERT INTO settings VALUES ('recovery','hold','{}') ON CONFLICT DO NOTHING",
        );
      committing = true;
      await c.query("COMMIT");
      return { files, rows };
    } catch (error) {
      // On ambiguous COMMIT, preserve both sides for offline operator inspection.
      if (!committing) await rm(config.home, { recursive: true, force: true });
      throw error;
    }
  });
}
if (import.meta.main) {
  try {
    console.log(await restore(process.argv[2]));
  } catch {
    console.error(
      "Restore failed. Do not cut over. Verify key, schema, backup and fresh destinations.",
    );
    process.exitCode = 1;
  }
}
