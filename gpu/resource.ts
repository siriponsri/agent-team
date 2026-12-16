import {execFileSync as resolveOwners} from "node:child_process"
import { chmodSync } from "node:fs";
import { check, admit, type Profile, type Telemetry } from "./schedule.ts";
import { readFileSync, statfsSync, renameSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
export const read = (path: string) => readFileSync(path, "utf8");
export const json = (path: string) => JSON.parse(read(path));
export const call = (cmd: string, ...args: string[]) =>
  execFileSync(cmd, args, {
    timeout: 15000,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
export function atomic(path: string, value: unknown) {
  const tmp = path + "." + randomUUID();
  writeFileSync(tmp, JSON.stringify(value), {
    flag: "wx",
    flush: true,
    mode: 0o640,
  });
  if (path.endsWith("/profiles.json") || path.includes("/monitor/live-"))
    chmodSync(tmp, 0o644);
  renameSync(tmp, path);
}
export type Probe = {
  url: string;
  tokenFile?: string;
  fields?: Record<string, string>;
  minSamples: number;
  windowMs: number;
  maxAgeMs: number;
  maxQAms: number;
};
export async function observe(c: Probe, now?: number) {
  const u = new URL(c.url);
  check(
    !u.username &&
      !u.password &&
      !u.search &&
      !u.hash &&
      (u.protocol === "https:" ||
        (u.protocol === "http:" && u.hostname === "127.0.0.1")),
    "observer URL",
  );
  const r = await fetch(u, {
    signal: AbortSignal.timeout(3000),
    redirect: "error",
    headers: c.tokenFile
      ? { Authorization: "Bearer " + read(c.tokenFile).trim() }
      : {},
  }).catch(() => null);
  check(r?.ok && r.body, "observer unavailable");
  let body = "";
  for await (const piece of r.body as any) {
    body += Buffer.from(piece).toString();
    check(body.length < 65536, "observer payload");
  }
  let data;
  try {
    data = JSON.parse(body);
  } catch {
    throw Error("QA_INVALID_JSON");
  }
  const get = (key: string) =>
    (c.fields?.[key] ?? key).split(".").reduce((obj, k) => obj?.[k], data);
  const [at, samples, windowMs, p95, errors, oom, drain, healthy] = [
    "at",
    "samples",
    "windowMs",
    "p95",
    "errors",
    "oom",
    "drain",
    "healthy",
  ].map(get);
  const age = (now ?? Date.now()) - at;
  check(
    Number.isSafeInteger(at) &&
      age >= 0 &&
      c.maxAgeMs > 0 &&
      age <= Math.min(10000, c.maxAgeMs),
    "QA timestamp",
  );
  check(
    Number.isInteger(c.minSamples) &&
      c.minSamples > 0 &&
      Number.isFinite(c.maxQAms) &&
      c.maxQAms > 0 &&
      c.windowMs > 0 &&
      windowMs === c.windowMs &&
      [samples, errors, oom].every((v) => Number.isSafeInteger(v) && v >= 0) &&
      typeof drain === "boolean" &&
      typeof healthy === "boolean",
    "QA metrics",
  );
  check(
    samples === 0 ? p95 === null : Number.isFinite(p95) && p95 > 0,
    "QA latency",
  );
  const status =
    !healthy || drain || errors || oom || p95 > c.maxQAms
      ? "blocked"
      : samples === 0
        ? "idle"
        : samples < c.minSamples
          ? "insufficient"
          : "healthy";
  return {
    at,
    samples,
    windowMs,
    p95,
    errors,
    oom,
    drain: status !== "healthy",
    status,
  };
}
export function cpus(s: string) {
  const ids = new Set<number>();
  for (const part of s.trim().split(",")) {
    check(/^\d+(-\d+)?$/.test(part), "cpuset");
    const [a, b = a] = part.split("-").map(Number);
    check(a <= b && b < 65536, "CPU range");
    for (let i = a; i <= b; i++) ids.add(i);
  }
  return [...ids];
}
export function accounting(pid: number) {
  const path = read("/proc/" + pid + "/cgroup")
    .split("\n")
    .find((x) => x.startsWith("0::/"))
    ?.slice(3);
  check(path && path !== "/", "cgroup v2 required");
  const v = (file: string) => read("/sys/fs/cgroup" + path + "/" + file).trim();
  const mem = Number(v("memory.current")) / 1048576,
    peak = Number(v("memory.peak")) / 1048576;
  check(
    Number.isFinite(mem) && mem > 0 && Number.isFinite(peak) && peak >= mem,
    "cgroup memory",
  );
  const [quota, period] = v("cpu.max").split(" ").map(Number);
  return {
    mem,
    peak,
    cpu: quota / period,
    cpus: cpus(v("cpuset.cpus.effective")),
    nodes: cpus(v("cpuset.mems.effective")),
    pids: v("cgroup.procs").split("\n").map(Number),
    numa: v("memory.numa_stat").split("\n").slice(0, 2),
    cpuStats: v("cpu.stat"),
  };
}
const smi = (q: string) =>
  call("nvidia-smi", q, "--format=csv,noheader,nounits")
    .split("\n")
    .filter(Boolean)
    .map((x) => x.split(",").map((s) => s.trim()));
const swap = () =>
  read("/proc/vmstat")
    .match(/^pswp(?:in|out)\s+\d+$/gm)
    ?.join();
let prev = process.platform === "linux" ? swap() : undefined;
export function inspect(qa: Telemetry["qa"], root: string) {
  check(process.platform === "linux", "Linux host telemetry required");
  const at = Date.now();
  const processes = smi(
    "--query-compute-apps=gpu_uuid,pid,used_gpu_memory",
  ).map(([uuid, pid, m]) => ({ uuid, pid: Number(pid), used: Number(m) }));
  const devices = smi(
    "--query-gpu=uuid,memory.free,memory.total,compute_cap",
  ).map(([uuid, free, total, sm]) => ({
    uuid,
    free: Number(free),
    total: Number(total),
    sm,
  }));
  const disk = statfsSync(root);
  const current = swap(),
    swapBusy = !current || prev !== current;
  prev = current;
  const topology = call("lscpu", "-p=CPU,CORE,SOCKET,NODE")
    .split("\n")
    .filter((s) => !s.startsWith("#"))
    .map((s) => s.split(",").map(Number));
  const mem =
    Number(read("/proc/meminfo").match(/^MemAvailable:\s+(\d+) kB/m)?.[1]) /
    1024;
  const psi = Number(
    read("/proc/pressure/memory").match(/^some avg10=([\d.]+)/m)?.[1],
  );
  return {
    at,
    source: "qml-host" as const,
    qa,
    devices,
    available: mem,
    psi,
    swapBusy,
    resident: null,
    active: 0,
    processes,
    topology,
    disk: disk.bavail * disk.bsize,
    inodes: disk.ffree,
  };
}
export type Allocation = Profile & {
  cpuSet: string;
  transitionMiB: number;
  binding: string;
};
export function plan(
  profiles: Allocation[],
  live: ReturnType<typeof inspect>,
  policy: any,
  owned: Record<string, { mem: number; pids: number[] }> = {},
  planning = false,
) {
  check(
    profiles.length &&
      policy.diskBytes > 0 &&
      live.disk >= policy.diskBytes &&
      policy.inodes > 0 &&
      live.inodes >= policy.inodes,
    "storage",
  );
  const cpuset = cpus(policy.cpu_affinity.join(",")),
    used = new Set<number>(),
    cores = new Set<string>();
  const assigned = profiles.flatMap((p) => owned[p.id]?.pids ?? []);
  const known:number[]=policy.ownerRegistry?JSON.parse(resolveOwners("python3",["-B",new URL("../site/owners.py",import.meta.url).pathname,policy.ownerRegistry],{encoding:"utf8",timeout:30000})):policy.knownPids
  for (const x of live.processes)
    check(
      Number.isFinite(x.used) &&
        x.used >= 0 &&
        (assigned.includes(x.pid) || known.includes(x.pid)),
      "unknown workload",
    );
  let ram = 0,
    credit = 0,
    reserve = 0;
  const peaks = new Map<string, number>(),
    reserves = new Map<string, number>();
  for (const p of profiles) {
    check(
      Number.isSafeInteger(p.transitionMiB) &&
        p.transitionMiB >= 0 &&
        p.binding,
      "transition and site",
    );
    const available = {
      ...live,
      devices: live.devices.map((g) => ({
        ...g,
        owned: live.processes
          .filter((x) => x.uuid === g.uuid && owned[p.id]?.pids.includes(x.pid))
          .reduce((s, x) => s + x.used, 0),
      })),
      ramOwned: owned[p.id]?.mem ?? 0,
      resident: owned[p.id] ? p.digest : null,
    };
    admit(
      p,
      available,
      Date.now(),
      owned[p.id] ? "watch" : "load",
      !p.enabled,
      planning,
    );
    const ids = cpus(p.cpuSet);
    check(ids.length >= p.threads, "affinity quota");
    for (const id of ids) {
      const row = live.topology.find((r) => r[0] === id);
      check(
        row &&
          row.length === 4 &&
          row.every(Number.isInteger) &&
          cpuset.includes(id) &&
          !used.has(id) &&
          policy.numa_nodes.includes(row[3]) &&
          cpus(p.numa).includes(row[3]),
        "CPU topology",
      );
      used.add(id);
      cores.add(row[2] + ":" + row[1]);
    }
    check(
      cpus(p.numa).every((n) => policy.numa_nodes.includes(n)),
      "NUMA policy",
    );
    ram += p.ramPeak + p.transitionMiB;
    credit += available.ramOwned;
    reserve = Math.max(reserve, p.ramReserve);
    for (const d of p.devices) {
      check(policy.gpu_uuids.includes(d.uuid), "GPU grant");
      peaks.set(d.uuid, (peaks.get(d.uuid) ?? 0) + d.peak);
      reserves.set(d.uuid, Math.max(reserves.get(d.uuid) ?? 0, d.reserve));
    }
  }
  for (const [uuid, total] of peaks) {
    const g = live.devices.find((x) => x.uuid === uuid)!;
    const own = live.processes
      .filter((x) => x.uuid === uuid && assigned.includes(x.pid))
      .reduce((s, x) => s + x.used, 0);
    check(g.free + own >= total + reserves.get(uuid)!, "aggregate GPU");
  }
  check(
    credit <= ram &&
      live.available >= ram - credit + reserve &&
      ram * 1048576 <= policy.memory_budget_bytes,
    "aggregate RAM",
  );
  return {
    at: live.at,
    ram,
    peaks: Object.fromEntries(peaks),
    logicalThreads: used.size,
    physicalCores: cores.size,
    profiles: profiles.map((p) => p.id),
  };
}
