import assert from "node:assert/strict";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const launcherDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const installExe = path.join(launcherDir, "out", "install.exe");
const testHost = path.join(launcherDir, "out", "test", "test-host.exe");
if (!fs.existsSync(installExe) || !fs.existsSync(testHost)) {
  console.error("Build first: powershell -NoProfile -ExecutionPolicy Bypass -File launcher\\build.ps1 -Test");
  process.exit(1);
}

const TEST_KEY = "mv_test_" + randomBytes(18).toString("hex");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mv-launcher-test-"));
const children = new Set();
let server = null;
let portalMode = "normal";
let hits = [];

const syntheticMe = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "synthetic@example.invalid",
  role: "user",
  status: "active",
  mustChange: false,
  start: "00:00",
  end: "23:59",
  limit: 50,
  used: 2,
  clock: "12:00",
};
const syntheticVoyage = {
  servers: [
    {
      id: "00000000-0000-4000-8000-000000000002",
      name: "synthetic-host",
      enabled: true,
      online: true,
      lastSeen: "2026-12-16T12:00:00.000Z",
      sample: {
        cpu: 12.5,
        ram: 4096,
        ramTotal: 16384,
        disk: 100,
        diskTotal: 1000,
        netIn: 1,
        netOut: 2,
        uptime: 100,
        at: "2026-12-16T12:00:00.000Z",
        gpus: [{ name: "Synthetic GPU", util: 30, vram: 1024, vramTotal: 8192, temp: 55, watts: 80 }],
        models: [{ name: "synthetic-model", runtime: "synthetic", status: "loaded", latency: 10, tokensPerSec: 20, queue: 0, requests: 1, errors: 0, context: 4096 }],
        issues: [],
      },
    },
  ],
  models: [
    {
      id: "00000000-0000-4000-8000-000000000003",
      name: "synthetic-alias",
      serverId: "00000000-0000-4000-8000-000000000002",
      match: "synthetic-*",
      enabled: true,
    },
  ],
};

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

function startPortal() {
  return new Promise((resolve) => {
    server = http.createServer((req, res) => {
      req.on("error", () => {});
      res.on("error", () => {});
      hits.push({ url: req.url, method: req.method, authorization: req.headers.authorization || null });
      if (req.method === "GET" && (req.url === "/api/v1/me" || req.url === "/api/v1/voyage")) {
        if (req.headers.authorization !== "Bearer " + TEST_KEY) return sendJson(res, 401, { error: "unauthorized" });
        if (portalMode === "unauthorized") return sendJson(res, 401, { error: "unauthorized" });
        if (portalMode === "redirect") {
          res.writeHead(302, { Location: "/redirected-target", "Content-Type": "text/plain" });
          res.end("redirect");
          return;
        }
        if (portalMode === "badjson") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"broken":');
          return;
        }
        if (portalMode === "html") {
          res.writeHead(200, { "Content-Type": "text/html" });
          res.end("<html>synthetic</html>");
          return;
        }
        if (portalMode === "gzip") {
          res.writeHead(200, { "Content-Type": "application/json", "Content-Encoding": "gzip" });
          res.end('{"ok":true}');
          return;
        }
        if (portalMode === "oversize") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"pad":"' + "x".repeat(600000) + '"}');
          return;
        }
        if (portalMode === "chunked") {
          res.writeHead(200, { "Content-Type": "application/json" });
          for (let i = 0; i < 30; i++) res.write('{"pad":"' + "x".repeat(20000) + '"}');
          res.end();
          return;
        }
        if (portalMode === "http500") return sendJson(res, 500, { error: "synthetic" });
        if (portalMode === "forbidden") return sendJson(res, 403, { error: "outside_window" });
        if (portalMode === "ratelimit") return sendJson(res, 429, { error: "daily_limit" });
        return sendJson(res, 200, req.url === "/api/v1/me" ? syntheticMe : syntheticVoyage);
      }
      if (req.method === "GET" && req.url === "/redirected-target") return sendJson(res, 200, { followed: true });
      sendJson(res, 404, { error: "not_found" });
    });
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function cleanEnv(home, extra = {}) {
  const env = { ...process.env };
  delete env.MODELVOYAGE_HOME;
  delete env.MODELVOYAGE_TEST_VSCODE_CLI;
  delete env.FAKE_CODE_OUT;
  if (home) env.MODELVOYAGE_HOME = home;
  Object.assign(env, extra);
  return env;
}

