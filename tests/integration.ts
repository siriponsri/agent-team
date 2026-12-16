import { Client as SampleClient } from "pg";
import { voyageFlow } from "./voyage.ts";
import { journey } from "./lab.ts";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import EmbeddedPostgres from "embedded-postgres";
import { serve } from "../pi/loopback.ts";
import { runWeb } from "../web/e2e.ts";
async function port() {
  const s = createServer().listen(0, "127.0.0.1");
  await once(s, "listening");
  const a = s.address();
  assert(a && typeof a !== "string");
  s.close();
  await once(s, "close");
  return a.port;
}
const root = mkdtempSync(join(tmpdir(), "team-")),
  repo = join(root, "project ข้อมูล"),
  pgPort = await port(),
  webPort = await port(),
  password = randomBytes(20).toString("hex");
const pg = new EmbeddedPostgres({
  databaseDir: join(root, "pg"),
  port: pgPort,
  user: "postgres",
  password,
  authMethod: "scram-sha-256",
  autoRehydrateSymlinks: true,
  postgresFlags: ["-c", "unix_socket_directories=", "-h", "127.0.0.1"],
  onLog() {},
  onError() {},
});
const token = randomBytes(32).toString("hex"),
  url = "http://127.0.0.1:" + webPort,
  base = url + "/api/v1/";
const env = {
  ...process.env,
  PORT: String(webPort),
  HOST: "127.0.0.1",
  TEAM_URL: url,
  TEAM_MODE: "fixture",
  OWNER_TOKEN: token,
  TEAM_JOB_TOKEN: randomBytes(32).toString("hex"),
  TEAM_HOME: join(root, "team"),
  DATABASE_URL:
    "postgres://postgres:" + password + "@127.0.0.1:" + pgPort + "/postgres",
  PUBLIC_ORIGIN: "",
  TEST_ARGV: '["node","--test"]',
};
const children: ChildProcess[] = [];
function start(file: string, vars: any) {
  const p = spawn(process.execPath, [file], { env: vars, stdio: "inherit" });
  children.push(p);
  return p;
}
async function stop(p: ChildProcess) {
  if (p.exitCode === null && !p.signalCode) {
    p.kill();
    await once(p, "exit");
  }
}
async function api(
  path: string,
  b?: any,
  key: string = randomUUID(),
  status = 200,
  method = b ? "POST" : "GET",
) {
  const r = await fetch(base + path, {
    method,
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
      "idempotency-key": key,
    },
    body: b ? JSON.stringify(b) : undefined,
  });
  const text = await r.text();
  assert.equal(r.status, status, path + " " + text.slice(0, 250));
  return JSON.parse(text);
}
async function until(f: () => Promise<any>, limit = 30000) {
  const start = Date.now();
  do {
    try {
      const v = await f();
      if (v) return v;
    } catch (e) {
      if (!(e instanceof TypeError)) throw e;
    }
    await sleep(120);
  } while (Date.now() - start < limit);
  throw Error("timeout " + f.toString().slice(0, 150));
}
const ready = () => until(() => api("health/ready"));
const done = (path: string) =>
  until(async () => {
    const j = await api(path);
    if (j.state === "awaiting_decision")
      throw Error(JSON.stringify(j.decisions));
    return j.state === "completed" ? j : null;
  }, 45000);
const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args]);
const expected = ["RUNNER_SENTINEL", "Match each requirement to a diff"];
const loop = await serve(expected, false, true),
  full = await serve(expected, true);
