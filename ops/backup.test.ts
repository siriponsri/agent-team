import { migrate, status } from "./migrate.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { once } from "node:events";
import EmbeddedPostgres from "embedded-postgres";
import { Catalog } from "../catalog/index.ts";
import { serve } from "../pi/loopback.ts";
import { runPi, inspectPi } from "../pi/index.ts";
import { backup, schema } from "./backup.ts";
import { checkRestored } from "./restore-check.ts";
import { restore } from "./restore.ts";

test("G04 offline PostgreSQL recovery with actual Pi transcript, catalog, event and evidence", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "team-backup-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const tmp = createServer().listen(0, "127.0.0.1");
  await once(tmp, "listening");
  const ad = tmp.address();
  assert.ok(ad && typeof ad !== "string");
  const port = ad.port;
  tmp.close();
  await once(tmp, "close");
  const password = randomBytes(24).toString("hex");
  const pg = new EmbeddedPostgres({
    databaseDir: join(root, "db"),
    user: "postgres",
    password,
    port,
    autoRehydrateSymlinks: true,
    authMethod: "scram-sha-256",
    postgresFlags: ["-c", "unix_socket_directories=", "-h", "127.0.0.1"],
    onLog(m) {
      if (m.includes("FATAL")) console.error(m);
    },
    onError() {},
  });
  await pg.initialise();
  await pg.start();
  try {
    const home = join(root, "source");
    const catalog = new Catalog(join(home, "catalog"));
    const loop = await serve();
    const o = {
      session_id: "job1",
      role: "planner",
      goal: "check",
      instructions: "secret-sentinel",
      signal: new AbortController().signal,
      model: "synthetic",
      baseURL: loop.baseURL,
      dir: join(home, "pi"),
      async emit() {},
      async dispatch() {
        return { ok: true };
      },
    };
    try {
      await runPi(o);
    } finally {
      loop.close();
    }
    const first = await inspectPi(o);
    assert.ok(first.pi_session_id);
    await pg.createDatabase("recovered");
    const database =
      "postgres://postgres:" + password + "@127.0.0.1:" + port + "/";
    const src = {
      home,
      database: database + "postgres",
      key: randomBytes(32).toString("hex"),
    };
    const dest = {
      home: join(root, "dest"),
      database: database + "recovered",
      key: src.key,
    };
    const file = join(root, "data.enc");
    const c = pg.getPgClient("postgres", "127.0.0.1");
    await c.connect();
    try {
      await c.query(schema);
      await c.query(
        "insert into targets(id,workspace,generation) values('t','w',9007199254740993)",
      );
      await c.query(
        "insert into jobs(id,target,workspace,state,revision,seq,data) values('j','t','w','completed',1,1,$1)",
        [
          {
            catalog_digest: catalog.active(),
            tasks: [
              {
                role: o.role,
                session_id: o.session_id,
                pi_session_id: first.pi_session_id,
              },
            ],
          },
        ],
      );
      await c.query("insert into events values('j',1,$1)", [
        { name: "secret-sentinel" },
      ]);
      await c.query(
        "insert into artifacts values('a','j',jsonb_build_object('sha256',encode(sha256($1::bytea),'hex'),'size',3),$1)",
        [Buffer.from([0, 255, 34])],
      );
      await c.query("select pg_advisory_lock(84325)");
      await assert.rejects(backup(file, src), /lock active/);
      await c.query("select pg_advisory_unlock(84325)");
      await c.query("insert into operations(id,job,slot,op,outcome,result) values('old','j','first',$1,'completed',$2)",[{tool:'workspace_read',path:'ชื่อ.txt'},{exit:0}])
      await c.query("insert into receipts values('t',1,'old',$1)",['a'.repeat(64)])
      const legacyState="select j.data,o.op,o.result,r.digest from jobs j join operations o on j.id=o.job join receipts r on r.operation=o.id where j.id='j'"
      const original=(await c.query(legacyState)).rows
      assert.equal(original.length,1)
      assert.equal(original[0].data.model_policy_snapshot_id,undefined)
      await pg.createDatabase("oldrestore");
      const legacy = {
        ...dest,
        home: join(root, "legacy"),
        database: database + "oldrestore",
        legacy: true,
      };
      await backup(file + ".v1", { ...src, legacy: true });
      await assert.rejects(restore(file + ".v1", dest), /Wrong format/);
      await restore(file + ".v1", legacy);
      const old=pg.getPgClient("oldrestore","127.0.0.1")
      await old.connect()
      try{
        assert.deepEqual((await old.query(legacyState)).rows,original)
        await migrate(old)
        assert.deepEqual((await old.query(legacyState)).rows,original)
        console.log('K01 legacy job, operation and receipt restored then migrated without fabricated pins')
      }finally{await old.end()}
      await c.query("BEGIN");
      await migrate(c, true);
      await c.query("ROLLBACK");
      assert.equal((await status(c)).applied.length, 0);
      const firstRun = await migrate(c);
      assert.deepEqual(await migrate(c), firstRun);
      await c.query("BEGIN");
      await c.query("update team_migrations set digest='tampered'");
      await assert.rejects(migrate(c, true), /changed migration/);
      await c.query("ROLLBACK");
      await c.query(
        "INSERT INTO lab VALUES('w','release','release',1,'active','rev','{}',now())",
      );
      await c.query(
        "INSERT INTO lab_events(project_id,entity,revision,action,state,digest,snapshot) VALUES('w','release',1,'publish','active','rev','{}')",
      );
      await c.query(
        "INSERT INTO lab VALUES('w','exp','experiment',1,'ready','e','{}',now())",
      );
      await c.query(
        "INSERT INTO lab_events(project_id,entity,revision,action,state,digest,snapshot) VALUES('w','exp',1,'create','ready','e','{}')",
      );
      await c.query("INSERT INTO lab_oracle VALUES('exp','opaque',NULL)");
      await c.query(
        "INSERT INTO jobs(id,target,workspace,state,revision,data) VALUES('active','t','w','reconciling',1,$1)",
        [
          {
            catalog_digest: catalog.active(),
            snapshot: { release: "release", manifest: "rev", refs: [] },
          },
        ],
      );
    } finally {
      await c.end();
    }
    const counts = await backup(file, src);
    assert.equal(counts.rows, 12);
    const bytes = await readFile(file);
    assert.ok(!bytes.includes("secret-sentinel"));
    await writeFile(
      file + ".cut",
      bytes.subarray(0, bytes.lastIndexOf(10, bytes.length - 2)),
    );
    await assert.rejects(restore(file + ".cut", dest), /Incomplete/);
    await assert.rejects(
      restore(file, { ...dest, key: randomBytes(32).toString("hex") }),
    );
    assert.deepEqual(await restore(file, dest), counts);
    await assert.rejects(restore(file, dest), /Empty destination/);
    assert.equal(
      new Catalog(join(dest.home, "catalog")).active(),
      catalog.active(),
    );
    assert.deepEqual(
      await inspectPi({ ...o, dir: join(dest.home, "pi") }),
      first,
    );
    const d = pg.getPgClient("recovered", "127.0.0.1");
    await d.connect();
    try {
      assert.equal(
        (
          await d.query(
            "select count(*) n from settings where kind='recovery' and id='hold'",
          )
        ).rows[0].n,
        "1",
      );
      await d.query("BEGIN");
      await d.query(
        "update jobs set data=jsonb_set(data,'{snapshot,manifest}','null') where id='active'",
      );
      await assert.rejects(
        checkRestored(d as any, dest.home),
        /reference mismatch/,
      );
      await d.query("ROLLBACK");
      assert.equal(
        (await d.query("select digest from lab where kind='release'")).rows[0]
          .digest,
        "rev",
      );
      assert.equal(
        (await d.query("select nextval('lab_events_seq_seq') AS n")).rows[0].n,
        "3",
      );
      assert.equal(
        (await d.query("select generation from targets")).rows[0].generation,
        "9007199254740993",
      );
      assert.equal(
        (await d.query("select data from events")).rows[0].data.name,
        "secret-sentinel",
      );
      assert.equal(
        (await d.query("select data from jobs")).rows[0].data.catalog_digest,
        catalog.active(),
      );
      assert.deepEqual(
        (await d.query("select content from artifacts")).rows[0].content,
        Buffer.from([0, 255, 34]),
      );
    } finally {
      await d.end();
    }
  } finally {
    await pg.stop();
  }
});
