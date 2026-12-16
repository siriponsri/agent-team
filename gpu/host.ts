import { check, hex, ENGINE, serverArgs } from "./schedule.ts";
import {
  accounting,
  cpus,
  atomic,
  call,
  inspect,
  json,
  plan,
  type Allocation,
} from "./resource.ts";
import { select, verify } from "./artifacts.ts";
import { inspectFirstShard } from "./gguf.ts";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
export const dir = "/data/agent-team",
  monitor = dir + "/state/monitor/";
const journal = dir + "/state/residents.json";
const docker = (...args: string[]) => call("docker", ...args);
type Row = {
  name: string;
  nonce: string;
  started: number;
  p: Allocation;
  network: string;
  state: "starting" | "live" | "draining" | "stopping" | "released";
  cid?: string;
  pids: number[];
  deadline?: number;
};
export function entries(): Row[] {
  return existsSync(journal) ? json(journal) : [];
}
const active = () => entries().filter((r) => r.state !== "released");
function save(rows: Row[], r: Row) {
  atomic(journal, rows);
  appendFileSync(
    dir + "/evidence/lifecycle.jsonl",
    JSON.stringify({ at: Date.now(), ...r }) + "\n",
    { flush: true },
  );
}
export function identify(r: Row, info: any) {
  check(
    info?.Image === r.p.image &&
      info.Name === "/" + r.name &&
      info.Config.Labels["agent-team.instance"] === r.nonce &&
      info.Config.Labels["agent-team.residency"] === r.p.digest &&
      (!r.cid || r.cid === info.Id) &&
      /^[a-f0-9]{64}$/.test(info.Id),
    "container identity conflict",
  );
  return info;
}
function lookup(r: Row) {
  const cid = docker(
    "ps",
    "--all",
    "--no-trunc",
    "--filter",
    "name=^/" + r.name + "$",
    "--format",
    "{{.ID}}",
  );
  if (!cid) return null;
  return identify(r, JSON.parse(docker("inspect", cid))[0]);
}
export function releaseSafe(row: Row, info: any, processes: { pid: number }[]) {
  return (
    row.state === "stopping" &&
    !!row.cid &&
    (!info || identify(row, info).State.Status === "exited") &&
    !processes.some((x) => row.pids.includes(x.pid))
  );
}
function stopRow(
  rows: Row[],
  r: Row,
  processes: { pid: number }[],
  drain: boolean,
) {
  atomic(monitor + "live-" + r.p.id + ".json", {});
  const info = lookup(r);
  if (!info && !r.cid) throw Error("uncertain start");
  if (info) r.cid = info.Id;
  if (drain && r.state === "live") {
    r.state = "draining";
    r.deadline = Date.now() + 15000;
    save(rows, r);
    return;
  }
  if (r.state !== "stopping") {
    r.state = "stopping";
    save(rows, r);
  }
  if (info?.State.Running) {
    docker("stop", "--time", "5", info.Id);
    return;
  }
  if (info?.State.Status === "created") {
    docker("rm", info.Id);
    return;
  }
  if (releaseSafe(r, info, processes)) {
    if (info) docker("rm", info.Id);
    r.state = "released";
    save(rows, r);
  }
}
export async function verifyBundle(p: Allocation) {
  const files = select(p.model, p.vision);
  check(
    files.manifest === p.manifest &&
      json(dir + "/models/manifests/" + files.manifest + ".json")
        .bytes_verified === true,
    "bundle",
  );
  for (const f of files.files) await verify(join(files.directory, f.path), f);
  const architecture = inspectFirstShard(
    join(files.directory, files.files.find((f) => !f.vision)!.path),
  );
  const approved = JSON.parse(
    (await import("node:fs")).readFileSync(
      new URL("./selection.json", import.meta.url),
      "utf8",
    ),
  ).eligible;
  check(
    approved.some(
      (x: any) =>
        x.engine === ENGINE &&
        x.manifest === p.manifest &&
        x.architecture === architecture &&
        x.model === p.model,
    ),
    "GGUF selection",
  );
}
function capacity(rows: Row[], policy: any, qa: any, next?: Allocation) {
  const owned: any = {};
  for (const r of rows) {
    const info = lookup(r);
    check(
      info?.State.Running && r.state !== "stopping" && r.state !== "draining",
      "reconciliation pending",
    );
    const a = accounting(info.State.Pid);
    check(
      a.peak <= r.p.ramPeak &&
        a.cpu === r.p.threads &&
        a.cpus.length >= r.p.threads &&
        a.cpus.every((i) => cpus(r.p.cpuSet).includes(i)) &&
        a.nodes.every((i) => cpus(r.p.numa).includes(i)),
      "cgroup limits",
    );
    r.pids = [...new Set([...r.pids, ...a.pids])];
    owned[r.p.id] = a;
  }
  const live = inspect(qa, dir);
  const profiles = rows.map((r) => r.p);
  if (next) profiles.push(next);
  plan(profiles, live, policy, owned);
  return { live, owned };
}
export function launch(p: Allocation, policy: any, qa: any) {
  const rows = active(),
    trial = !p.enabled;
  const old = rows.find((r) => r.p.id === p.id);
  if (old) {
    check(
      old.p.digest === p.digest && ["live", "starting"].includes(old.state),
      "conflicting launch",
    );
    return;
  }
  const files = select(p.model, p.vision);
  const network = trial ? "agent-team-trial" : "agent-team";
  const nonce = randomUUID(),
    name = "agent-team-inference-" + p.digest.slice(0, 16);
  const revision = docker(
    "image",
    "inspect",
    "--format",
    '{{index .Config.Labels "org.opencontainers.image.revision"}}',
    p.image,
  );
  check(revision === ENGINE, "image revision");
  const uuids = p.devices.map((g) => g.uuid).join(",");
  const args = [
    "run",
    "--detach",
    "--pull",
    "never",
    "--name",
    name,
    "--network",
    network,
    "--network-alias",
    "inference-" + p.digest.slice(0, 16),
    "--label",
    "agent-team.residency=" + p.digest,
    "--gpus",
    '"device=' + uuids + '"',
    "--env",
    "CUDA_VISIBLE_DEVICES=" + uuids,
    "--cpus",
    String(p.threads),
    "--memory",
    p.ramPeak + "m",
    "--memory-swap",
    p.ramPeak + "m",
    "--cpuset-cpus",
    p.cpuSet,
    "--cpuset-mems",
    p.numa,
    "--label",
    "agent-team.instance=" + nonce,
    "--read-only",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,size=128m",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--mount",
    "type=bind,source=" + files.directory + ",target=/models,readonly",
    p.image,
    ...serverArgs(
      p,
      files.files.find((f) => !f.vision)!.path,
      files.files.find((f) => f.vision)?.path,
      trial,
    ),
  ];
  const row: Row = {
    p,
    nonce,
    name,
    state: "starting",
    started: Date.now(),
    network,
    pids: [],
  };
  check(!lookup(row), "unowned name");
  capacity(rows, policy, qa, p);
  rows.push(row);
  save(rows, row);
  const cid = docker(...args);
  check(/^[a-f\d]{64}$/.test(cid), "unconfirmed launch");
  row.cid = cid;
  save(rows, row);
}
async function request(origin: string, url: string) {
  const r = await fetch(origin + url, {
    signal: AbortSignal.timeout(1200),
    redirect: "error",
  });
  check(r.ok, "model unavailable");
  return r.json() as Promise<any>;
}
export function release(id: string) {
  const rows = active(),
    r = rows.find((r) => r.p.id === id);
  if (r)
    stopRow(
      rows,
      r,
      inspect({ at: 0, p95: 0, errors: 0, oom: 0, drain: true }, dir).processes,
      true,
    );
}
export async function tick(policy: any, qa: any, binding: string) {
  const rows = active();
  if (!rows.length) return;
  for (const r of rows.filter(
    (x) => x.state === "stopping" || x.state === "draining",
  )) {
    if (r.state === "draining" && Date.now() < r.deadline! && !qa.drain)
      continue;
    try {
      stopRow(rows, r, inspect(qa, dir).processes, false);
    } catch {}
  }
  if (rows.some((x) => x.state === "stopping" || x.state === "draining"))
    return;
  const current = active();
  if (!current.length) return;
  try {
    check(
      current.every((r) => r.p.binding === binding),
      "changed policy",
    );
    const { live, owned } = capacity(current, policy, qa);
    atomic(journal, current);
    for (const r of current) {
      const p = r.p,
        info = lookup(r);
      const ip = info.NetworkSettings.Networks[r.network].IPAddress;
      check(ip, "network");
      const origin = "http://" + ip + ":8080";
      const props = await request(origin, "/props").catch(() => null);
      if (!props && r.state === "starting" && Date.now() - r.started < 600000)
        continue;
      check(
        props?.chat_template &&
          props.total_slots === p.concurrency &&
          props.default_generation_settings?.n_ctx === p.context,
        "engine settings",
      );
      const template = hex(props.chat_template);
      if (p.enabled) check(template === p.template, "template");
      const slots = await request(origin, "/slots");
      check(
        slots.length === p.concurrency &&
          slots.every((x: any) => typeof x.is_processing === "boolean"),
        "slots",
      );
      const a = owned[p.id];
      const t = {
        ...live,
        processes: undefined,
        topology: undefined,
        devices: live.devices.map((g) => ({
          ...g,
          owned: live.processes
            .filter((x) => x.uuid === g.uuid && a.pids.includes(x.pid))
            .reduce((s, x) => s + x.used, 0),
        })),
        active: slots.filter((x: any) => x.is_processing).length,
        ramOwned: a.mem,
        peak: a.peak,
        resident: p.digest,
        template,
        origin: r.network === "agent-team-trial" ? origin : undefined,
        nonce: r.nonce,
      };
      check(
        p.devices.every((d) =>
          t.devices.some((g) => g.uuid === d.uuid && g.owned > 0),
        ),
        "placement",
      );
      if (r.state === "starting") {
        r.state = "live";
        r.cid = info.Id;
        save(current, r);
      }
      appendFileSync(
        dir + "/evidence/admission.jsonl",
        JSON.stringify(t) + "\n",
      );
      atomic(monitor + "live-" + p.id + ".json", t);
    }
  } catch (e) {
    for (const r of current)
      try {
        stopRow(current, r, inspect(qa, dir).processes, false);
      } catch {}
    throw e;
  }
}
