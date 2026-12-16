import { captureActive } from "./recovery-fixture.ts";
import { digest } from "../runner/wire.ts";
import EmbeddedPostgres from "embedded-postgres";
import { once } from "node:events";
import { createServer } from "node:net";
import { randomBytes } from "node:crypto";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  existsSync,
  appendFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { Catalog } from "../catalog/index.ts";
import { Journal } from "../runner/journal.ts";
import { locked } from "../ops/backup.ts";
import { migrate } from "../ops/migrate.ts";
const s = createServer().listen(0, "127.0.0.1");
await once(s, "listening");
const addr = s.address();
assert(addr && typeof addr !== "string");
s.close();
const temp = mkdtempSync(join(tmpdir(), "offline-"));
const path = (n: string) => join(temp, n);
const password = randomBytes(18).toString("hex");
const database =
  "postgres://postgres:" + password + "@127.0.0.1:" + addr.port + "/";
const pg = new EmbeddedPostgres({
  databaseDir: path("pg"),
  port: addr.port,
  user: "postgres",
  password,
  authMethod: "scram-sha-256",
  autoRehydrateSymlinks: true,
  postgresFlags: ["-c", "unix_socket_directories=", "-h", "127.0.0.1"],
  onLog() {},
  onError() {},
});
const key = randomBytes(32).toString("hex");
function exercise(mode: string, bundle: string, dest: string, ok: boolean) {
  const save = mode === "save";
  const r = spawnSync(
    "python3",
    [
      "-B",
      "site/checkpoint.py",
      mode,
      path(bundle),
      path(dest),
      ...(save ? [path("runner")] : []),
    ],
    {
      env: {
        ...process.env,
        BACKUP_KEY_HEX: key,
        DATABASE_URL: database + (save ? "postgres" : "isolated"),
        TEAM_HOME: path(save ? "team" : dest + "/team"),
      },
      encoding: "utf8",
      timeout: 60000,
    },
  );
  if (ok && r.status !== 0) throw Error(r.stderr);
  assert.equal(r.status === 0, ok);
  assert.equal(
    existsSync(path(save ? bundle + "/COMMITTED" : dest + "/VERIFIED")),
    ok,
  );
}
await pg.initialise();
await pg.start();
try {
  for (const d of ["runner", "repo", "site"]) mkdirSync(path(d));
  writeFileSync(path("site/install.json"), '{"release":"A"}');
  const catalog = new Catalog(path("team/catalog"));
  const journal = new Journal({
    target_id: "alpha",
    workspace_id: "beta",
    profile: "trusted-native",
    root: path("repo"),
    home: path("runner"),
  });
  writeFileSync(path("runner/journal.bound"), journal.journal_id);
  await locked(database + "postgres", async (c) => {
    await migrate(c);
    await c.query("create database isolated");
    await c.query("create database lifecycle");
    await c.query("create database interrupted");
    await c.query("create database restored");
    await c.query(
      "insert into targets(id,workspace,journal) values ('alpha','beta',$1)",
      [journal.journal_id],
    );
  });
  const trial = spawnSync("python3", ["-B", "site/lifecycle.py"], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      DATABASE_URL: database + "lifecycle",
      TEAM_LIFECYCLE_FIXTURE: "1",
    },
  });
  if (trial.status !== 0) throw Error(trial.stderr);
  console.log(trial.stdout.trim());
  const capture = async (name: string) =>
    locked(database + name, async (c) => {
      const hold = await c.query(
        "select 1 from settings where kind='recovery' and id='hold'",
      );
      assert.equal(hold.rowCount, name === "lifecycle" ? 0 : 1);
      return (
        await c.query(
          "select kind,id,data from settings where kind like 'voyage-%' union all select 'runner',id,jsonb_build_object('workspace',workspace,'journal',journal) from targets order by kind,id",
        )
      ).rows;
    });
  const expected = await capture("lifecycle");
  assert.equal(expected.length, 3);
  for (const name of ["interrupted", "restored"])
    assert.deepEqual(await capture(name), expected);
  console.log(
    "Verified persisted SQL recovery hold in both crash and completed restore. Inventory and runner bindings match source.",
  );
  exercise("save", "busy", "site", false);
  journal.db.exec(
    `insert into receipts(op,boot,state,body,time) values('op1','boot','completed','{"result":3}',1);update identity set ack=1`,
  );
  journal.db.close();
  await locked(database + "postgres", async (c) => {
    await c.query("update targets set cursor_seq=2");
  });
  exercise("save", "skew", "site", false);
  await locked(database + "postgres", async (c) => {
    await c.query("update targets set cursor_seq=1");
    await c.query(
      "insert into operations(id,slot,op) values ('op1','s1','{}')",
    );
    await c.query("insert into receipts values ('alpha',1,'op1','wrong')");
  });
  exercise("save", "conflict", "site", false);
  await locked(database + "postgres", async (c) => {
    await c.query("update receipts set digest=$1", [
      digest({ body: ["op1", "completed", 3, undefined] }),
    ]);
  });
  const verifyActive = await captureActive(
    database + "postgres",
    path,
    catalog.active(),
  );
  exercise("save", "ok", "site", true);
  exercise("restore", "skew", "partial", false);
  exercise("restore", "ok", "recovered", true);
  await verifyActive(database + "isolated");
  assert(existsSync(path("recovered/site/RECOVERY_HOLD")));
  assert(existsSync(path("recovered/runner-0/journal.db")));
  exercise("restore", "ok", "occupied", false);
  appendFileSync(path("ok/journal-0"), "corrupt");
  exercise("restore", "ok", "tampered", false);
  console.log(
    "Isolated PostgreSQL + SQLite + site: lock, skew, conflict, incomplete, restore hold, occupied DB, tamper checks passed.",
  );
} finally {
  await pg.stop();
  rmSync(temp, { recursive: true, force: true });
}
