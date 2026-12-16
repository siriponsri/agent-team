/** User-level bridge installation. Runtime secrets never appear in generated launcher arguments. */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import { profiles } from "./profiles.ts";
import { binding, required } from "./api.ts";
const home = resolve(
  process.env.TEAM_CLIENT_DIR || join(homedir(), ".agent-team", "clients"),
);
const source = fileURLToPath(new URL(".", import.meta.url));
const win = process.platform === "win32";
const file = join(home, "bridge.json");
const launch = join(home, "agent-team.mjs");
const secret = join(home, "bridge.private");
const services = ["ahp", "mcp"];
const hash = (file: string) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");
const run = (name: string, args: string[]) =>
  execFileSync(name, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30000,
  });
function write(path: string, data: string) {
  const tmp = path + "." + randomUUID();
  writeFileSync(tmp, data, { mode: 0o600, flag: "wx", flush: true });
  renameSync(tmp, path);
}
function service(name: string, op: string) {
  if (!services.includes(name)) throw Error("invalid service");
  const label =
    "AgentTeam-" +
    name +
    "-" +
    createHash("sha256").update(home).digest("hex").slice(0, 12);
  if (win) {
    if (op === "install") {
      const script =
        "$a = New-ScheduledTaskAction -Execute $env:TEAM_NODE -Argument ('\"'+$env:TEAM_LAUNCH+'\" '+$env:TEAM_KIND); $s=New-ScheduledTaskSettingsSet -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero); Register-ScheduledTask -TaskName $env:TEAM_LABEL -Action $a -Settings $s -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME) -Force -ErrorAction Stop | Out-Null; Start-ScheduledTask -TaskName $env:TEAM_LABEL -ErrorAction Stop";
      execFileSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", script],
        {
          env: {
            ...process.env,
            TEAM_NODE: process.execPath,
            TEAM_LAUNCH: launch,
            TEAM_KIND: name,
            TEAM_LABEL: label,
          },
          stdio: "pipe",
        },
      );
    } else {
      run("schtasks.exe", ["/End", "/TN", label]);
      run("schtasks.exe", ["/Delete", "/TN", label, "/F"]);
    }
  } else {
    const dir = join(homedir(), ".config/systemd/user");
    const unit = join(dir, label + ".service");
    if (op === "install") {
      mkdirSync(dir, { recursive: true });
      if (/["\\%$\r\n]/.test(process.execPath + launch))
        throw Error("unsupported service path");
      write(
        unit,
        '[Unit]\nStartLimitBurst=3\nStartLimitIntervalSec=300\n[Service]\nExecStart="' +
          process.execPath +
          '" "' +
          launch +
          '" ' +
          name +
          "\nRestart=on-failure\nRestartSec=5\nUMask=0077\n[Install]\nWantedBy=default.target\n",
      );
      run("systemctl", ["--user", "daemon-reload"]);
      run("systemctl", ["--user", "enable", label]);
      run("systemctl", ["--user", "restart", label]);
    } else {
      run("systemctl", ["--user", "disable", "--now", label]);
      rmSync(unit, { force: true });
      run("systemctl", ["--user", "daemon-reload"]);
    }
  }
}
function command() {
  const [op, arg, job] = process.argv.slice(2);
  if (op === "install") {
    const b = binding();
    const endpoint = new URL(required("TEAM_URL"));
    if (
      !(
        endpoint.protocol === "https:" ||
        (endpoint.protocol === "http:" &&
          ["127.0.0.1", "localhost"].includes(endpoint.hostname))
      ) ||
      endpoint.username ||
      endpoint.password ||
      endpoint.pathname !== "/" ||
      endpoint.search ||
      endpoint.hash
    )
      throw Error("invalid endpoint");
    const credential = required("TEAM_JOB_TOKEN");
    if (credential.length < 32 || credential === process.env.OWNER_TOKEN)
      throw Error("separate job credential required");
    mkdirSync(home, { recursive: true, mode: 0o700 });
    if (realpathSync(home) !== home) throw Error("noncanonical bridge home");
    if (win)
      run("icacls.exe", [
        home,
        "/inheritance:r",
        "/grant:r",
        run("whoami.exe", []).trim() + ":(OI)(CI)F",
      ]);
    else if ((statSync(home).mode & 0o077) !== 0)
      throw Error("private bridge home required");
    const cfg = {
      ...b,
      origin: endpoint.origin,
      chatView:["th","en"].includes(process.env.TEAM_CHAT_VIEW||"")?process.env.TEAM_CHAT_VIEW:"json",
      source,
      version: process.version,
      hashes: Object.fromEntries(
        ["plain", "api", "cli", "ahp", "acp", "mcp", "probe"].map((n) => [
          n,
          hash(join(source, n + ".ts")),
        ]),
      ),
    };
    if (existsSync(file)) write(file + ".previous", readFileSync(file, "utf8"));
    write(file, JSON.stringify(cfg));
    const old = existsSync(secret)
      ? JSON.parse(readFileSync(secret, "utf8"))
      : {};
    write(
      secret,
      JSON.stringify({
        OWNER_TOKEN: credential,
        TEAM_AHP_TOKEN:
          process.env.TEAM_AHP_TOKEN || old.TEAM_AHP_TOKEN || randomUUID(),
        TEAM_MCP_TOKEN:
          process.env.TEAM_MCP_TOKEN || old.TEAM_MCP_TOKEN || randomUUID(),
      }),
    );
    write(
      launch,
      `import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
const dir=import.meta.dirname
const cfg=JSON.parse(readFileSync(join(dir,'bridge.json')))
const [name,...argv]=process.argv.slice(2)
if(name==="plain"||!Object.hasOwn(cfg.hashes,name))throw Error('unknown adapter')
for(const [n,h] of Object.entries(cfg.hashes))if(createHash('sha256').update(readFileSync(join(cfg.source,n+'.ts'))).digest('hex')!==h)throw Error('adapter changed: reinstall')
const secrets=JSON.parse(readFileSync(join(dir,'bridge.private')))
const child=spawn(process.execPath,[join(cfg.source,name+'.ts'),...argv],{stdio:'inherit',env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE,TEMP:process.env.TEMP,TMP:process.env.TMP,NODE_EXTRA_CA_CERTS:process.env.NODE_EXTRA_CA_CERTS,TEAM_REQUEST_ID:process.env.TEAM_REQUEST_ID,...secrets,TEAM_TARGET:cfg.target_id,TEAM_WORKSPACE:cfg.workspace_id,TEAM_PRESET:cfg.preset_id,TEAM_CLIENT_DIR:dir,TEAM_CHAT_VIEW:cfg.chatView||"json",TEAM_URL:cfg.origin}})
for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>child.kill(sig))
child.on('exit',code=>process.exitCode=code??1)
`,
    );
    return { launch, command: process.execPath, args: [launch, "acp"], ...b };
  }
  if (op === "profile") {
    if (![file, launch, secret].every((p) => existsSync(p)))
      throw Error("install bridge first");
    const formats = profiles(launch);
    if (!arg) return formats;
    if (!Object.hasOwn(formats, arg)) throw Error("unsupported profile");
    return formats[arg as keyof typeof formats];
  }
  if (op === "status")
    return {
      installed: existsSync(file),
      launch,
      private:
        existsSync(secret) && (win || (statSync(secret).mode & 0o077) === 0),
    };
  if (op === "services" || op === "stop") {
    for (const name of services)
      service(name, op === "services" ? "install" : "stop");
    return { op };
  }
  if (op === "rollback") {
    write(file, readFileSync(file + ".previous", "utf8"));
    return { op };
  }
  if (op === "uninstall") {
    for (const path of [file, file + ".previous", launch, secret])
      rmSync(path, { force: true });
    return { op, retained: "session aliases" };
  }
  if (op === "diagnose") {
    const client = JSON.parse(readFileSync(arg, "utf8"));
    const claims = [];
    for (const [name, exe] of Object.entries<string>(client)) {
      if (
        ![
          "openbot",
          "t3",
          "antigravity",
          "vscode",
          "cursor",
          "orca",
          "opencode",
        ].includes(name)
      )
        throw Error("unknown client");
      const version = run(exe, ["--version"])
        .trim()
        .split("\n")[0]
        .slice(0, 96);
      if (!version) throw Error("missing version");
      claims.push({ name, version, native_journey: "NOT_RUN" });
    }
    if (!claims.length || !job) throw Error("clients and job required");
    run(process.execPath, [launch, "probe", job]);
    return {
      claims,
      job,
      scope: "installed binaries and protocol peers",
      protocol: "PASS",
    };
  }
  throw Error(
    "install | profile [NAME] | services | status | diagnose CLIENTS.json JOB | rollback | stop | uninstall",
  );
}
try {
  console.log(JSON.stringify(command()));
} catch (e) {
  console.error(
    "Bridge command blocked",
    (e as any).code || "check prerequisites, inputs and permissions",
  );
  process.exitCode = 1;
}