function run(exe, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(exe, args, {
      env: cleanEnv(opts.home, opts.envExtra || {}),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    children.add(child);
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (data) => {
      stdout += data;
    });
    child.stderr.on("data", (data) => {
      stderr += data;
    });
    child.stdin.on("error", () => {});
    child.stdin.end(opts.input === undefined ? "" : opts.input);
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
    }, opts.timeout || 20000);
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      children.delete(child);
      resolve({
        status: code,
        signal,
        stdout,
        stderr,
        error: code === null ? new Error(signal || "timeout") : undefined,
      });
    });
  });
}

function outputOf(result) {
  return (result.stdout || "") + (result.stderr || "");
}

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function startRpc(exe, args, env) {
  const child = spawn(exe, args, { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  children.add(child);
  child.stdout.setEncoding("utf8");
  let buffer = "";
  let stderr = "";
  let nextId = 1;
  let parseErrors = 0;
  const badLines = [];
  const messages = [];
  const waiters = [];

  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (!line.trim()) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        parseErrors++;
        badLines.push(line);
        continue;
      }
      const position = messages.length;
      messages.push(msg);
      for (let i = waiters.length - 1; i >= 0; i--) {
        const w = waiters[i];
        if (w.pred(msg)) {
          waiters.splice(i, 1);
          clearTimeout(w.timer);
          w.resolve({ msg, index: position });
        }
      }
    }
  });
  child.stderr.on("data", (data) => {
    stderr += data;
  });

  function send(obj) {
    child.stdin.write(JSON.stringify(obj) + "\n");
  }

  function waitFor(pred, description, timeout = 15000) {
    for (let i = 0; i < messages.length; i++) if (pred(messages[i])) return Promise.resolve({ msg: messages[i], index: i });
    return new Promise((resolve, reject) => {
      const w = {
        pred,
        resolve,
        timer: setTimeout(() => {
          const i = waiters.indexOf(w);
          if (i >= 0) waiters.splice(i, 1);
          reject(new Error("Timed out waiting for " + description + "\nstderr: " + stderr));
        }, timeout),
      };
      waiters.push(w);
    });
  }

  function requestFull(method, params, timeout) {
    const id = nextId++;
    const obj = { jsonrpc: "2.0", id, method };
    if (params !== undefined) obj.params = params;
    send(obj);
    return waitFor(
      (m) => m.id === id && (Object.prototype.hasOwnProperty.call(m, "result") || Object.prototype.hasOwnProperty.call(m, "error")),
      method + " response",
      timeout,
    ).then((r) => ({ id, msg: r.msg, index: r.index }));
  }

  async function request(method, params, timeout) {
    const full = await requestFull(method, params, timeout);
    return full.msg;
  }

  function notify(method, params) {
    const obj = { jsonrpc: "2.0", method };
    if (params !== undefined) obj.params = params;
    send(obj);
  }

  async function close() {
    if (child.exitCode !== null) {
      children.delete(child);
      return child.exitCode;
    }
    child.stdin.end();
    const code = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {}
      }, 3000);
      child.once("exit", (exitCode) => {
        clearTimeout(timer);
        resolve(exitCode);
      });
    });
    children.delete(child);
    return code;
  }

  return {
    child,
    request,
    requestFull,
    notify,
    waitFor,
    close,
    messages: () => messages,
    getStderr: () => stderr,
    parseErrors: () => parseErrors,
    badLines: () => badLines,
  };
}

function pass(label) {
  console.log("PASS " + label);
}

