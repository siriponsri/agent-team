import { check, hex, type Profile } from "./schedule.ts";
import { readFileSync } from "node:fs";
export const taskIds = [
  "focused-repair",
  "full-stack-feature",
  "frontend",
  "backend",
  "review",
  "research-code",
];
type Task = {
  id: string;
  accepted: boolean;
  retries: number;
  elapsedMs: number;
  corrections: number;
  receipt: string;
};
type Evidence = {
  profileHash: string;
  tasks: Task[];
  errors: number;
  oom: number;
  baselineMs: number;
  coexistenceMs: number;
  peakMiB: Record<string, number>;
  ramMiB: number;
  prefillTps: number;
  decodeTps: number;
  ttftMs: number;
  toolMs: number;
  operatorLog: string;
  placement: boolean;
  cancel: boolean;
  toolRoundTrip: boolean;
  qaRelease: boolean;
  vision: boolean;
  context: number;
  concurrency: number;
  approved: boolean;
};
export function fingerprint(p: Profile) {
  const { digest, enabled, proof, ...spec } = p;
  return hex(JSON.stringify(spec));
}
export function evaluate(p: Profile, e: Evidence) {
  const positive = (n: number) => Number.isFinite(n) && n > 0;
  const receipt = (s: string) => /^[a-f0-9]{64}$/.test(s);
  check(
    fingerprint(p) === e.profileHash && e.approved === true,
    "report approval/binding",
  );
  check(
    e.errors === 0 &&
      e.oom === 0 &&
      e.coexistenceMs <= p.maxQAms &&
      e.baselineMs <= p.maxQAms,
    "QA budget",
  );
  check(
    [
      e.baselineMs,
      e.coexistenceMs,
      e.ramMiB,
      e.prefillTps,
      e.decodeTps,
      e.ttftMs,
      e.toolMs,
    ].every(positive),
    "measurements",
  );
  check(
    e.context === p.context &&
      p.concurrency === e.concurrency &&
      e.ramMiB <= p.ramPeak &&
      p.devices.every(
        (d) => positive(e.peakMiB[d.uuid]!) && e.peakMiB[d.uuid]! <= d.peak,
      ),
    "peak",
  );
  check(
    e.placement === true &&
      e.cancel === true &&
      e.toolRoundTrip === true &&
      e.qaRelease === true &&
      (!p.vision || e.vision === true) &&
      receipt(e.operatorLog),
    "runtime tests",
  );
  check(
    taskIds.every((id) =>
      e.tasks.some(
        (t) =>
          t.id === id &&
          t.accepted === true &&
          receipt(t.receipt) &&
          positive(t.elapsedMs) &&
          [t.retries, t.corrections].every(
            (n) => Number.isSafeInteger(n) && n >= 0,
          ),
      ),
    ),
    "incomplete task suite",
  );
}
if (import.meta.main) {
  const [file, id, report] = process.argv.slice(2);
  const p: Profile = JSON.parse(readFileSync(file, "utf8")).find(
    (x: Profile) => x.id === id,
  );
  check(p, "profile missing");
  console.log("profileHash", fingerprint(p));
  if (report) {
    const raw = readFileSync(report, "utf8");
    evaluate(p, JSON.parse(raw));
    console.log("report", hex(raw));
  }
}
