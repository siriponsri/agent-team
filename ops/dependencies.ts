// Read package identities without importing or executing dependency code.
import { parse } from "yaml";
import {
  readFileSync,
  readdirSync,
  writeFileSync,
  existsSync,
  mkdirSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
const lockBytes = readFileSync("pnpm-lock.yaml");
const lock = parse(lockBytes.toString());
const sha = (value: Buffer) => createHash("sha256").update(value).digest("hex");
const installed = new Map<string, string>();
function scan(dir: string, scope = false) {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    if (!item.isDirectory()) continue;
    const path = join(dir, item.name);
    if (!scope && item.name.startsWith("@")) {
      scan(path, true);
      continue;
    }
    const file = join(path, "package.json");
    if (!existsSync(file)) continue;
    const { name, version } = JSON.parse(readFileSync(file, "utf8"));
    installed.set(name + "@" + version, path);
  }
}
for (const folder of readdirSync("node_modules/.pnpm")) {
  const dir = join("node_modules/.pnpm", folder, "node_modules");
  if (existsSync(dir)) scan(dir);
}
const direct = new Map<string, string>();
for (const [alias, dep] of Object.entries<any>(
  lock.importers["."].dependencies,
)) {
  const p = JSON.parse(
    readFileSync(join("node_modules", alias, "package.json"), "utf8"),
  );
  const key = p.name + "@" + p.version;
  if (
    (dep.version.split("(")[0] !== p.version &&
      dep.version.split("(")[0] !== key) ||
    !lock.packages[key]
  )
    throw Error("Lock mismatch " + alias);
  direct.set(key, alias);
}
const notices = new Map<string, string>();
const packages = Object.keys(lock.packages)
  .sort()
  .map((key) => {
    const path = installed.get(key);
    const entry = lock.packages[key];
    const base = {
      key,
      integrity: entry.resolution.integrity,
      directAlias: direct.get(key),
      engines: entry.engines,
    };
    if (!path) return { ...base, source: "lock-only", license: null };
    const meta = JSON.parse(readFileSync(join(path, "package.json"), "utf8"));
    const texts = readdirSync(path, { withFileTypes: true })
      .filter(
        (f) =>
          f.isFile() && /^(LICEN[CS]E|NOTICE|COPYING)([.\-].+)?$/i.test(f.name),
      )
      .map((f) => {
        const bytes = readFileSync(join(path, f.name));
        const digest = sha(bytes);
        notices.set(digest, bytes.toString());
        return { file: f.name, digest };
      });
    return {
      ...base,
      source: "installed",
      license: meta.license ?? meta.licenses ?? null,
      repository:
        meta.repository ??
        meta.homepage ??
        "https://www.npmjs.com/package/" + meta.name,
      notices: texts,
    };
  });
mkdirSync("docs/build", { recursive: true });
writeFileSync(
  "docs/build/DEPENDENCIES.json",
  JSON.stringify(
    {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      packageManager: JSON.parse(readFileSync("package.json", "utf8"))
        .packageManager,
      lockSHA256: sha(lockBytes),
      note: "lock-only includes platform variants not present on this build host. Missing licenses require upstream verification before redistribution. Retain installed package notices.",
      packages,
    },
    null,
    2,
  ) + "\n",
);
writeFileSync(
  "docs/build/THIRD_PARTY_NOTICES.txt",
  [...notices]
    .map(([hash, text]) => "\n=== SHA256 " + hash + " ===\n" + text)
    .join("\n"),
);
console.log({
  direct: direct.size,
  locked: packages.length,
  installed: packages.filter((p) => p.source === "installed").length,
  notices: notices.size,
});
const purposes: Record<string, string> = {
  "@agentclientprotocol/sdk": "ACP v1 client and agent forwarding",
  "@ahpd/sdk": "AHP host and session persistence",
  "@earendil-works/pi-ai": "Inference provider protocol",
  "@earendil-works/pi-coding-agent": "Pi coding sessions",
  "@microsoft/agent-host-protocol": "AHP types and client compatibility probe",
  "@modelcontextprotocol/sdk": "MCP gateway and outbound connectors",
  "embedded-postgres": "Isolated local PostgreSQL test server",
  "lucide-react": "Interface icons",
  pg: "PostgreSQL client",
  playwright: "Browser automation and web checks",
  prettier: "Source formatting",
  "react-dom": "Browser renderer",
  react: "Web interface",
  typebox: "Tool input schema definitions",
  "typescript-language-server": "Runner language service",
  tsserver6: "TypeScript 6 compatibility for language server",
  typescript: "Compile-time checks",
  vite: "Web development and production bundling",
  ws: "Runner WebSocket transport",
  yaml: "Deployment and lockfile inspection",
  zod: "Runtime validation",
};
const components = packages
  .filter((p) => p.directAlias)
  .map((p) => {
    const alias = p.directAlias!;
    const purpose = alias.startsWith("@types/")
      ? "Compile-time declarations for " + alias.slice(7)
      : purposes[alias];
    if (!purpose || !p.license)
      throw Error("Missing dependency purpose or license " + alias);
    return {
      ...p,
      purpose,
      packageURL:
        "https://www.npmjs.com/package/" + p.key.replace(/@([^@]+)$/, "/v/$1"),
    };
  });
const recipes = [
  "ops/Dockerfile.control",
  "gpu/Dockerfile",
  "compose.local.yaml",
  "compose.qml.yaml",
].map((recipe) => {
  const bytes = readFileSync(recipe);
  return {
    recipe,
    sha256: sha(bytes),
    declaredImages: [
      ...new Set(
        [...bytes.toString().matchAll(/^\s*(?:FROM |image:\s*)(\S+)/gm)].map(
          (m) => m[1],
        ),
      ),
    ],
  };
});
writeFileSync(
  "docs/build/COMPONENTS.lock.json",
  JSON.stringify(
    {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      lockSHA256: sha(lockBytes),
      toolchain: JSON.parse(readFileSync("package.json", "utf8"))
        .packageManager,
      recipes,
      recipeScope:
        "Declared image references. No claim of runtime or hardware qualification.",
      components,
    },
    null,
    2,
  ) + "\n",
);
writeFileSync(
  "docs/build/LICENSE_NOTICES.md",
  [
    "# Dependency notices",
    "",
    "The project source remains private. The following package licenses apply to the corresponding third-party components. Installed license and notice files are recorded by content digest in [the package inventory](DEPENDENCIES.json) and collected in [the notices file](THIRD_PARTY_NOTICES.txt). Preserve notices when distributing those components. Review omitted platform variants and bundled binaries against their own distributions before release.",
    "",
    "| Direct dependency | Declared license | Use |",
    "|---|---|---|",
    ...components.map(
      (p) =>
        "| [" +
        p.key +
        "](" +
        p.packageURL +
        ") | " +
        p.license +
        " | " +
        p.purpose +
        " |",
    ),
    "",
    "See the [client guide](../../clients/README.md) for optional applications and the [llama.cpp license](../../gpu/llama-LICENSE.txt) for the separate runtime candidate. The model catalog does not confer rights to download, deploy or redistribute any model. Recheck exact artifacts and their upstream terms before use.",
    "",
    "Regenerate the inventory after a frozen install with `node ops/dependencies.ts`.",
    "",
  ].join("\n"),
);