const web = process.argv.includes("--web");
await pg.initialise();
await pg.start();
try {
  execFileSync("git", ["init", "-q", repo]);
  writeFileSync(join(repo, "AGENTS.md"), "RUNNER_SENTINEL TODO");
  writeFileSync(
    join(repo, "initial.test.mjs"),
    "await new Promise(resolve=>setTimeout(resolve,2100))",
  );
  git("add", ".");
  git(
    "-c",
    "user.name=Demo",
    "-c",
    "user.email=example@example.invalid",
    "commit",
    "-qm",
    "seed",
  );
  let control = start("control/server.ts", env);
  await ready();
  assert.equal((await fetch(base + "jobs")).status, 401);
  const { secret, target_id, workspace_id } = await api(
    "runner-enrollments",
    {},
  );
  const runnerEnv = {
    PATH: process.env.PATH,
    HOME: root,
    TEAM_URL: url,
    RUNNER_ROOT: repo,
    RUNNER_HOME: join(root, "runner"),
    ENROLLMENT_SECRET: secret,
    RUNNER_PROFILE: "trusted-native",
    SystemRoot: process.env.SystemRoot,
  };
  let runner = start("runner/index.ts", runnerEnv);
  const online = () =>
    until(async () => (await api("targets/" + target_id)).online);
  await online();
  if (process.env.TEAM_CODING_PROBE==="1") {
    assert.equal((await api("capabilities")).releaseScope,"coding")
    for(const kind of ["training","research","candidate","release","export","experiment"])
      await api("lab",{kind,project_id:workspace_id,action:"create"},randomUUID(),403)
    for(const rejected of [{model_policy_id:"approved-external"},{canary_id:"prevented"}])
      await api("jobs",{target_id,workspace_id,goal:"SYNTHETIC_DEMO",...rejected},randomUUID(),403)
    assert.equal((await api("jobs")).items.length,0)
    console.log("PASS coding scope isolation, research and external denied before dispatch")
  }
  if(process.argv.includes("--schema-revision")){
    await stop(control)
    await contractProbe({workspace_id,target_id,preset_id:"full-stack-feature"},online)
  }else if (web) {
    const deniedLive = await fetch(base + "voyage/live", {
      headers: { authorization: "Bearer " + env.TEAM_JOB_TOKEN },
    });
    assert.equal(deniedLive.status, 403);
    await runWeb(url, token, workspace_id, target_id, async (id) => {
      // Never inject history into an operator DB. This client points to the disposable cluster above.
      const db = new SampleClient({ connectionString: env.DATABASE_URL });
      await db.connect();
      try {
        const {
          rows: [{ data }],
        } = await db.query(
          "select data from settings where kind='voyage-host' and id=$1",
          [id],
        );
        assert.equal(data.name, "SYNTHETIC_DEMO");
        const history = Array.from({ length: 60 }, (_, i) => {
          const util = Math.round(
            40 + 12 * Math.sin(i / 5) + i / 4 + 6 * Math.sin(i * 4.4),
          );
          return {
            at: new Date(
              Date.parse(data.lastSeen) - (59 - i) * 15000,
            ).toISOString(),
            cpu: Math.round(28 + 9 * Math.sin(i / 3) + 5 * Math.sin(i * 1.7)),
            gpus: [-12, 10, 2].map((delta, k) => ({
              name: "Demo GPU",
              uuid: "fixture-" + k,
              util: util + delta,
              vram: 4900 + delta * 100,
              vramTotal: 8192,
              temp: 60 + delta / 2,
              watts: 95 + delta,
            })),
          };
        });
        data.history = history;
        Object.assign(data.sample, history.at(-1));
        await db.query(
          "update settings set data=$1 where kind='voyage-host' and id=$2",
          [data, id],
        );
      } finally {
        await db.end();
      }
    });
  } else {
    await voyageFlow(api, base);
    await api("runner-enrollments/redeem", { secret }, randomUUID(), 403);
    const payload = {
      target_id,
      workspace_id,
      preset_id: "full-stack-feature",
      goal: "SYNTHETIC_DEMO feature",
    };
    await api(
      "jobs",
      { ...payload, model_policy_id: "external" },
      randomUUID(),
      process.env.TEAM_RELEASE_SCOPE === "coding" ? 403 : 400,
    );
    await api("jobs", { ...payload, workspace_id: "other" }, randomUUID(), 409);
    await api(
      "jobs",
      { ...payload, model_policy_id: "approved-external" },
      randomUUID(),
      403,
    );
    const key = randomUUID();
    const [j, other] = await Promise.all([
      api("jobs", payload, key, 202),
      api("jobs", payload, key, 202),
    ]);
    assert.equal(j.job_id, other.job_id);
    await api("jobs", { ...payload, goal: "conflict" }, key, 409);
    const path = "jobs/" + j.job_id;
    await api(path + "/messages", { content: "keep the interface" });
    const catalog = (await api("catalog/snapshots")).items.find(
      (v: any) => v.active,
    );
    const selected = catalog.packages
      .filter((x: any) => x.enabled)
      .map((x: any) => x.id);
    const change = "admin/catalog/snapshots/" + catalog.digest + "/activate";
    await api(change, {
      expected_revision: catalog.revision,
      selected_package_ids: ["team-core"],
    });
    assert.equal((await api(path)).catalog_digest, catalog.digest);
    await api(change, {
      expected_revision: catalog.revision + 1,
      selected_package_ids: selected,
    });
    const mapped=await api(path+"/a2a")
    assert.equal(mapped.id,j.job_id)
    assert.equal(mapped.contextId,j.session_id)
    const replay=await api(path+"/ag-ui?after_seq=0&limit=1")
    assert.equal(replay.runId,j.job_id);assert.equal(replay.cursor,1)
    const tailView=await api(path+"/ag-ui?after_seq=1")
    assert(tailView.events.every((x:any)=>!x.value||x.value.seq>1))
    console.log("PASS private A2A projection and AG-UI cursor replay")
    const ops = async () => (await api(path + "/operations")).items;
    await until(async () =>
      (await ops()).some(
        (o: any) => o.tool === "terminal.start" && o.state === "completed",
      ),
    );
    await stop(control);
    control = start("control/server.ts", env);
    await ready();
    await online();
    const final = await done(path);
    assert.equal(final.session_id, j.session_id);
    assert.equal(final.verification.result, "PASS");
    assert.equal(
      (await ops()).filter((o: any) => o.tool === "terminal.start").length,
      1,
    );
    assert.equal(final.catalog_digest, catalog.digest);
    assert.equal(final.instructions, "RUNNER_SENTINEL TODO");
    assert(final.artifacts.some((a: any) => a.name === "report.json"));
    const ev = (await api(path + "/events?format=json&limit=500")).items;
    assert.deepEqual(
      ev.map((e: any) => e.seq),
      Array.from({ length: final.latest_event_seq }, (_, n) => n + 1),
    );
    const sse = await fetch(base + path + "/events", {
      headers: { authorization: "Bearer " + token, "Last-Event-ID": "1" },
    });
    const reader = sse.body!.getReader();
    assert.match(
      new TextDecoder().decode((await reader.read()).value),
      /^id: 2\n/,
    );
    await reader.cancel();
    console.log(
      "PASS real PostgreSQL + SQLite WS, concurrent idempotency, Unicode, isolated FE/BE, integration, combined tests, control restart, one command, SSE replay",
      ev.length,
    );
    const cli = JSON.parse(
      execFileSync(process.execPath, ["clients/cli.ts", "show", j.job_id], {
        env,
      }).toString(),
    );
    assert.equal(cli.session_id, j.session_id);
    execFileSync(process.execPath, ["clients/probe.ts", j.job_id], {
      env,
      stdio: "inherit",
    });
    const scopedHeaders = { authorization: "Bearer " + env.TEAM_JOB_TOKEN };
    assert.equal(
      (await fetch(base + "admin/model-aliases", { headers: scopedHeaders }))
        .status,
      403,
    );
    assert.equal(
      (await fetch(base + path, { headers: scopedHeaders })).status,
      200,
    );
    const conflict = await api("jobs", payload, randomUUID(), 202);
    const conflictPath = "jobs/" + conflict.job_id;
    const decision = await until(
      async () => (await api(conflictPath)).decisions[0],
    );
    const resolve = () =>
      fetch(base + conflictPath + "/decisions/" + decision.decision_id, {
        method: "POST",
        headers: {
          ...scopedHeaders,
          "content-type": "application/json",
          "idempotency-key": randomUUID(),
        },
        body: JSON.stringify({
          action: "cancel",
          expected_revision: decision.revision,
        }),
      });
    const replies = await Promise.all([resolve(), resolve()]);
    assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409]);
    await until(async () => (await api(conflictPath)).state === "cancelled");
    assert.equal(
      (
        await fetch(base + "lab?project_id=" + workspace_id, {
          headers: scopedHeaders,
        })
      ).status,
      403,
    );
    const longText = "ไทย-fixture\n".repeat(12000) + "END_OF_LARGE_DIFF";
    writeFileSync(join(repo, "long.txt"), longText);
    const human = await api(
      "jobs",
      {
        ...payload,
        preset_id: "review",
        acceptance: ["Owner checks final marker"],
      },
      randomUUID(),
      202,
    );
    const hp = "jobs/" + human.job_id;
    const blocked = await until(async () => {
      const v = await api(hp);
      return v.state === "awaiting_decision" ? v : null;
    });
    assert.equal(
      blocked.verdict?.result,
      "BLOCKED",
      JSON.stringify(blocked.decisions),
    );
    const diff = blocked.artifacts.find(
      (x: any) => x.name === "changes-0.diff",
    );
    const raw = await fetch(
      base + "artifacts/" + diff.artifact_id + "/content",
      { headers: { authorization: "Bearer " + token } },
    );
    const content = await raw.text();
    assert(content.includes("END_OF_LARGE_DIFF"));
    assert.equal(
      createHash("sha256").update(content).digest("hex"),
      diff.sha256,
    );
    assert(
      (await api(hp + "/operations")).items.some(
        (op: any) => op.tool === "artifact.read",
      ),
    );
    await api("lab", {
      action: "attest",
      kind: "job",
      id: human.job_id,
      revision: blocked.revision,
      project_id: workspace_id,
      data: { name: "Owner checks final marker" },
    });
    await api(hp + "/decisions/" + blocked.decisions[0].decision_id, {
      expected_revision: 1,
      action: "retry",
    });
    assert.equal((await done(hp)).verdict.result, "PASS");
    rmSync(join(repo, "long.txt"));
    console.log(
      "PASS full UTF-8 diff recovered by stable cursors, hash checked and bound owner evidence required",
    );
    const review = await api(
      "jobs",
      { ...payload, preset_id: "review" },
      randomUUID(),
      202,
    );
    const readOnly = await done("jobs/" + review.job_id);
    const report = readOnly.artifacts.find(
      (x: any) => x.name === "report.json",
    );
    assert.equal(
      (await api("artifacts/" + report.artifact_id + "/content")).verification
        .result,
      "NOT_RUN",
    );
    console.log(
      "PASS scoped credentials, competing decisions, read-only review without test claims",
    );
    await stop(runner);
    await until(async () => !(await api("targets/" + target_id)).online);
    const focused = { ...payload, preset_id: "focused-repair" };
    const off = await api("jobs", focused, randomUUID(), 202);
    assert.equal(off.state, "blocked_runner");
    runner = start("runner/index.ts", runnerEnv);
    await online();
    const p = "jobs/" + off.job_id;
    await until(async () =>
      (await api(p + "/operations")).items.some(
        (o: any) => o.tool === "terminal.start" && o.state === "completed",
      ),
    );
    await api(p + "/cancel", {});
    await until(async () => (await api(p)).state === "cancelled");
    assert(
      (await api(p + "/operations")).items.some(
        (o: any) => o.tool === "terminal.cancel",
      ),
    );
    console.log(
      "PASS CLI reattach, runner restart, offline queue, managed cancellation",
    );
    await stop(runner);
    await until(async () => !(await api("targets/" + target_id)).online);
    const frozen = await api("jobs", focused, randomUUID(), 202);
    await stop(control);
    control = start("control/server.ts", {
      ...env,
      TEAM_MODE: "pi-loopback",
      PI_LOCAL_URL: loop.baseURL,
    });
    await ready();
    runner = start("runner/index.ts", runnerEnv);
    await online();
    for (const a of (await api("admin/model-aliases")).items) {
      const patch = {
        profile_id: "SYNTHETIC_PI",
        expected_revision: a.revision,
      };
      await api(
        "admin/model-aliases/" + a.alias,
        patch,
        randomUUID(),
        200,
        "PUT",
      );
      await api(
        "admin/model-aliases/" + a.alias,
        patch,
        randomUUID(),
        409,
        "PUT",
      );
    }
    assert.equal((await api(path)).model_profile_id, "SYNTHETIC_DEMO");
    const original = await api("jobs/" + frozen.job_id);
    assert.equal(original.model_profile_id, "SYNTHETIC_DEMO");
    assert(["blocked_runner", "blocked_resource"].includes(original.state));
    await api("jobs/" + frozen.job_id + "/cancel", {});
    console.log("PASS active job preserved during alias change");
    const real = await api("jobs", focused, randomUUID(), 202);
    const result = await done("jobs/" + real.job_id);
    assert.equal(result.verification.result, "PASS");
    assert(loop.trace.some((t) => t.action === "terminal_start"));
    assert.equal(
      result.artifacts.filter((x: any) => x.name.endsWith(".log")).length,
      2,
    );
    assert(existsSync(join(repo, "pi-demo.txt")));
    assert.equal(
      readFileSync(join(repo, "AGENTS.md"), "utf8"),
      "RUNNER_SENTINEL TODO",
    );
    assert(loop.trace.some((t) => t.action === "workspace_apply_patch"));
    console.log(
      "PASS real Pi via synthetic SSE model, runner tools and Git/test receipts",
      JSON.stringify(loop.trace),
    );
    await stop(control);
    await contractProbe(payload,online)
    writeFileSync(
      join(repo, "feature.test.mjs"),
      'import {value} from "./ui.mjs";import assert from "node:assert/strict";assert.equal(value,42)',
    );
    git("add", ".");
    git(
      "-c",
      "user.name=Demo",
      "-c",
      "user.email=example@example.invalid",
      "commit",
      "-qm",
      "acceptance",
    );
    control = start("control/server.ts", {
      ...env,
      TEAM_MODE: "pi-loopback",
      PI_LOCAL_URL: full.baseURL,
    });
    await ready();
    await online();
    const feature = await api("jobs", payload, randomUUID(), 202);
    const fp = "jobs/" + feature.job_id;
    const completed = await done(fp);
    assert.equal(completed.round, 1);
    assert.equal(completed.verification.result, "PASS");
    assert.equal(completed.tasks.length, 6);
    if(process.env.TEAM_CODING_PROBE!=="1") await journey(api, completed, {repo, git, done,db:env.DATABASE_URL});
    assert.match(readFileSync(join(repo, "api.mjs"), "utf8"), /42/);
    const events = (await api(fp + "/events?format=json&limit=500")).items;
    assert.deepEqual(
      events
        .filter((x: any) => x.type === "verification.finished")
        .map((x: any) => x.payload.exit_code),
      [1, 0],
    );
    const record: any = {
      verification: events.filter(
        (x: any) => x.type === "verification.finished",
      ),
      job_id: completed.job_id,
      artifacts: [],
    };
    for (const artifact of completed.artifacts) {
      const response = await fetch(
        base + "artifacts/" + artifact.artifact_id + "/content",
        { headers: { authorization: "Bearer " + token } },
      );
      const content = Buffer.from(await response.arrayBuffer());
      assert.equal(
        createHash("sha256").update(content).digest("hex"),
        artifact.sha256,
      );
      record.artifacts.push({
        name: artifact.name,
        digest: artifact.sha256,
        bytes: content.length,
      });
      if (artifact.name === "report.json") {
        const report = JSON.parse(content.toString());
        assert.equal(report.repair_count, 1);
        assert.equal(report.verification.result, "PASS");
        if (process.env.RECORD_EVIDENCE === "1")
          writeFileSync("evidence/feature-report.json", content);
      }
    }
    if (process.env.RECORD_EVIDENCE === "1")
      writeFileSync(
        "evidence/feature-receipts.json",
        JSON.stringify(record, null, 2),
      );
    console.log(
      "PASS real Pi synthetic full stack, failed fixed assertion, bounded repair, clean retest",
      completed.job_id,
    );
  }
} finally {
  for (const p of children) await stop(p);
  loop.close();
  full.close();
  await pg.stop();
  rmSync(root, { recursive: true, force: true });
}
// Both workers infer the schema only from their current user turn. The pinned
// acceptance rules and the executable cross-module assertion live outside Pi.
async function contractProbe(payload: any, online: () => Promise<any>) {
  const { createServer } = await import("node:http");
  const observed = new Set<string>();
  const server = createServer(async (req, res) => {
    try {
      let body = "";
      for await (const c of req) body += c;
      const { messages, model } = JSON.parse(body);
      const role = /You are the (\w+) on a remote coding team/.exec(
        messages[0].content,
      )?.[1];
      assert(role);
      const n = messages.findLastIndex((m: any) => m.role === "user");
      const version = JSON.stringify(messages[n].content).includes("schema-v2")
        ? "total"
        : "amount";
      const writer = role === "frontend" || role === "backend";
      if (writer) observed.add(role + "-" + version);
      const actions = messages
        .slice(n + 1)
        .filter((m: any) => m.role === "tool");
      const path = role === "frontend" ? "invoice-ui.mjs" : "invoice-api.mjs";
      const src =
        role === "frontend"
          ? 'import {invoice} from "./invoice-api.mjs"\nexport const total=invoice.' +
            version +
            "\n"
          : "export const invoice={" + version + ":42}\n";
      const read = version === "total" && actions.length === 0;
      const patch = writer && actions.length < (version === "total" ? 2 : 1);
      const id = "chatcmpl-" + randomUUID();
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (delta: any, finish_reason: string | null = null) =>
        res.write(
          "data: " +
            JSON.stringify({
              id,
              object: "chat.completion.chunk",
              created: 1710000000,
              model,
              choices: [{ index: 0, delta, finish_reason }],
            }) +
            "\n\n",
        );
      send({ role: "assistant" });
      if (patch) {
        const raw = actions[0]?.content;
        const expected_digest = raw
          ? JSON.parse(typeof raw === "string" ? raw : raw[0].text).digest
          : null;
        const args = read
          ? { path }
          : { changes: [{ path, content: src, expected_digest }] };
        send({
          tool_calls: [
            {
              index: 0,
              type: "function",
              id: "call_" + randomUUID(),
              function: {
                name: read ? "workspace_read" : "workspace_apply_patch",
                arguments: JSON.stringify(args),
              },
            },
          ],
        });
        send({}, "tool_calls");
      } else {
        send({ content: "APPROVE SYNTHETIC_DEMO " + role + " " + version });
        send({}, "stop");
      }
      res.end("data: [DONE]\n\n");
    } catch (e) {
      console.error(e);
      res.destroy();
    }
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  writeFileSync(
    join(repo, "invoice.test.mjs"),
    'import {total} from "./invoice-ui.mjs";import assert from "node:assert/strict";assert.equal(total,42)',
  );
  const commit = () => {
    git("add", ".");
    git(
      "-c",
      "user.name=Demo",
      "-c",
      "user.email=example@example.invalid",
      "commit",
      "-qm",
      "invoice fixture",
    );
  };
  commit();
  const ctl = start("control/server.ts", {
    ...env,
    TEAM_MODE: "pi-loopback",
    PI_LOCAL_URL: "http://127.0.0.1:" + address.port + "/v1",
    TEAM_CHECKS_JSON: JSON.stringify({
      all: [
        {
          kind: "file",
          id: "v2-source",
          expected: "invoice-api.mjs",
          sha256: createHash("sha256")
            .update("export const invoice={total:42}\n")
            .digest("hex"),
        },
        { kind: "diff", id: "invoice-api", expected: "invoice={total:42}" },
        { kind: "diff", id: "invoice-ui", expected: "total=invoice.total" },
      ],
    }),
  });
  try {
    await ready();
    await online();
    for (const a of (await api("admin/model-aliases")).items)
      if (a.profile_id !== "SYNTHETIC_PI")
        await api(
          "admin/model-aliases/" + a.alias,
          { expected_revision: a.revision, profile_id: "SYNTHETIC_PI" },
          randomUUID(),
          200,
          "PUT",
        );
    const j = await api(
      "jobs",
      { ...payload, goal: "SYNTHETIC_DEMO schema-v1 invoice.amount" },
      randomUUID(),
      202,
    );
    const path = "jobs/" + j.job_id;
    const b = await until(async () => {
      const v = await api(path);
      return v.state === "awaiting_decision" ? v : null;
    });
    assert.equal(b.verdict?.result, "BLOCKED", JSON.stringify(b.decisions));
    assert.equal(b.verification.result, "PASS");
    assert.equal(
      b.verdict.checks.filter(
        (v: any) => v.id?.startsWith("invoice-") && v.result === "FAIL",
      ).length,
      2,
    );
    const decision = b.decisions[0];
    const route = path + "/decisions/" + decision.decision_id;
    const request = {
      expected_revision: decision.revision,
      action: "retry",
      interface_contract: "SYNTHETIC_DEMO schema-v2 invoice.total",
    };
    const denied = await fetch(base + route, {
      method: "POST",
      headers: {
        authorization: "Bearer " + env.TEAM_JOB_TOKEN,
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
      },
      body: JSON.stringify(request),
    });
    assert.equal(denied.status, 403);
    await api(route, request);
    const complete = await done(path);
    assert.equal(complete.round, 1);
    assert.equal(complete.verdict.result, "PASS");
    assert.equal(
      complete.verdict.product,
      "accepted",
      JSON.stringify(complete.verdict.checks),
    );
    assert.equal(complete.decisions[0].affected.length, 4);
    assert.equal(
      complete.decisions[0].previous_contract,
      b.tasks[2].handoff.contract,
    );
    assert.equal(
      complete.decisions[0].contract_digest,
      complete.tasks[2].handoff.contract,
    );
    assert.deepEqual(complete.tasks.slice(0, 2), b.tasks.slice(0, 2));
    assert.deepEqual(
      observed,
      new Set([
        "frontend-amount",
        "frontend-total",
        "backend-amount",
        "backend-total",
      ]),
    );
    const writers = complete.tasks.filter((v: any) =>
      ["frontend", "backend"].includes(v.role),
    );
    assert.equal(writers[0].handoff.contract, writers[1].handoff.contract);
    assert.notEqual(writers[0].handoff.contract, b.tasks[2].handoff.contract);
    assert.equal(complete.superseded.length, 3);
    const ops = (await api(path + "/operations")).items;
    assert.equal(
      ops.filter((r: any) => r.tool === "workspace.apply_patch").length,
      4,
    );
    assert.equal(ops.filter((r: any) => r.tool === "terminal.start").length, 2);
    assert.match(
      readFileSync(join(repo, "invoice-api.mjs"), "utf8"),
      /invoice=\{total:42\}/,
    );
    assert.match(
      readFileSync(join(repo, "invoice-ui.mjs"), "utf8"),
      /total=invoice.total/,
    );
    commit();
    console.log(
      "PASS SC02 isolated invoice writers, independent v2 mismatch, owner-only bounded revision, unchanged planner and passing integration",
      j.job_id,
    );
  } finally {
    await stop(ctl);
    server.close();
    server.closeAllConnections();
  }
}
