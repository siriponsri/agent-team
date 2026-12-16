import { spawn, execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  statSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { once } from "node:events";
import { randomBytes, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import EmbeddedPostgres from "embedded-postgres";
import { serve } from "../pi/loopback.ts";
const name = process.argv[2],
  mode = process.argv.includes("--pi") ? "pi-loopback" : "fixture";
const home = resolve(
  process.env.DEMO_HOME || join(homedir(), ".agent-team", "demo-" + mode),
);
mkdirSync(home, { recursive: true, mode: 0o700 });
if (process.platform !== "win32" && statSync(home).mode & 0o077)
  throw Error("Choose a private DEMO_HOME");
function key(file: string) {
  const path = join(home, file);
  if (!existsSync(path))
    writeFileSync(path, randomBytes(32).toString("hex"), {
      flag: "wx",
      mode: 0o600,
    });
  return readFileSync(path, "utf8");
}
const url = "http://127.0.0.1:4310",
  token = key("owner.token");
const clean = {
  PATH: process.env.PATH,
  HOME: homedir(),
  SystemRoot: process.env.SystemRoot,
  USERPROFILE: process.env.USERPROFILE,
  TEMP: process.env.TEMP,
  TMP: process.env.TMP,
  TEAM_URL: url,
};
async function launch(
  file: string,
  env: NodeJS.ProcessEnv,
  args: string[] = [],
) {
  const child = spawn(process.execPath, [file, ...args], {
    env: { ...clean, ...env },
    stdio: "inherit",
  });
  const stop = () => {
    if (!child.killed) child.kill();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const [code, signal] = await once(child, "exit");
  process.exitCode =
    code ?? (signal === "SIGTERM" || signal === "SIGINT" ? 0 : 1);
}
if (name === "control") {
  if (!existsSync("web/dist/index.html")) throw Error("Run pnpm build first");
  const password = key("postgres.token"),
    port = 55432,
    databaseDir = join(home, "pg");
  const pg = new EmbeddedPostgres({
    databaseDir,
    port,
    password,
    user: "postgres",
    persistent: true,
    authMethod: "scram-sha-256",
    autoRehydrateSymlinks: true,
    postgresFlags: ["-c", "unix_socket_directories=", "-h", "127.0.0.1"],
    onLog() {},
    onError() {},
  });
  if (!existsSync(join(databaseDir, "PG_VERSION"))) await pg.initialise();
  await pg.start();
  const loop = mode === "fixture" ? undefined : await serve();
  try {
    console.log("SYNTHETIC_DEMO", url, "Login file", join(home, "owner.token"));
    await launch("control/server.ts", {
      TEAM_MODE: mode,
      TEAM_HOME: join(home, "control"),
      OWNER_TOKEN: token,
      DATABASE_URL:
        "postgres://postgres:" + password + "@127.0.0.1:" + port + "/postgres",
      PI_LOCAL_URL: loop?.baseURL,
    });
  } finally {
    loop?.close();
    await pg.stop();
  }
} else if (name === "runner") {
  const repo = join(home, "demo-repo"),
    runner = join(home, "runner");
  if (!existsSync(repo)) {
    mkdirSync(repo);
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", repo, ...args]);
    git("init", "-q");
    writeFileSync(
      join(repo, "AGENTS.md"),
      "Synthetic development repository. Keep smoke.test.mjs intact.",
    );
    writeFileSync(
      join(repo, "smoke.test.mjs"),
      'import assert from "node:assert/strict";assert.equal(6*7,42)\n',
    );
    git("add", ".");
    git(
      "-c",
      "user.name=Synthetic",
      "-c",
      "user.email=demo@example.invalid",
      "commit",
      "-qm",
      "seed",
    );
  }
  if (!existsSync(join(repo, ".git"))) throw Error("Not a demo repository");
  let secret;
  if (!existsSync(join(runner, "identity.json"))) {
    const r = await fetch(url + "/api/v1/runner-enrollments", {
      method: "POST",
      redirect: "error",
      headers: {
        authorization: "Bearer " + token,
        "idempotency-key": randomUUID(),
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: "SYNTHETIC_DEMO · " + mode }),
    });
    if (!r.ok) throw Error("Start matching control first");
    secret = (await r.json()).secret;
  }
  await launch("runner/index.ts", {
    ENROLLMENT_SECRET: secret,
    RUNNER_ROOT: repo,
    RUNNER_HOME: runner,
    RUNNER_PROFILE: "trusted-native",
  });
} else if (name === "cli") {
  const a = JSON.parse(
    readFileSync(join(home, "runner", "identity.json"), "utf8"),
  );
  await launch(
    "clients/cli.ts",
    {
      TEAM_TARGET: a.target_id,
      TEAM_WORKSPACE: a.workspace_id,
      OWNER_TOKEN: token,
    },
    process.argv.slice(3).filter((a) => a !== "--pi"),
  );
} else throw Error("Use control, runner or cli");
