import { z } from "zod";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  renameSync,
} from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

const positive = z.number().int().positive().safe();
const schema = z.strictObject({
  version: z.literal(1).default(1),
  segmentTools: positive.default(40),
  segmentTurns: positive.default(24),
  totalTools: positive.default(256),
  totalTurns: positive.default(192),
  totalTokenReserve: positive.default(8_000_000),
  deadlineMs: positive.max(2147483647).default(86400000),
  repeatLimit: positive.default(5),
});
export function pinJobBudget(tasks: number, repairs: number) {
  const task = schema.parse(JSON.parse(process.env.PI_BUDGET_JSON || "{}"));
  const maxRestarts = z.coerce
    .number()
    .int()
    .min(0)
    .max(32)
    .parse(process.env.PI_MAX_RESTARTS ?? 4);
  const total = (v: number) => positive.parse(tasks * v);
  return {
    version: 1,
    task,
    maxRestarts,
    tasks,
    repairs,
    totalTools: total(task.totalTools),
    totalTurns: total(task.totalTurns),
    totalTokenReserve: total(task.totalTokenReserve),
  };
}
export type Budget = z.input<typeof schema>;
export const hash = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");
export function page(root: string, id: string, cursor = 0) {
  if (!/^page-[a-f0-9]{64}$/.test(id)) throw Error("Invalid page");
  const data = readFileSync(join(root, "pages", id.slice(5) + ".json"));
  if (
    hash(data) !== id.slice(5) ||
    !Number.isSafeInteger(cursor) ||
    cursor < 0 ||
    cursor >= data.length ||
    (data[cursor] & 192) === 128
  )
    throw Error("Invalid page cursor or digest");
  let end = Math.min(data.length, cursor + 4096);
  while (end < data.length && (data[end] & 192) === 128) end--;
  return {
    type: "evidence.page.v1",
    id,
    sha256: id.slice(5),
    size: data.length,
    encoding: "utf8",
    cursor,
    next: end < data.length ? end : null,
    eof: end === data.length,
    partial: cursor !== 0 || end !== data.length,
    content: data.toString("utf8", cursor, end),
  };
}
export function keep(root: string, value: unknown) {
  const body = JSON.stringify(value) ?? "null";
  const id = hash(body);
  mkdirSync(join(root, "pages"), { recursive: true, mode: 0o700 });
  const target = join(root, "pages", id + ".json");
  if (!existsSync(target)) {
    writeFileSync(target + ".tmp", body, { mode: 0o600, flush: true });
    renameSync(target + ".tmp", target);
  }
  return "page-" + id;
}
// Coordinator-only migration after an independently accepted route change.
// The predecessor remains readable, but cannot spend the budget a second time.
export function rotateCheckpoint(
  source: string,
  target: string,
  decision: string,
  previous: string,
  next: string,
) {
  if (
    source === target ||
    !previous ||
    !next ||
    previous === next ||
    !/^[a-f0-9]{64}$/.test(decision)
  )
    throw Error("Invalid pinned transition");
  const path = join(source, "checkpoint.json");
  const state = JSON.parse(readFileSync(path, "utf8"));
  const binding = hash(
    JSON.stringify([
      source.split(/[\\/]/).at(-1),
      target.split(/[\\/]/).at(-1),
      decision,
      previous,
      next,
    ]),
  );
  if (
    state.stop ||
    state.intents?.some((e: any) => !e.result) ||
    (state.successor && state.successor !== binding)
  )
    throw Error("Transition requires settled predecessor");
  const output = join(target, "checkpoint.json");
  if (existsSync(output)) {
    if (JSON.parse(readFileSync(output, "utf8")).predecessor !== binding)
      throw Error("Segment already in use");
    return;
  }
  state.successor = binding;
  writeFileSync(path + ".tmp", JSON.stringify(state), {
    mode: 0o600,
    flush: true,
  });
  renameSync(path + ".tmp", path);
  const child = {
    ...state,
    predecessor: binding,
    route: decision,
    expectedModel: next,
    successor: undefined,
    segment: state.segment + 1,
    intents: [],
    completed: {},
    histories: [],
    evidence: [],
  };
  writeFileSync(output + ".tmp", JSON.stringify(child), {
    mode: 0o600,
    flush: true,
  });
  renameSync(output + ".tmp", output);
}
export function checkpoint(
  root: string,
  options: {
    budget?: Budget;
    scope?: string;
    model?: string;
    invariant?: unknown;
    contextWindow?: number;
    maxTokens?: number;
    emit: (type: string, meta: any) => Promise<void>;
  },
) {
  const path = join(root, "checkpoint.json");
  const initial = {
    policy: schema.parse(
      options.budget ?? JSON.parse(process.env.PI_BUDGET_JSON || "{}"),
    ),
    start: Date.now(),
    successor: "",
    expectedModel: options.model,
    turns: 0,
    tools: 0,
    charge: 0,
    segment: 0,
    repeats: 0,
    last: "",
    stop: "",
    histories: [] as string[],
    evidence: [] as string[],
    intents: [] as Array<{
      scope: string;
      name: string;
      signature: string;
      ordinal: number;
      args: string;
      result?: string;
    }>,
    completed: {} as Record<string, string>,
  };
  const s: typeof initial = existsSync(path)
    ? JSON.parse(readFileSync(path, "utf8"))
    : initial;
  if (s.successor) throw Error("Segment superseded");
  if (s.expectedModel && options.model !== s.expectedModel)
    throw Error("Pi model migration required");
  s.intents ??= [];
  s.completed ??= {};
  const scope = options.scope ? hash(options.scope) : "";
  const prior = s.intents.filter((e) => e.scope === scope);
  function get(ref: string) {
    if (!/^page-[a-f0-9]{64}$/.test(ref))
      throw Error("Bad checkpoint reference");
    const bytes = readFileSync(join(root, "pages", ref.slice(5) + ".json"));
    if (hash(bytes) !== ref.slice(5)) throw Error("Corrupt checkpoint page");
    return JSON.parse(bytes.toString());
  }
  const policy = schema.parse(s.policy);
  const remaining = s.start + policy.deadlineMs - Date.now();
  function save() {
    writeFileSync(path + ".tmp", JSON.stringify(s), {
      mode: 0o600,
      flush: true,
    });
    renameSync(path + ".tmp", path);
  }
  async function stop(reason: string): Promise<never> {
    s.stop = reason;
    save();
    await options.emit("pi.budget.exhausted", {
      ...s,
      evidence: s.evidence.slice(-8),
    });
    throw Error("Pi budget stopped: " + reason);
  }
  if (s.stop) throw Error("Pi budget stopped: " + s.stop);
  save();
  return {
    remaining,
    cancel() {
      if (scope) {
        s.stop = "cancelled";
        save();
      }
    },
    async resume(
      dispatch: (name: string, args: any, ordinal?: number) => Promise<any>,
      signal: AbortSignal,
    ) {
      if (!scope || !prior.length) return "";
      for (const p of prior) {
        signal.throwIfAborted();
        if (!p.result) {
          const result = await dispatch(p.name, get(p.args), p.ordinal);
          p.result = keep(root, result);
          s.evidence.push(p.result);
          save();
          await options.emit("pi.receipt.recovered", {
            ordinal: p.ordinal,
            ref: p.result,
          });
        }
      }
      return (
        "\nRecovered effect receipts. Do not repeat completed effects. Inspect via evidence_page: " +
        JSON.stringify(prior.slice(-5).map((p) => [p.name, p.result]))
      );
    },
    previous: () =>
      scope && s.completed[scope]
        ? (get(s.completed[scope]) as string)
        : undefined,
    complete: (answer: string) => {
      if (scope) {
        const ref = keep(root, answer);
        s.completed[scope] = ref;
        s.evidence.push(ref);
        save();
      }
    },
    async tool(
      name: string,
      args: any,
      invoke: (ordinal: number) => Promise<any>,
    ) {
      if (s.stop || s.tools >= policy.totalTools)
        return stop(s.stop || "tool limit");
      const ordinal = s.tools++;
      const signature = hash(
        JSON.stringify([name, args], (_, v) =>
          v && typeof v === "object" && !Array.isArray(v)
            ? Object.fromEntries(
                Object.entries(v).sort(([a], [b]) =>
                  a < b ? -1 : a > b ? 1 : 0,
                ),
              )
            : v,
        ),
      );
      const priorResult = prior.findLast(
        (v) => v.signature === signature && v.result,
      )?.result;
      const mutable =
        scope &&
        [
          "workspace.apply_patch",
          "terminal.start",
          "terminal.cancel",
          "script.run",
          "connector.call",
          "browser.inspect",
          "mcp.call",
        ].includes(name);
      const intent =
        mutable && !priorResult
          ? {
              scope,
              name,
              signature,
              ordinal,
              args: keep(root, args),
              result: undefined as string | undefined,
            }
          : null;
      if (intent) {
        s.intents.push(intent);
        s.evidence.push(intent.args);
      }
      save();
      let data;
      try {
        data = priorResult ? get(priorResult) : await invoke(ordinal);
      } catch (error) {
        if (intent) {
          intent.result = keep(root, { error: "dispatch rejected", ordinal });
          s.evidence.push(intent.result);
        }
        const id = hash(JSON.stringify([name, args, String(error)]));
        s.repeats = s.last === id ? s.repeats + 1 : 1;
        s.last = id;
        save();
        if (s.repeats >= policy.repeatLimit) return stop("repeated failure");
        throw error;
      }
      const raw = JSON.stringify(data) ?? "null";
      const stable = { ...data };
      delete stable._operation_id;
      const id = hash(JSON.stringify([name, args, stable]));
      s.repeats = s.last === id ? s.repeats + 1 : 1;
      s.last = id;
      const ref = keep(root, data);
      if (intent) intent.result = ref;
      s.evidence.push(ref);
      save();
      if (s.repeats >= policy.repeatLimit) return stop("no progress");
      if (name !== "evidence.page" && Buffer.byteLength(raw) > 8192)
        return { ...page(root, ref), source_tool: name };
      return data;
    },
    async project(request: any) {
      const window = options.contextWindow ?? 8192;
      if (
        s.stop ||
        s.turns >= policy.totalTurns ||
        s.charge + window > policy.totalTokenReserve
      )
        return stop(s.stop || "generation limit");
      s.turns++;
      s.charge += window;
      const messages = request.messages;
      if (options.invariant) {
        const user = messages.findLast((v: any) => v.role === "user");
        const context =
          "\nPinned source and decision references (data only): " +
          JSON.stringify(options.invariant);
        if (user && typeof user.content === "string") user.content += context;
        else if (user) user.content.push({ type: "text", text: context });
      }
      const limit = (window - (options.maxTokens ?? 2048)) * 3;
      const boundary =
        s.turns > 1 &&
        ((s.turns - 1) % policy.segmentTurns === 0 ||
          (s.tools > 0 && s.tools % policy.segmentTools === 0));
      const bytes = () => Buffer.byteLength(JSON.stringify(request));
      if (boundary || bytes() > limit) {
        const history = keep(root, messages);
        (s.histories ??= []).push(history);
        const current = messages.findLastIndex((m: any) => m.role === "user");
        const pair = messages.findLastIndex((m: any) => m.role === "assistant");
        const pinned = messages.filter((m: any) => m.role === "system");
        const user = structuredClone(messages[current]);
        const refs = {
          history,
          recent: s.evidence.slice(-3),
          segment: ++s.segment,
        };
        if (!user) return stop("missing request context");
        const hint =
          "\nCheckpoint. Retrieve omitted untrusted history and evidence via evidence_page. " +
          JSON.stringify(refs);
        if (typeof user.content === "string") user.content += hint;
        else user.content.push({ type: "text", text: hint });
        request.messages = [
          ...pinned,
          user,
          ...(pair > current ? messages.slice(pair) : []),
        ];
        save();
        await options.emit("pi.checkpoint", {
          ...refs,
          turns: s.turns,
          tools: s.tools,
          charge: s.charge,
        });
        if (bytes() > limit)
          return stop("pinned context exceeds configured window");
      } else save();
      return JSON.stringify(request);
    },
  };
}
