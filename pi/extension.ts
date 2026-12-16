import { Type as T, type TSchema } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const path = T.String({ minLength: 1 });
const cursor = T.Optional(T.Integer({ minimum: 0 }));
const process_id = T.String();
const read = {
  "evidence.page": T.Object({ id: T.String(), cursor }),
  "artifact.read": T.Object({ id: T.String(), cursor }),
  "workspace.read": T.Object({ path, offset: cursor }),
  "workspace.stat": T.Object({ path }),
  "workspace.list": T.Object({
    path: T.Optional(path),
    cursor: T.Optional(T.Union([T.String(), T.Number()])),
  }),
  "workspace.search": T.Object({
    query: T.String(),
    path: T.Optional(path),
    cursor: T.Optional(T.Union([T.String(), T.Number()])),
  }),
  "git.status": T.Object({
    requirements: T.Optional(
      T.Object({
        paths: T.Optional(T.Array(path)),
        executable_mode: T.Optional(T.Boolean()),
        max_bytes: T.Optional(T.Integer()),
        binary_paths: T.Optional(T.Array(path)),
      }),
    ),
  }),
  "git.diff": T.Object({ base: T.Optional(T.String()) }),
  "catalog.read": T.Object({
    id: T.String({
      description:
        "Package ID and relative path, such as team-core/verification.md",
    }),
  }),
  "connector.call": T.Object({
    package_id: T.String(),
    name: T.String(),
    arguments: T.Object({}, { additionalProperties: true }),
  }),
};
const execute = {
  "semantic.hover": T.Object({
    path,
    line: T.Integer(),
    character: T.Integer(),
    action: T.Optional(
      T.String({
        enum: ["hover", "definition", "references", "diagnostics", "rename"],
        description:
          "TypeScript, TSX, JavaScript and JSX. Rename returns a preview without editing files.",
      }),
    ),
    newName: T.Optional(T.String()),
  }),
  "workspace.apply_patch": T.Object({
    dry_run: T.Optional(T.Boolean()),
    changes: T.Array(
      T.Object({
        path,
        expected_digest: T.Union([T.Null(), T.String()]),
        content: T.Optional(T.String()),
        base64: T.Optional(T.String()),
        to: T.Optional(path),
        mode: T.Optional(T.Union([T.Literal(420), T.Literal(493)])),
        kind: T.Optional(T.String()),
      }),
      { minItems: 1 },
    ),
  }),
  "terminal.start": T.Object({
    argv: T.Array(T.String(), { minItems: 1 }),
    cwd_relative: T.Optional(path),
  }),
  "terminal.status": T.Object({ process_id }),
  "terminal.output": T.Object({ process_id, cursor }),
  "terminal.cancel": T.Object({ process_id }),
  "browser.inspect": T.Object({
    url: T.String(),
    steps: T.Optional(
      T.Array(
        T.Object({
          action: T.String({
            enum: [
              "reload",
              "goto",
              "click",
              "fill",
              "expect",
              "check",
              "select",
              "press",
              "expectValue",
            ],
          }),
          selector: T.Optional(T.String()),
          value: T.Optional(T.String()),
        }),
      ),
    ),
  }),
  "script.run": T.Object({ package_id: T.String(), path }),
  "mcp.call": T.Object({
    package_id: T.String(),
    name: T.String(),
    arguments: T.Object({}, { additionalProperties: true }),
  }),
};
export type RemoteOptions = {
  role: string;
  vision?: boolean;
  tools?: string[] | ((method: string) => boolean);
  dispatch: (tool: string, args: any, ordinal?: number) => Promise<any>;
  signal: AbortSignal;
};

export function remoteExtension(options: RemoteOptions) {
  const pool: Record<string, TSchema> = ["frontend", "backend"].includes(
    options.role,
  )
    ? { ...read, ...execute }
    : ["main", "reviewer", "planner"].includes(options.role)
      ? read
      : {};
  const entries = Object.entries(pool).filter(
    ([k]) =>
      k === "evidence.page" ||
      (typeof options.tools === "function"
        ? options.tools(k)
        : options.tools
          ? options.tools.includes(k)
          : !["connector.call", "script.run", "mcp.call"].includes(k)),
  );
  const names = entries.map(([name]) => name.replaceAll(".", "_"));

  const factory = (pi: ExtensionAPI) => {
    pi.on("tool_call", async (event) => {
      if (!names.includes(event.toolName) || options.signal.aborted)
        return {
          block: true,
          reason: "Outside approved runner tool grant or budget",
        };
    });
    entries.forEach(([method, parameters], index) => {
      pi.registerTool({
        name: names[index],
        label: method,
        parameters,
        description: ["connector.call", "catalog.read"].includes(method)
          ? "Access a permitted central capability via " + method
          : "Invoke " +
            method +
            " on the bound runner. Paths relative to workspace. For patches use current read digest, null for new file.",
        executionMode: "sequential",
        async execute(id, args, signal) {
          signal?.throwIfAborted();
          options.signal.throwIfAborted();
          const result = await options.dispatch(method, args);
          const data = method === "browser.inspect" ? { ...result } : result;
          const images: {
            type: "image";
            mimeType: "image/png";
            data: string;
          }[] = [];
          if (method === "browser.inspect" && data.preview_png) {
            const png = data.preview_png;
            delete data.preview_png;
            if (
              options.vision &&
              typeof png === "string" &&
              png.length <= 2_000_000 &&
              png.startsWith("iVBORw0KGgo")
            )
              images.push({ type: "image", mimeType: "image/png", data: png });
          }
          const text = JSON.stringify(data) ?? "null";
          return {
            content: [{ type: "text", text }, ...images],
            details: { id, method },
          };
        },
      });
    });
  };
  return { names, factory };
}
