import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  lstatSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import { checksum, digest, hash, key } from "./schema.ts";
const grant = z.object({
  catalog_digest: checksum,
  manifest_digest: checksum,
  enabled: z.literal(true),
  external: z.boolean().default(false),
  command: z.string().optional(),
  executable_digest: checksum.optional(),
  args: z.array(z.string()).default([]),
  tools: z.array(z.string()).min(1),
  secrets: z.array(z.string().regex(/^[A-Z_]+$/)).default([]),
  files: z.array(z.object({ path: z.string(), sha256: checksum })).default([]),
});
const run = promisify(execFile);
function checkFile(path: string, sha256: string) {
  if (
    !isAbsolute(path) ||
    !lstatSync(path).isFile() ||
    hash(readFileSync(path)) !== sha256
  )
    throw Error("FILE_INTEGRITY_FAILURE");
}
export async function invoke(
  tool: string,
  args: any,
  cwd: string,
  cacheDir: string,
  catalog_digest: string,
  env: Record<string, string>,
  effect?: {
    id: string;
    signal?: AbortSignal;
    validateOnly?: boolean;
    grant?: string;
  },
) {
  const m = args.manifest;
  const central = tool === "connector.call";
  if (
    !["connector.call", "mcp.call", "script.run"].includes(tool) ||
    m.placement !== (central ? "qml" : "runner") ||
    (!central && m.network !== "none") ||
    !m.os.includes(process.platform)
  )
    throw Error("PLACEMENT_DENIED");
  const file = join(
    cacheDir,
    key.parse(m.id) +
      "-" +
      checksum.parse(catalog_digest).slice(7) +
      ".grant.json",
  );
  const g = grant.parse(JSON.parse(readFileSync(file, "utf8")));
  if (
    g.catalog_digest !== catalog_digest ||
    g.manifest_digest !== digest(m) ||
    !m.notice ||
    !m.license ||
    !m.revision ||
    !m.artifacts.length ||
    (m.network === "external" && !g.external)
  )
    throw Error("GRANT_DENIED");
  const grantDigest = digest(g);
  if (effect?.grant && grantDigest !== effect.grant)
    throw Error("GRANT_CHANGED");
  if (tool === "script.run") {
    const a = args.script;
    if (
      m.kind !== "script" ||
      m.runtime !== "node24" ||
      process.versions.node.split(".")[0] !== "24" ||
      !g.tools.includes("script.run") ||
      !m.script_manifest.some(
        (r: any) => r.path === a.path && r.sha256 === a.sha256,
      ) ||
      hash(a.content) !== a.sha256
    )
      throw Error("SCRIPT_DENIED");
    const dest = join(cacheDir, checksum.parse(a.sha256).slice(7) + ".mjs");
    mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
    if (!existsSync(dest))
      writeFileSync(dest, a.content, { flag: "wx", mode: 0o600 });
    checkFile(dest, a.sha256);
    if (effect?.validateOnly) return { grantDigest };
    return run(process.execPath, [dest], {
      cwd,
      env,
      timeout: 5000,
      killSignal: "SIGKILL",
      maxBuffer: 65536,
      windowsHide: true,
    });
  }
  if (
    !g.command ||
    !g.executable_digest ||
    !g.tools.includes(args.name) ||
    !m.tools.includes(args.name) ||
    m.id !== args.package_id
  )
    throw Error("INVALID_TOOL");
  checkFile(g.command, g.executable_digest);
  for (const f of g.files) checkFile(f.path, f.sha256);
  if (m.kind === "cli") {
    // CLI flags are chosen by the local grant. A model cannot insert shell text or flags.
    if (central || Object.keys(args.arguments).length || g.tools.length !== 1)
      throw Error("INVALID_CLI");
    if (effect?.validateOnly) return { grantDigest };
    return run(g.command, g.args, {
      cwd,
      env,
      timeout: 10000,
      killSignal: "SIGKILL",
      maxBuffer: 65536,
      windowsHide: true,
    });
  }
  if (m.kind !== "mcp" || JSON.stringify(args.arguments).length > 65536)
    throw Error("INVALID_MCP");
  const childEnv = { ...env };
  for (const name of g.secrets) {
    if (!central || !g.external || !process.env[name])
      throw Error("MISSING_CONNECTOR_CREDENTIAL");
    childEnv[name] = process.env[name]!;
  }
  if (effect?.validateOnly) return { grantDigest };
  const client = new Client({ name: "agent-team-catalog", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: g.command,
    args: g.args,
    cwd,
    env: childEnv,
    stderr: "ignore",
    maxBufferSize: 1048576,
  });
  const options = {
    timeout: 5000,
    signal: AbortSignal.any([
      AbortSignal.timeout(12000),
      ...(effect?.signal ? [effect.signal] : []),
    ]),
  };
  try {
    await client.connect(transport, options);
    const { tools } = await client.listTools({}, options);
    if (!tools.some((t) => t.name === args.name))
      throw Error("MCP_TOOL_UNAVAILABLE");
    const response = await client.callTool(
      {
        name: args.name,
        arguments: args.arguments,
        ...(effect ? { _meta: { "agent-team/operation-id": effect.id } } : {}),
      },
      undefined,
      options,
    );
    if (response.isError || JSON.stringify(response).length > 131072)
      throw Error("MCP_RESULT_REJECTED");
    let result = JSON.stringify(response);
    for (const name of g.secrets)
      result = result.replaceAll(childEnv[name]!, "[REDACTED]");
    return { version: client.getServerVersion(), response: JSON.parse(result) };
  } catch {
    throw Error("MCP_CALL_FAILED");
  } finally {
    await client.close();
  }
}
export async function runnerCall(
  tool: string,
  args: any,
  cwd: string,
  cacheDir: string,
  catalog_digest: string,
  env: Record<string, string>,
) {
  if (tool === "connector.call") throw Error("CENTRAL_ONLY");
  return invoke(tool, args, cwd, cacheDir, catalog_digest, env);
}
