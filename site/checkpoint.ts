// Offline, isolated restore only. All runner state remains sensitive.
import { DatabaseSync } from "node:sqlite";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  openSync,
  closeSync,
  fsyncSync,
  realpathSync,
  lstatSync,
} from "node:fs";
import { join, resolve } from "node:path";
import {
  randomBytes,
  createCipheriv,
  createDecipheriv,
  hkdfSync,
} from "node:crypto";
import { backup, env, locked } from "../ops/backup.ts";
import { restore } from "../ops/restore.ts";
import { digest } from "../runner/wire.ts";
import assert from "node:assert/strict";

const [mode, folder, site, ...homes] = process.argv.slice(2);
const cfg = env();
assert(!cfg.legacy && /^[0-9a-f]{64}$/i.test(cfg.key));
const path = (name: string) => join(folder, name);
const save = (file: string, data: Buffer | string) =>
  writeFileSync(file, data, { mode: 0o600, flag: "wx", flush: true });
const sync = (dir: string) => {
  const fd = openSync(dir, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
};
function crypt(name: string, input: Buffer, encrypt: boolean) {
  const salt = encrypt ? randomBytes(32) : input.subarray(0, 32);
  const key = Buffer.from(
    hkdfSync(
      "sha256",
      Buffer.from(cfg.key, "hex"),
      salt,
      "voyage-recovery-v1/" + name,
      32,
    ),
  );
  const iv = Buffer.alloc(12);
  if (encrypt) {
    const c = createCipheriv("aes-256-gcm", key, iv);
    return Buffer.concat([salt, c.update(input), c.final(), c.getAuthTag()]);
  }
  const d = createDecipheriv("aes-256-gcm", key, iv);
  d.setAuthTag(input.subarray(-16));
  return Buffer.concat([d.update(input.subarray(32, -16)), d.final()]);
}
const load = (name: string) => crypt(name, readFileSync(path(name)), false);
const store = (name: string, b: Buffer) =>
  save(path(name), crypt(name, b, true));
const checksum = (name: string) => requireHash(readFileSync(path(name)));
import { createHash } from "node:crypto";
const requireHash = (data: Buffer) =>
  createHash("sha256").update(data).digest("hex");
type Pin = { id: string; target: string; workspace: string; seq: number };
function inspect(db: DatabaseSync, bound: string): Pin {
  assert.equal(
    db.prepare("PRAGMA integrity_check").get()?.integrity_check,
    "ok",
  );
  assert.equal(db.prepare("PRAGMA user_version").get()?.user_version, 2);
  const [record, ...extra] = db.prepare("select * from identity").all();
  assert(!extra.length && record.id === bound);
  const [target, workspace] = JSON.parse(String(record.binding));
  for (const artifact of db.prepare("SELECT * FROM artifacts").iterate()) {
    const meta = JSON.parse(String(artifact.meta));
    const bytes = Buffer.from(artifact.bytes as Uint8Array);
    assert(
      meta.id === artifact.id &&
        meta.job_id === artifact.job &&
        meta.target_id === target &&
        meta.workspace_id === workspace &&
        meta.size === bytes.length &&
        meta.digest === "sha256:" + requireHash(bytes),
      "runner artifact content or identity mismatch",
    );
    assert(
      db
        .prepare(
          "SELECT 1 FROM operations WHERE id=? AND job=? AND task=? AND tree=?",
        )
        .get(meta.operation_id, meta.job_id, meta.task_id, meta.worktree_id),
      "runner artifact operation missing",
    );
  }
  const { n, seq } = db
    .prepare("select count(*) n,coalesce(max(seq),0) seq from receipts")
    .get()!;
  assert.equal(n, seq);
  assert.equal(record.ack, seq);
  return { id: bound, target, workspace, seq: Number(seq) };
}
async function reconcile(pins: Pin[], dbs: DatabaseSync[]) {
  await locked(cfg.database, async (c) => {
    const targets = await c.query(
      "select id,workspace,journal,cursor_seq from targets where journal is not null",
    );
    assert.equal(targets.rowCount, pins.length);
    assert.equal(new Set(pins.map((p) => p.target)).size, pins.length);
    for (const [i, p] of pins.entries()) {
      const t = targets.rows.find((t) => t.id === p.target);
      assert(
        t &&
          t.workspace === p.workspace &&
          t.journal === p.id &&
          Number(t.cursor_seq) === p.seq,
      );
      const rows = await c.query(
        "select r.seq,r.operation,r.digest,o.job,o.op from receipts r join operations o on o.id=r.operation where r.target=$1 order by r.seq",
        [t.id],
      );
      assert.equal(rows.rowCount, p.seq);
      const receipt = dbs[i].prepare(
        "select op,state,body from receipts where seq=?",
      );
      for (const r of rows.rows) {
        const local = receipt.get(Number(r.seq))!;
        if (r.job !== null) {
          const operation = dbs[i]
            .prepare(
              "select digest,job,task,tree,tool from operations where id=?",
            )
            .get(r.operation);
          assert(
            operation &&
              operation.job === r.job &&
              operation.task === r.op.task_id &&
              operation.tool === r.op.tool &&
              operation.tree === r.op.worktree_id &&
              r.op.workspace_id === p.workspace &&
              r.op.target_id === p.target &&
              operation.digest === r.op.input_digest &&
              digest(r.op) === operation.digest,
            "runner operation binding mismatch",
          );
        }
        const b = JSON.parse(String(local.body));
        assert(
          local.op === r.operation &&
            digest({ body: [local.op, local.state, b.result, b.error] }) ===
              r.digest,
          "receipt conflict",
        );
      }
    }
  });
}
if (mode === "save") {
  mkdirSync(folder, { mode: 0o700 });
  const dbs: DatabaseSync[] = [];
  try {
    const pins = homes.map((home, i) => {
      const f = resolve(home, "journal.db");
      assert(realpathSync(f) === f && lstatSync(f).nlink === 1);
      const db = new DatabaseSync(f);
      dbs.push(db);
      db.exec("PRAGMA busy_timeout=0; BEGIN IMMEDIATE");
      const pin = inspect(
        db,
        readFileSync(join(home, "journal.bound"), "utf8"),
      );
      // SQLite VACUUM INTO needs an independent reader while the writer lock is retained.
      const reader = new DatabaseSync(f, { readOnly: true });
      try {
        reader.prepare("VACUUM INTO ?").run(join(site, String(i)));
      } finally {
        reader.close();
      }
      store("journal-" + i, readFileSync(join(site, String(i))));
      return pin;
    });
    await reconcile(pins, dbs);
    await backup(path("central"));
    await reconcile(pins, dbs);
    store("metadata", readFileSync(join(site, "site.tar.gz")));
    const files = [
      "central",
      "metadata",
      ...pins.map((_, i) => "journal-" + i),
    ];
    const manifest = { version: 1, pins, digests: files.map(checksum) };
    sync(folder);
    store("COMMITTED", Buffer.from(JSON.stringify(manifest)));
    sync(folder);
    sync(resolve(folder, ".."));
  } finally {
    for (const db of dbs) db.close();
  }
} else {
  assert(mode === "restore");
  const m = JSON.parse(load("COMMITTED").toString());
  assert(m.version === 1 && Array.isArray(m.pins));
  const files = [
    "central",
    "metadata",
    ...m.pins.map((_: unknown, i: number) => "journal-" + i),
  ];
  assert.deepEqual(files.map(checksum), m.digests);
  const dbs: DatabaseSync[] = [];
  try {
    save(join(site, "site.tar.gz"), load("metadata"));
    for (const [i, pin] of m.pins.entries()) {
      const home = join(site, "runner-" + i);
      mkdirSync(home, { mode: 0o700 });
      save(join(home, "journal.db"), load("journal-" + i));
      save(join(home, "journal.bound"), pin.id);
      const db = new DatabaseSync(join(home, "journal.db"), { readOnly: true });
      dbs.push(db);
      assert.deepEqual(inspect(db, pin.id), pin);
      sync(home);
    }
    await restore(path("central"), { ...cfg, hold: true });
    await reconcile(m.pins, dbs);
  } finally {
    for (const db of dbs) db.close();
  }
}
