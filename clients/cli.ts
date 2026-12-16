import {
  api,
  artifact,
  binding,
  job,
  cancel,
  events,
  resolveDecision,
  id,
} from "./api.ts";
import { randomUUID } from "node:crypto";
const [cmd, a, b, c, d] = process.argv.slice(2);
const key = process.env.TEAM_REQUEST_ID ?? randomUUID();
async function run() {
  switch (cmd) {
    case "jobs":
    case "targets":
    case "workspaces":
    case "presets":
    case "capabilities":
      return api(cmd + (a ? "?cursor=" + encodeURIComponent(a) : ""));
    case "enroll":
      return api("runner-enrollments", {}, key);
    case "submit":
      return api("jobs", { ...binding(), goal: a }, key);
    case "artifact":
      return artifact(a, b);
    case "show":
      return api(job(a));
    case "cancel":
      return cancel(a, key);
    case "events":
      return events(a, Number(b ?? 0));
    case "message":
      return api(job(a) + "/messages", { content: b }, key);
    case "decide":
      return resolveDecision(a, id(b), c, Number(d), key);
    case "artifacts":
    case "tasks":
    case "operations":
    case "sessions":
    case "decisions":
      return api(job(a) + "/" + cmd);
    default:
      throw Error(
        "Use jobs|targets|workspaces|presets|capabilities|enroll|submit GOAL|show JOB|message JOB TEXT|cancel JOB|events JOB [SEQ]|decide JOB DECISION ACTION REV|artifact JOB ARTIFACT|artifacts|tasks|operations|sessions|decisions JOB",
      );
  }
}
try {
  console.log(JSON.stringify(await run(), null, 2));
} catch (e) {
  console.error(String(e), "request key", key);
  process.exitCode = 1;
}