async function main() {
  const port = await startPortal();
  const origin = "http://127.0.0.1:" + port;

  // Production binary: HTTPS is required and loopback HTTP is rejected before any network call.
  const version = await run(installExe, ["--version"], {});
  assert.equal(version.status, 0, outputOf(version));
  assert.match(version.stdout, /modelvoyage-launcher 1\.0\.0/);
  pass("production --version");

  hits = [];
  const prodHomeReject = path.join(tmpRoot, "prod-home-reject");
  const prodReject = await run(installExe, ["--cli", "setup"], { home: prodHomeReject, input: origin + "\n" + TEST_KEY + "\n" });
  assert.notEqual(prodReject.status, 0, "production setup accepted an http origin");
  assert.match(outputOf(prodReject), /https:\/\//i);
  assert.equal(fs.existsSync(path.join(prodHomeReject, "config.json")), false);
  assert.equal(fs.existsSync(path.join(prodHomeReject, "secret.dpapi")), false);
  assert.equal(outputOf(prodReject).includes(TEST_KEY), false);
  assert.equal(hits.length, 0, "rejected origin still reached the server");
  pass("production rejects non-HTTPS origin without network or files");

  // Synthetic test host setup against loopback-only synthetic portal.
  const home = path.join(tmpRoot, "home");
  hits = [];
  const setup = await run(testHost, ["--cli", "setup"], { home, input: origin + "\n" + TEST_KEY + "\n" });
  assert.equal(setup.status, 0, "setup failed:\n" + outputOf(setup));
  assert.equal(outputOf(setup).includes(TEST_KEY), false, "API key printed by setup");
  assert.match(setup.stdout, /Installed for this Windows user/);
  assert.match(setup.stdout, /Agent Team Launcher setup/);
  assert.doesNotMatch(setup.stdout, /ModelVoyage for Windows/);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].url, "/api/v1/me");
  assert.equal(hits[0].method, "GET");
  assert.equal(hits[0].authorization, "Bearer " + TEST_KEY);

  const configPath = path.join(home, "config.json");
  const secretPath = path.join(home, "secret.dpapi");
  const launcherPath = path.join(home, "mv.exe");
  for (const file of [configPath, secretPath, launcherPath]) assert.ok(fs.existsSync(file), "missing " + file);
  assert.equal(sha256(fs.readFileSync(launcherPath)), sha256(fs.readFileSync(testHost)), "launcher copy differs from test host");
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  assert.equal(config.schema, 1);
  assert.equal(config.origin, origin);
  assert.equal(config.origin.endsWith("/"), false);
  assert.equal(fs.readFileSync(configPath, "utf8").includes(TEST_KEY), false, "plaintext key in config.json");
  const secretBytes = fs.readFileSync(secretPath);
  assert.ok(secretBytes.length > 80, "DPAPI blob unexpectedly small");
  assert.equal(secretBytes.includes(Buffer.from(TEST_KEY, "utf8")), false, "plaintext key inside secret.dpapi");
  assert.equal(fs.readFileSync(launcherPath).includes(Buffer.from(TEST_KEY, "utf8")), false);
  pass("setup copies per-user launcher, stores HTTPS origin and DPAPI-protected key, no token in argv/files/output");

  const acl = await run("icacls.exe", [home], {});
  if (acl.status === 0) {
    assert.match(acl.stdout, new RegExp(os.userInfo().username.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"));
    assert.doesNotMatch(acl.stdout, /BUILTIN\\Users|Everyone/i);
    pass("installed data folder ACL is limited to the current user");
  } else {
    console.log("GAP icacls check unavailable: " + (acl.error ? acl.error.message : "exit " + acl.status));
  }

  // CLI status, test, profiles.
  const st = await run(launcherPath, ["--cli", "status"], { home });
  assert.equal(st.status, 0, outputOf(st));
  assert.match(st.stdout, /Origin: http:\/\/127\.0\.0\.1:/);
  assert.match(st.stdout, /Windows DPAPI/);
  assert.equal(outputOf(st).includes(TEST_KEY), false);
  pass("--cli status reads DPAPI key and reports state without printing it");

  hits = [];
  const tst = await run(launcherPath, ["--cli", "test"], { home });
  assert.equal(tst.status, 0, outputOf(tst));
  assert.match(tst.stdout, /Connection OK/);
  assert.match(tst.stdout, /synthetic@example\.invalid/);
  assert.match(tst.stdout, /Fleet: 1 server, 1 online/);
  assert.equal(outputOf(tst).includes(TEST_KEY), false);
  assert.deepEqual(hits.map((h) => h.url).sort(), ["/api/v1/me", "/api/v1/voyage"]);
  assert.ok(hits.every((h) => h.method === "GET" && h.authorization === "Bearer " + TEST_KEY));
  pass("--cli test calls /api/v1/me and /api/v1/voyage with GET and Bearer key");

  const prof = await run(launcherPath, ["--cli", "profiles"], { home });
  assert.equal(prof.status, 0, outputOf(prof));
  assert.equal(prof.stdout.includes(TEST_KEY), false);
  const profiles = JSON.parse(prof.stdout);
  assert.equal(profiles.t3.command.toLowerCase(), launcherPath.toLowerCase());
  assert.deepEqual(profiles.t3.args, ["acp"]);
  assert.deepEqual(profiles.vscode, { servers: { modelVoyage: { type: "stdio", command: profiles.t3.command, args: ["mcp", "--stdio"] } } });
  assert.deepEqual(profiles.vscodeAddMcp, { name: "modelVoyage", type: "stdio", command: profiles.t3.command, args: ["mcp", "--stdio"] });
  pass("--cli profiles matches clients/profiles.ts shapes for T3, VS Code");

  const bridgeHome = path.join(tmpRoot, "coding-bridge");
  fs.mkdirSync(bridgeHome);
  const missingBridge = await run(launcherPath, ["--cli", "coding-profile"], { home, envExtra: { TEAM_CLIENT_DIR: bridgeHome } });
  assert.notEqual(missingBridge.status, 0);
  assert.match(outputOf(missingBridge), /Coding bridge not installed/);
  for (const f of ["agent-team.mjs", "bridge.json", "bridge.private"]) fs.writeFileSync(path.join(bridgeHome, f), "fixture");
  const codingProfile = await run(launcherPath, ["--cli", "coding-profile"], { home, envExtra: { TEAM_CLIENT_DIR: bridgeHome } });
  assert.equal(codingProfile.status, 0, outputOf(codingProfile));
  assert.match(codingProfile.stdout, /AI Operations/);
  assert.match(codingProfile.stdout, /agent-team\.mjs/);
  assert.match(codingProfile.stdout, /"acp"/);
  assert.doesNotMatch(codingProfile.stdout, /fixture/);
  pass("coding profile requires an installed separate bridge and does not expose its secret");

  // VS Code CLI: unavailable and explicit fake CLI invocation.
  const unavailable = await run(launcherPath, ["--cli", "vscode-add"], { home });
  assert.equal(unavailable.status, 2, outputOf(unavailable));
  assert.match(outputOf(unavailable), /Manual VS Code MCP entry/);
  assert.match(outputOf(unavailable), /Nothing was changed/);
  assert.equal(outputOf(unavailable).includes(TEST_KEY), false);
  pass("vscode-add reports unavailable CLI and prints manual fragment");

  const fakeBin = path.join(tmpRoot, "fake-vscode");
  fs.mkdirSync(fakeBin, { recursive: true });
  const fakeOut = path.join(tmpRoot, "fake-code-args.json");
  fs.writeFileSync(path.join(fakeBin, "fake-code.mjs"), "import fs from 'node:fs';\nfs.writeFileSync(process.env.FAKE_CODE_OUT, JSON.stringify(process.argv.slice(2)));\n");
  const fakeCmd = path.join(fakeBin, "code.cmd");
  fs.writeFileSync(fakeCmd, '@echo off\r\nnode "%~dp0fake-code.mjs" %*\r\n');
  const add = await run(launcherPath, ["--cli", "vscode-add"], {
    home,
    envExtra: { MODELVOYAGE_TEST_VSCODE_CLI: fakeCmd, FAKE_CODE_OUT: fakeOut },
  });
  assert.equal(add.status, 0, "vscode-add fake CLI failed:\n" + outputOf(add));
  assert.ok(fs.existsSync(fakeOut), "fake VS Code CLI was not invoked");
  const fakeArgs = JSON.parse(fs.readFileSync(fakeOut, "utf8"));
  assert.equal(fakeArgs[0], "--add-mcp", "unexpected fake CLI args: " + JSON.stringify(fakeArgs));
  assert.equal(fakeArgs.length, 2, "unexpected fake CLI args: " + JSON.stringify(fakeArgs));
  const addEntry = JSON.parse(fakeArgs[1]);
  assert.deepEqual(addEntry, { name: "modelVoyage", type: "stdio", command: profiles.t3.command, args: ["mcp", "--stdio"] });
  assert.equal(outputOf(add).includes(TEST_KEY), false);
  pass("vscode-add explicitly invokes code --add-mcp with exact JSON entry");

  // MCP stdio tests.
  const mcp = startRpc(launcherPath, ["mcp", "--stdio"], cleanEnv(home));
  const mInit = await mcp.request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "synthetic-client", version: "1.0" },
  });
  assert.ok(mInit.result, "initialize failed: " + JSON.stringify(mInit));
  assert.equal(mInit.result.protocolVersion, "2025-06-18");
  assert.equal(mInit.result.serverInfo.name, "modelvoyage");
  assert.ok(mInit.result.capabilities && mInit.result.capabilities.tools);
  assert.match(mInit.result.instructions, /AI Operations/);
  mcp.notify("notifications/initialized", {});
  const mList = await mcp.request("tools/list", {});
  assert.ok(mList.result, JSON.stringify(mList));
  assert.deepEqual(mList.result.tools.map((t) => t.name).sort(), ["modelvoyage", "team_status"]);
  for (const tool of mList.result.tools) {
    assert.equal(tool.inputSchema.type, "object");
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.deepEqual(tool.inputSchema.properties, {});
  }
  pass("MCP initialize, notifications/initialized (no reply) and tools/list");

  hits = [];
  const meCall = await mcp.request("tools/call", { name: "team_status", arguments: {} });
  assert.equal(meCall.result.isError, false, JSON.stringify(meCall));
  const mePayload = JSON.parse(meCall.result.content[0].text);
  assert.equal(mePayload.email, syntheticMe.email);
  assert.equal(mePayload.limit, syntheticMe.limit);
  assert.deepEqual(hits.map((h) => ({ url: h.url, method: h.method, auth: h.authorization })), [
    { url: "/api/v1/me", method: "GET", auth: "Bearer " + TEST_KEY },
  ]);

  hits = [];
  const voyageCall = await mcp.request("tools/call", { name: "modelvoyage", arguments: {} });
  assert.equal(voyageCall.result.isError, false, JSON.stringify(voyageCall));
  const voyagePayload = JSON.parse(voyageCall.result.content[0].text);
  assert.equal(voyagePayload.servers[0].name, "synthetic-host");
  assert.deepEqual(hits.map((h) => h.url), ["/api/v1/voyage"]);
  pass("MCP tools/call team_status and modelvoyage call only their read-only GET route");

  const badArgs = await mcp.request("tools/call", { name: "team_status", arguments: { extra: true } });
  assert.equal(badArgs.error && badArgs.error.code, -32602);
  const unknownTool = await mcp.request("tools/call", { name: "submit_job", arguments: {} });
  assert.equal(unknownTool.error && unknownTool.error.code, -32602);
  const ping = await mcp.request("ping", {});
  assert.deepEqual(ping.result, {});
  const unknownMethod = await mcp.request("resources/list", {});
  assert.equal(unknownMethod.error && unknownMethod.error.code, -32601);
  pass("MCP rejects arguments, unknown tools and unknown methods");

  const negativeCases = [
    ["redirect", "team_status", /redirect was blocked/i, true],
    ["oversize", "modelvoyage", /size limit/i, false],
    ["chunked", "modelvoyage", /size limit/i, false],
    ["badjson", "team_status", /invalid JSON/i, false],
    ["html", "team_status", /unexpected content type/i, false],
    ["gzip", "team_status", /content encoding/i, false],
    ["http500", "team_status", /HTTP 500/i, false],
    ["forbidden", "team_status", /HTTP 403/i, false],
    ["ratelimit", "team_status", /HTTP 429/i, false],
  ];
  for (const [mode, tool, pattern, noRedirect] of negativeCases) {
    portalMode = mode;
    hits = [];
    const res = await mcp.request("tools/call", { name: tool, arguments: {} });
    assert.ok(res.result && res.result.isError === true, mode + ": expected tool error, got " + JSON.stringify(res));
    const text = res.result.content[0].text;
    assert.match(text, pattern, mode + ": " + text);
    assert.equal(text.includes(TEST_KEY), false);
    if (noRedirect) assert.equal(hits.some((h) => h.url === "/redirected-target"), false, "redirect was followed");
  }
  portalMode = "unauthorized";
  hits = [];
  const unauth = await mcp.request("tools/call", { name: "team_status", arguments: {} });
  assert.equal(unauth.result.isError, true);
  assert.match(unauth.result.content[0].text, /HTTP 401/);
  portalMode = "normal";
  pass("MCP fails closed on redirects, oversized bodies, bad JSON/type/encoding and HTTP errors");

  assert.equal(mcp.parseErrors(), 0, "non-JSON MCP output: " + mcp.badLines().join(" | "));
  assert.equal(mcp.getStderr().includes(TEST_KEY), false);
  assert.equal(mcp.messages().filter((m) => !Object.prototype.hasOwnProperty.call(m, "id")).length, 0, "server sent unexpected notification");
  assert.equal(await mcp.close(), 0);
  pass("MCP process exits cleanly on EOF with clean stderr and stdout");

  // MCP without configuration fails closed.
  const emptyHome = path.join(tmpRoot, "empty-home");
  fs.mkdirSync(emptyHome, { recursive: true });
  const mcpEmpty = startRpc(launcherPath, ["mcp", "--stdio"], cleanEnv(emptyHome));
  await mcpEmpty.request("initialize", {});
  const emptyList = await mcpEmpty.request("tools/list", {});
  assert.equal(emptyList.result.tools.length, 2);
  const emptyCall = await mcpEmpty.request("tools/call", { name: "team_status", arguments: {} });
  assert.equal(emptyCall.result.isError, true);
  assert.match(emptyCall.result.content[0].text, /not configured|No API key/i);
  assert.equal(await mcpEmpty.close(), 0);
  pass("MCP tools fail closed when not configured");

  // ACP tests.
  const acp = startRpc(launcherPath, ["acp"], cleanEnv(home));
  const aInit = await acp.request("initialize", {
    protocolVersion: 1,
    clientCapabilities: {},
    clientInfo: { name: "synthetic-client", version: "1.0" },
  });
  assert.ok(aInit.result, JSON.stringify(aInit));
  assert.equal(aInit.result.protocolVersion, 1);
  assert.equal(aInit.result.agentInfo.name, "modelvoyage");
  assert.equal(aInit.result.agentCapabilities.loadSession, false);
  assert.ok(typeof aInit.result.agentCapabilities.sessionCapabilities.list === "object");
  pass("ACP initialize advertises v1 read-only sessions with list capability");

  const aList0 = await acp.request("session/list", {});
  assert.deepEqual(aList0.result.sessions, []);
  const aNew = await acp.request("session/new", { cwd: home, mcpServers: [] });
  const sessionId = aNew.result && aNew.result.sessionId;
  assert.ok(typeof sessionId === "string" && sessionId.length > 0, JSON.stringify(aNew));
  const aList1 = await acp.request("session/list", { cwd: home });
  assert.equal(aList1.result.sessions.length, 1);
  const sInfo = aList1.result.sessions[0];
  assert.equal(sInfo.sessionId, sessionId);
  assert.equal(sInfo.cwd, home);
  assert.equal(typeof sInfo.title, "string");
  assert.match(sInfo.title, /AI Operations/);
  assert.ok(!Number.isNaN(Date.parse(sInfo.updatedAt)));
  pass("ACP session/new and session/list return the created session");

  hits = [];
  const beforeStatus = acp.messages().length;
  const statusFull = await acp.requestFull("session/prompt", { sessionId, prompt: [{ type: "text", text: "/status" }] });
  assert.equal(statusFull.msg.result.stopReason, "end_turn");
  const statusUpdates = acp
    .messages()
    .slice(beforeStatus, statusFull.index)
    .filter((m) => m.method === "session/update" && m.params && m.params.sessionId === sessionId);
  assert.ok(statusUpdates.length >= 1, "no session/update notification for /status");
  const statusText = statusUpdates.map((m) => m.params.update.content.text).join("");
  assert.equal(statusUpdates[0].params.update.sessionUpdate, "agent_message_chunk");
  assert.equal(statusUpdates[0].params.update.content.type, "text");
  assert.match(statusText, /synthetic@example\.invalid/);
  assert.match(statusText, /Daily quota: 2 used of 50/);
  assert.match(statusText, /synthetic-host/);
  assert.match(statusText, /read-only/i);
  assert.match(statusText, /AI Operations/);
  assert.equal(statusText.includes(TEST_KEY), false);
  assert.deepEqual(hits.map((h) => h.url).sort(), ["/api/v1/me", "/api/v1/voyage"]);
  assert.ok(hits.every((h) => h.method === "GET" && h.authorization === "Bearer " + TEST_KEY));
  pass("ACP /status prompt reports /api/v1/me and /api/v1/voyage read-only data");

  hits = [];
  const beforeRefusal = acp.messages().length;
  const refuseFull = await acp.requestFull("session/prompt", {
    sessionId,
    prompt: [{ type: "text", text: "Please fix the bug and run the tests" }],
  });
  assert.equal(refuseFull.msg.result.stopReason, "end_turn");
  const refuseText = acp
    .messages()
    .slice(beforeRefusal, refuseFull.index)
    .filter((m) => m.method === "session/update")
    .map((m) => m.params.update.content.text)
    .join("");
  assert.match(refuseText, /read-only/i);
  assert.match(refuseText, /cannot run coding tasks/i);
  assert.equal(hits.length, 0, "non-status prompt must not call the portal or any model");
  assert.equal(refuseText.includes(TEST_KEY), false);
  pass("ACP refuses coding/model prompts with no network or model access");

  const beforeNonText = acp.messages().length;
  const nonTextFull = await acp.requestFull("session/prompt", {
    sessionId,
    prompt: [{ type: "image", data: "AAAA", mimeType: "image/png" }],
  });
  assert.equal(nonTextFull.msg.result.stopReason, "end_turn");
  const nonText = acp
    .messages()
    .slice(beforeNonText, nonTextFull.index)
    .filter((m) => m.method === "session/update")
    .map((m) => m.params.update.content.text)
    .join("");
  assert.match(nonText, /only report read-only|only accepts plain text|read-only/i);
  assert.equal(hits.length, 0);

  const badSession = await acp.request("session/prompt", { sessionId: "missing-session", prompt: [{ type: "text", text: "/status" }] });
  assert.equal(badSession.error && badSession.error.code, -32602);
  const unknownAcpMethod = await acp.request("session/load", { sessionId, cwd: home, mcpServers: [] });
  assert.equal(unknownAcpMethod.error && unknownAcpMethod.error.code, -32601);
  pass("ACP rejects unknown sessions and unsupported methods");

  assert.equal(acp.parseErrors(), 0, "non-JSON ACP output: " + acp.badLines().join(" | "));
  assert.equal(acp.getStderr().includes(TEST_KEY), false);
  assert.equal(await acp.close(), 0);
  pass("ACP process exits cleanly on EOF");

  // Production binary with a stored home: rejects HTTP origin and fails closed when HTTPS reaches a non-TLS server.
  const tamperHome = path.join(tmpRoot, "prod-tamper");
  fs.mkdirSync(tamperHome, { recursive: true });
  fs.copyFileSync(configPath, path.join(tamperHome, "config.json"));
  fs.copyFileSync(secretPath, path.join(tamperHome, "secret.dpapi"));
  const prodHttp = startRpc(installExe, ["mcp", "--stdio"], cleanEnv(tamperHome));
  await prodHttp.request("initialize", {});
  hits = [];
  const prodHttpCall = await prodHttp.request("tools/call", { name: "team_status", arguments: {} });
  assert.equal(prodHttpCall.result.isError, true);
  assert.match(prodHttpCall.result.content[0].text, /https:\/\//i);
  assert.equal(hits.length, 0, "production binary contacted an http origin from a tampered config");
  assert.equal(await prodHttp.close(), 0);
  pass("production adapter rejects a tampered loopback HTTP config without contacting it");

  const tlsHome = path.join(tmpRoot, "prod-tls");
  fs.mkdirSync(tlsHome, { recursive: true });
  const tlsConfig = { ...config, origin: "https://127.0.0.1:" + port };
  fs.writeFileSync(path.join(tlsHome, "config.json"), JSON.stringify(tlsConfig, null, 2) + "\n");
  fs.copyFileSync(secretPath, path.join(tlsHome, "secret.dpapi"));
  const prodTls = startRpc(installExe, ["mcp", "--stdio"], cleanEnv(tlsHome));
  await prodTls.request("initialize", {});
  hits = [];
  const prodTlsCall = await prodTls.request("tools/call", { name: "team_status", arguments: {} }, 20000);
  assert.equal(prodTlsCall.result.isError, true, "TLS handshake unexpectedly succeeded");
  assert.match(prodTlsCall.result.content[0].text, /Could not reach the portal|could not be reached|timed out/i);
  assert.equal(prodTlsCall.result.content[0].text.includes(TEST_KEY), false);
  assert.equal(hits.some((h) => h.url === "/api/v1/me"), false, "client sent plaintext HTTP instead of TLS");
  assert.equal(await prodTls.close(), 0);
  pass("production adapter enforces HTTPS/TLS and fails closed against a non-TLS endpoint");

  // Removal.
  const rem = await run(launcherPath, ["--cli", "remove"], { home });
  assert.equal(rem.status, 0, outputOf(rem));
  assert.equal(fs.existsSync(configPath), false);
  assert.equal(fs.existsSync(secretPath), false);
  assert.equal(outputOf(rem).includes(TEST_KEY), false);
  const afterRemove = await run(launcherPath, ["--cli", "profiles"], { home });
  assert.notEqual(afterRemove.status, 0);
  pass("remove deletes saved settings and DPAPI blob, then profiles fails closed");

  console.log("\nALL SYNTHETIC LAUNCHER CHECKS PASSED");
  console.log("Synthetic key was used only in this disposable temp folder; no real portal, user config or model was touched.");
}

let exitCode = 0;
try {
  await main();
} catch (err) {
  console.error("FAIL " + (err && err.stack ? err.stack : err));
  exitCode = 1;
} finally {
  for (const child of children) {
    try {
      child.kill();
    } catch {}
  }
  await new Promise((resolve) => setTimeout(resolve, 300));
  if (server) {
    if (typeof server.closeAllConnections === "function") server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch (err) {
    console.error("Cleanup warning: " + err.message);
  }
}
process.exit(exitCode);
