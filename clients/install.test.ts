import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
test("private stable launcher, credential replacement, rollback and removal", (t) => {
  const root = mkdtempSync(join(tmpdir(), "team client "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = {
    ...process.env,
    TEAM_CLIENT_DIR: root,
    TEAM_URL: "https://example.invalid",
    TEAM_JOB_TOKEN: randomUUID(),
    TEAM_TARGET: "local",
    TEAM_WORKSPACE: "ws",
  };
  const call = (op: string) =>
    JSON.parse(
      execFileSync(process.execPath, ["clients/install.ts", op], {
        env,
        stdio: "pipe",
      }).toString(),
    );
  const info = call("install");
  const t3 = JSON.parse(execFileSync(process.execPath, ["clients/install.ts", "profile", "t3"], { env, stdio: "pipe" }).toString());
  assert.deepEqual(t3, { command: process.execPath, args: [info.launch, "acp"] });
  for (const f of ["agent-team.mjs", "bridge.json"])
    assert.ok(
      !readFileSync(join(root, f), "utf8").includes(env.TEAM_JOB_TOKEN),
    );
  if (process.platform !== "win32")
    assert.equal(statSync(join(root, "bridge.private")).mode & 0o077, 0);
  const old = env.TEAM_JOB_TOKEN;
  env.TEAM_JOB_TOKEN = randomUUID();
  env.TEAM_TARGET = "other";
  assert.equal(call("install").launch, info.launch);
  assert.ok(!readFileSync(join(root, "bridge.private"), "utf8").includes(old));
  call("rollback");
  assert.equal(
    JSON.parse(readFileSync(join(root, "bridge.json"), "utf8")).target_id,
    "local",
  );
  env.TEAM_URL = "http://untrusted.example";
  assert.throws(() => call("install"));
  call("uninstall");
  assert.equal(call("status").installed, false);
});
