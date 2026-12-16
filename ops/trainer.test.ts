import { createServer as http } from "node:http";
import { migrate } from "./migrate.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { once } from "node:events";
import EmbeddedPostgres from "embedded-postgres";

test("Training protocol SYNTHETIC_DEMO consent, late receipts, admission, cancellation and revocation", async (t) => {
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
  process.env.DATABASE_URL =
    "postgres://postgres:" + password + "@127.0.0.1:" + port + "/postgres";
  process.env.TEAM_RELEASE_SCOPE = "full";
  process.env.TRAINING_ENABLED = "0";
  process.env.TRAINING_TOKEN = randomBytes(24).toString("hex");
  const { tx, pool } = await import("../control/store.ts");
  // Await physical disconnect before stopping the temporary cluster. A pool
  // may finish releasing a client before its socket has finished closing.
  const disconnected: Promise<void>[] = [];
  pool.on("connect", c => disconnected.push(new Promise<void>(done => c.once("end", done))));
  const { trainerTick, lab } = await import("../control/lab.ts");
  let response: any = {};
  const caps = {
    backend_sha256: "1".repeat(64),
    base_sha256: "2".repeat(64),
    profile_sha256: "3".repeat(64),
    objective: "receipt-classifier-v1",
    checkpoint: true,
    resume: true,
    cancel_tree: true,
    isolated: true,
    requires_tokens: false,
    output: "candidate",
  };
  const candidate = {
    checkpoint_sha256: "e".repeat(64),
    binding: "",
    candidate_sha256: "f".repeat(64),
    kind: "receipt-classifier-v1",
  };
  const { sha } = await import("../control/workflow.ts");
  const calls: any[] = [];
  const peer = http(async (req, res) => {
    let body = "";
    for await (const b of req) body += b;
    if (req.url === "/capabilities") return res.end(JSON.stringify(caps));
    if (req.url?.endsWith("/candidate"))
      return res.end(JSON.stringify(candidate));
    calls.push({
      method: req.method,
      id: req.headers["idempotency-key"],
      url: req.url,
      auth:
        req.headers.authorization === "Bearer " + process.env.TRAINING_TOKEN,
      body: body && JSON.parse(body),
    });
    if (!response) return req.socket.destroy();
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify(response));
  }).listen(0, "127.0.0.1");
  await once(peer, "listening");
  try {
    const a = peer.address();
    assert.ok(a && typeof a !== "string");
    process.env.TRAINING_URL = "http://127.0.0.1:" + a.port;
    const c = await pool.connect();
    try {
      await migrate(c);
      await c.query("insert into targets(id,workspace) values('target','w')");
      await c.query(
        "insert into jobs(id,target,workspace,state,revision,data) values('job','target','w','completed',1,$1)",
        [
          {
            job_id: "job",
            catalog_digest: "cat",
            model_policy_snapshot_id: "pol",
            workspace_id: "w",
            target_id: "target",
            model_policy_id: "local-only",
            mode: "SYNTHETIC_DEMO",
          },
        ],
      );
      await c.query(
        "insert into operations(id,job,slot,op,outcome) values('op','job','one',$1,'completed')",
        [{ tool: "git.status" }],
      );
      await c.query("insert into receipts values('target',1,'op','digest')");
    } finally {
      c.release();
    }
    const mutate = (
      kind: string,
      action: string,
      data: any = {},
      record?: any,
    ) =>
      tx((c) =>
        lab(
          c,
          {
            project_id: "w",
            kind,
            action,
            data,
            id: record?.id,
            revision: record?.revision,
          },
          false,
          new URLSearchParams(),
        ),
      );
    const read = async (id: string) =>
      (await pool.query("select * from lab where id=$1", [id])).rows[0];
    await assert.rejects(
      mutate("export", "create", { job_id: "job" }),
      /CONSENT_REQUIRED/,
    );
    const ex = await mutate("export", "create", {
      job_id: "job",
      consent: true,
    });
    const draft = () => mutate("training", "create", { export_id: ex.id });
    const train = await draft();
    await assert.rejects(
      mutate("training", "start", {}, train),
      /TRAINING_DISABLED/,
    );
    process.env.TRAINING_ENABLED = "1";
    delete process.env.TRAINING_GRANT_FILE;
    await assert.rejects(
      mutate("training", "start", {}, train),
      /MISSING_GRANT/,
    );
    process.env.TRAINING_GRANT_FILE = join(root, "grant.json");
    const grant = {
      grant_id: "test",
      experiment_id: "demo",
      project_id: "w",
      export_digest: ex.digest,
      backend_sha256: caps.backend_sha256,
      base_sha256: caps.base_sha256,
      profile_sha256: caps.profile_sha256,
      objective: caps.objective,
      max_steps: 3,
      max_seconds: 300,
      expires: Date.now() + 300000,
      qualified: true,
      destination: "isolated-candidates",
    };
    const proof = {
      grant,
      observed_at: Date.now(),
      qa_ok: true,
      coding_reserved: true,
      drain: false,
      allocated: true,
    };
    await writeFile(
      process.env.TRAINING_GRANT_FILE,
      JSON.stringify({ ...proof, qa_ok: false }),
    );
    await assert.rejects(
      mutate("training", "start", {}, train),
      /COMPUTE_DENIED/,
    );
    await writeFile(process.env.TRAINING_GRANT_FILE, JSON.stringify(proof));
    const unsupported = await draft();
    await mutate("training", "start", {}, unsupported);
    caps.requires_tokens = true;
    await trainerTick();
    assert.equal((await read(unsupported.id)).state, "failed");
    assert.equal(calls.length, 0);
    caps.requires_tokens = false;
    const started = await mutate("training", "start", {}, train);
    const binding = started.data.binding;
    candidate.binding = binding;
    response = null;
    await trainerTick();
    assert.equal((await read(train.id)).state, "unknown");
    assert.deepEqual(calls[0], {
      method: "POST",
      id: train.id,
      url: "/runs/" + train.id,
      auth: true,
      body: {
        id: train.id,
        binding,
        grant,
        digest: ex.digest,
        manifest: ex.data,
      },
    });
    response = {
      id: train.id,
      binding,
      released: true,
      steps: 1,
      digest: ex.digest,
      state: "completed",
      compute_admitted: false,
    };
    await trainerTick();
    assert.equal((await read(train.id)).state, "unknown");
    response.compute_admitted = true;
    await trainerTick();
    assert.equal((await read(train.id)).state, "unknown");
    response.checkpoint_sha256 = candidate.checkpoint_sha256;
    response.artifact_sha256 = "a".repeat(64);
    await trainerTick();
    assert.equal((await read(train.id)).state, "unknown");
    response.artifact_sha256 = sha(candidate);
    await trainerTick();
    assert.equal((await read(train.id)).state, "completed");
    assert.deepEqual(
      calls.map((v) => v.method),
      ["POST", "GET", "GET", "GET", "GET"],
    );
    const second = await draft();
    const started2 = await mutate("training", "start", {}, second);
    response = {
      id: second.id,
      binding: started2.data.binding,
      steps: 1,
      released: false,
      digest: ex.digest,
      state: "running",
      compute_admitted: true,
    };
    await trainerTick();
    await mutate("training", "checkpoint", {}, await read(second.id));
    Object.assign(response, {
      state: "paused",
      released: true,
      checkpoint_sha256: candidate.checkpoint_sha256,
    });
    await trainerTick();
    assert.match(calls.at(-1).url, /checkpoint$/);
    assert.equal((await read(second.id)).state, "paused");
    await mutate("training", "resume", {}, await read(second.id));
    Object.assign(response, { state: "running", released: false });
    await trainerTick();
    assert.match(calls.at(-1).url, /resume$/);
    assert.equal(
      calls.at(-1).body.checkpoint_sha256,
      candidate.checkpoint_sha256,
    );
    assert.equal((await read(second.id)).state, "running");
    await mutate("export", "revoke", {}, ex);
    response.released = true;
    response.state = "cancelled";
    await trainerTick();
    assert.equal(calls.at(-1).method, "DELETE");
    assert.equal((await read(second.id)).state, "cancelled");
    await assert.rejects(draft(), /EXPORT_REVOKED/);
  } finally {
    peer.close();
    peer.closeAllConnections();
    await pool.end();
    await Promise.all(disconnected);
    await pg.stop();
  }
});
