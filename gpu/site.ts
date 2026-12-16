import {qualifyApplication} from "./journey-host.ts"
import {fingerprint} from "./qualification.ts"
import {capture} from "./diagnostics.ts"
import { existsSync, appendFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { check, ENGINE, hex, getProfile, validate, admit } from "./schedule.ts";
import {
  inspect,
  json,
  atomic,
  plan,

  read,
  type Allocation,
} from "./resource.ts";
import {
  launch,
  release,
  entries,
  monitor,
  verifyBundle,
  tick,
  dir,
} from "./host.ts";
import { select } from "./artifacts.ts";
import { put, runTrial, verifyReport } from "./trials.ts";
import { evaluate } from "./qualification.ts";
const [cmd, path, id] = process.argv.slice(2);
const evidence = dir + "/evidence",
  policyFile = dir + "/config/profiles.json";
const dbPath = dir + "/state/residency-lock.db";
async function exclusive<T>(fn: () => Promise<T> | T) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA busy_timeout=15000; BEGIN IMMEDIATE");
    return await fn();
  } finally {
    db.close();
  }
}
function settings() {
  const site = json(path),
    rp = site.resource_policy;
  const cfg = json(rp.qa_probe_config),
    budget = json(rp.qa_budget_manifest),
    owners = json(rp.unrelated_workload_ownership_inventory);
  const policy = { ...budget, ...rp, knownPids: [],ownerRegistry:owners.registry };
  check(
    site.ssh.enrollment_id === hex(read("/etc/machine-id").trim()) &&
      Array.isArray(owners.knownPids) && owners.knownPids.length===0 &&
      budget.maxQAms > 0 &&
      budget.maxDegradationPercent >= 0 &&
      Number.isFinite(budget.maxDegradationPercent) &&
      site.paths.durable_root === dir &&
      rp.qa_priority === true,
    "site policy",
  );
  const dr = json("/etc/agent-team/dr-policy.json");
  check(Number.isFinite(dr.maxPsi) && dr.maxPsi >= 0 && dr.maxPsi <= 100 &&
    Number.isFinite(policy.maxPsi) && policy.maxPsi >= 0, "DR pressure policy");
  policy.maxPsi = Math.min(policy.maxPsi, dr.maxPsi);
  const binding = hex(JSON.stringify({ site, cfg, budget, owners, dr }));
  const probe = { ...cfg.probe, maxQAms: budget.maxQAms, dr };
  const image = existsSync(dir + "/config/engine.id")
    ? read(dir + "/config/engine.id").trim()
    : null;
  const profiles: Allocation[] = cfg.profiles.map((r: any) => {
    check(
      /^[A-Za-z0-9_-]{1,64}$/.test(r.id) && r.parser === "llama.cpp-jinja",
      "profile identity",
    );
    const p = {
      ...r,
      enabled: false,
      engine: ENGINE,
      binding,
      image,
      manifest: select(r.model, r.vision).manifest,
      maxQAms: budget.maxQAms,
      proof: {
        topology: budget.topologyVerified,
        bandwidth: budget.bandwidthVerified,
      },
    };
    return { ...p, digest: hex(JSON.stringify(p)) };
  });
  check(
    new Set(profiles.map((p) => p.id)).size === profiles.length,
    "duplicate profile",
  );
  return { binding, policy, probe, profiles, budget, image };
}
import {fetchDr} from './dr-contract.ts'
import {statSync,realpathSync} from 'node:fs'
async function observe(probe:any){
  const path='/etc/agent-team/dr-policy.json'
  const load=()=>{
    const st=statSync(path)
    check(st.uid===0 && st.isFile() && realpathSync(path)===path && !(st.mode&0o022),'DR policy permissions')
    const policy=json(path)
    check(policy.maintenanceHold===false && JSON.stringify(policy)===JSON.stringify(probe.dr),'DR maintenance or policy change')
    return policy
  }
  const policy=load()
  const qa=await fetchDr({...policy.probe,allowVerifiedIdle:false,maxQAms:Math.min(policy.probe.maxQAms,probe.maxQAms),
    minSamples:Math.max(20,policy.probe.minSamples,probe.minSamples),
    maxAgeMs:Math.min(10000,policy.probe.maxAgeMs,probe.maxAgeMs)})
  check(JSON.stringify(load())===JSON.stringify(policy),'DR policy drift')
  const p95 = qa.p95
  if (typeof p95 !== 'number' || !Number.isFinite(p95) || qa.status !== 'healthy') throw Error('managed QA requires active samples')
  return {...qa,p95,status:'healthy' as const}
}
async function stableQA() {
  const { probe } = settings();
  const a = await observe(probe);
  check(a.status === "healthy", "QA " + a.status);
  return a;
}
async function waitUntil<T>(fn: () => T | undefined, timeout = 650000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const r = fn();
    if (r) return r;
    await wait(500);
  }
  throw Error("GPU_BLOCKED reconciliation timeout");
}
const live = monitor + "live-" + id + ".json";
async function stop() {
  await exclusive(() => release(id));
  await waitUntil(
    () => !entries().some((r) => r.p.id === id && r.state !== "released"),
    65000,
  );
}
async function main() {
  if (cmd === "supervise") {
    let running = true;
    for (const sig of ["SIGINT", "SIGTERM"])
      process.on(sig, () => {
        running = false;
      });
    do {
      try {
        const s = settings();
        const qa = await observe(s.probe).catch(() => ({
          at: 0,
          drain: true,
          status: "unavailable",
        }));
        atomic(monitor + "qa.json", qa);
        await exclusive(() => tick(s.policy, qa, s.binding));
      } catch {
        await exclusive(() => tick({}, { at: 0, drain: true }, "")).catch(
          () => {},
        );
        console.error("GPU observer cycle blocked");
      }
      await wait(1000);
    } while (running);
    await exclusive(() => tick({}, { at: 0, drain: true }, "")).catch(() => {});
    return {};
  }
  if (cmd === "stop") {
    await stop();
    return {};
  }
  const { probe, binding, policy, profiles, budget, image } = settings();
  if (cmd === "observe") {
    const qa = await observe(probe);
    atomic(monitor + "qa.json", qa);
    check(!qa.drain, "QA " + qa.status);
    return { qa };
  }
  if (cmd === "plan") {
    const qa = await stableQA();
    const inventory = inspect(qa, "/data");
    check(profiles.length, "no candidate");
    return {
      binding,
      inventory,
      enginePending: !image,
      candidates: profiles.map((p) => plan([p], inventory, policy, {}, true)),
    };
  }
  const candidate = profiles.find((p) => p.id === id);
  check(candidate && image, "unknown profile or image");
  if (cmd === "health") {
    const p = getProfile(id) as Allocation;
    check(p.digest && p.binding === binding, "stale site");
    admit(p, json(live));
    return { profile_id: id, digest: p.digest };
  }
  check(cmd === "trial" || cmd === "activate", "unknown command");
  const trial = cmd === "trial";
  const p = trial ? candidate : (getProfile(id) as Allocation);
  check(p.binding === binding && p.image === image, "policy changed");
  validate(p, trial);
  if (!trial) verifyReport(evidence, p);
  if (
    trial &&
    existsSync(policyFile) &&
    json(policyFile).some((x: any) => x.id === id)
  ) {
    const prior = getProfile(id) as Allocation;
    check(
      prior.binding === binding && prior.image === image,
      "profile revision required",
    );
    verifyReport(evidence, prior);
    return {
      profile_id: prior.id,
      digest: prior.digest,
      report: prior.proof.report,
      reused: true,
    };
  }
  await verifyBundle(p);
  const baseline = await stableQA();
  await exclusive(() => {
    check(settings().binding === binding, "policy changed");
    launch(p, policy, baseline);
  });
  const sample = () => (existsSync(live) ? json(live) : {});
  const t = await waitUntil(() => {
    const x = sample();
    return x.resident === p.digest && Date.now() - x.at < 5000 ? x : null;
  });
  admit(p, t, Date.now(), "generate", trial);
  if (!trial)
    return {
      profile_id: p.id,
      model: p.model,
      artifact_digest: p.manifest,
      runtime_digest: p.image.slice(7),
      template_digest: p.template,
      parser: p.parser,
    };
  const ac = new AbortController();
  const samples = [t];
  const timer = setInterval(() => {
    try {
      const x = sample();
      admit(p, x, Date.now(), "watch", true);
      check(x.nonce === t.nonce, "switched trial");
      if (x.at !== samples.at(-1).at) samples.push(x);
    } catch {
      ac.abort();
    }
  }, 1000);
  const { digest, ...profile } = { ...p, template: t.template };
  let report;
  try {
    report = await runTrial(
      { ...profile, digest },
      t.origin,
      evidence,
      () => samples,
      baseline.p95,
      ac.signal,
    );
    check(!ac.signal.aborted, "trial interrupted");
    Object.assign(report,{operatorDiagnostics:put(evidence,capture(p,t.nonce))})
  } finally {
    clearInterval(timer);
    await stop();
  }
  Object.assign(report,{application:qualifyApplication(evidence, fingerprint(profile as Allocation))})
  report.qaRelease = entries().some(
    (r) => r.nonce === t.nonce && r.state === "released",
  );
  report.approved =
    budget.allowPromotion === true &&
    report.coexistenceMs <=
      baseline.p95 * (1 + budget.maxDegradationPercent / 100);
  const hash = put(evidence, report);
  const row = {
    ...profile,
    enabled: true,
    proof: {
      ...p.proof,
      report: hash,
      measuredSlots: p.concurrency,
      qa: true,
      sm70: true,
      recovery: true,
      tools: true,
    },
  };
  const saved = { ...row, digest: hex(JSON.stringify(row)) };
  evaluate(saved, report);
  verifyReport(evidence, saved);
  await exclusive(() => {
    const all = existsSync(policyFile) ? json(policyFile) : [];
    const existing = all.find((x: any) => x.id === p.id);
    check(
      !existing || hex(JSON.stringify(existing)) === saved.digest,
      "immutable profile ID already used",
    );
    if (!existing) atomic(policyFile, [...all, row]);
  });
  return { profile_id: p.id, report: hash, digest: saved.digest };
}
main()
  .then((x) => console.log(JSON.stringify({ ok: true, ...x })))
  .catch(async (e) => {
    if (
      cmd === "trial" &&
      entries().some(
        (r) => r.p.id === id && !r.p.enabled && r.state !== "released",
      )
    )
      await stop().catch(() => {});
    const reason = e.message?.startsWith("GPU_BLOCKED")
      ? e.message
      : "site operation blocked";
    if (cmd === "trial")
      appendFileSync(
        evidence + "/trial-errors.jsonl",
        JSON.stringify({ at: Date.now(), id, reason }) + "\n",
      );
    console.error(JSON.stringify({ ok: false, reason }));
    process.exitCode = 1;
  });
