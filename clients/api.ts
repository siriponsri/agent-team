import {explain} from "./plain.ts";
import { randomUUID, createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

export const required = (key: string) => {
  const value = process.env[key];
  if (!value?.trim()) throw Error("Missing " + key);
  return value;
};
export function id(value: string) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,180}$/.test(value))
    throw Error("Invalid identifier");
  return value;
}
export function binding() {
  return {
    target_id: id(required("TEAM_TARGET")),
    workspace_id: id(required("TEAM_WORKSPACE")),
    preset_id: id(process.env.TEAM_PRESET ?? "focused-repair"),
  };
}
function base() {
  const url = new URL(process.env.TEAM_URL ?? "http://127.0.0.1:4310");
  if (
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
    )
  )
    throw Error("TEAM_URL must be an HTTPS origin or loopback HTTP origin");
  return url.origin;
}
export async function api(
  path: string,
  body?: object,
  key: string = randomUUID(),
  method?: string,
) {
  const response = await fetch(base() + "/api/v1/" + path, {
    method: method ?? (body ? "POST" : "GET"),
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: {
      authorization: "Bearer " + required("OWNER_TOKEN"),
      "X-Team-Adapter":
        process.argv[1]?.match(/(?:^|[\\/])(cli|acp|ahp|mcp)\.[jt]s$/)?.[1] ||
        "api",
      ...(body
        ? { "content-type": "application/json", "Idempotency-Key": key }
        : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) {
    const e = await response.json().catch(() => ({}));
    throw Error(
      String(response.status) + " " + (e.error?.code ?? "API_REQUEST_FAILED"),
    );
  }
  return response.json();
}
export async function artifact(j: string, a: string) {
  const path = "artifacts/" + id(a);
  const metadata = await api(path);
  if (metadata.job_id !== id(j) || metadata.artifact_id !== a)
    throw Error("Artifact binding mismatch");
  if (!Number.isSafeInteger(metadata.size) || metadata.size > 262144)
    throw Error("Use authenticated web download for larger evidence");
  const response = await fetch(base() + "/api/v1/" + path + "/content", {
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: { authorization: "Bearer " + required("OWNER_TOKEN") },
  });
  if (!response.ok) throw Error("Evidence unavailable");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (
    bytes.length !== metadata.size ||
    createHash("sha256").update(bytes).digest("hex") !== metadata.sha256
  )
    throw Error("Artifact digest mismatch");
  const encoding =
    metadata.mime_type.startsWith("text/") ||
    metadata.mime_type === "application/json"
      ? "utf8"
      : "base64";
  return { metadata, encoding, data: bytes.toString(encoding) };
}
export const job = (j: string) => "jobs/" + id(j);
export const snapshot = (j: string) => api(job(j));
export const events = (j: string, after = 0) =>
  api(job(j) + "/events?format=json&after=" + String(after));
export const cancel = (j: string, key?: string) =>
  api(job(j) + "/cancel", {}, key);
export const resolveDecision = (
  j: string,
  d: string,
  action: string,
  expected_revision: number,
  key?: string,
) => api(job(j) + "/decisions/" + id(d), { action, expected_revision }, key);
export function summary(value: any) {
  if(["th","en"].includes(process.env.TEAM_CHAT_VIEW||""))
    return explain(value,process.env.TEAM_CHAT_VIEW!,base()+"/#jobs/"+id(value.job_id))
  const {
    job_id,
    session_id,
    state,
    goal,
    target_id,
    workspace_id,
    worktree_id,
    preset_id,
    model_profile_id,
    model_policy_id,
    mode,
    catalog_digest,
    latest_event_seq,
    decisions,
    tasks,
    artifacts,
  } = value;
  return JSON.stringify({
    job_id,
    session_id,
    state,
    goal,
    target_id,
    workspace_id,
    worktree_id,
    preset_id,
    model_profile_id,
    model_policy_id,
    mode,
    catalog_digest,
    latest_event_seq,
    decisions,
    tasks: tasks?.map(({ role, state }: any) => ({ role, state })),
    artifacts,
  });
}
export function stateDir() {
  const path =
    process.env.TEAM_CLIENT_DIR ?? join(homedir(), ".agent-team", "clients");
  mkdirSync(path, { recursive: true, mode: 0o700 });
  return path;
}
// Alias storage holds identities only. The authoritative job remains in PostgreSQL.
export class Links {
  db = new DatabaseSync(join(stateDir(), "links.sqlite"));
  space = base();
  constructor() {
    this.db.exec(
      "PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS links(origin TEXT,k TEXT,binding TEXT,j TEXT,PRIMARY KEY(origin,k))",
    );
  }
  begin(k: string, j?: string) {
    this.db
      .prepare("INSERT OR IGNORE INTO links VALUES(?,?,?,?)")
      .run(this.space, k, JSON.stringify(j ? {} : binding()), j ? id(j) : null);
  }
  current(k: string) {
    const row = this.db
      .prepare("SELECT * FROM links WHERE origin=? AND k=?")
      .get(this.space, k);
    if (!row) throw Error("Unknown adapter session");
    return row.j as string | null;
  }
  async send(k: string, text: string, key: string = randomUUID()) {
    if (!text.trim()) throw Error("Text required");
    let j = this.current(k);
    const query=text.trim().toLowerCase()
    const help=["ช่วยเหลือ","เริ่มอย่างไร","show help"].includes(query)
    const status=["ดูสถานะ","ดูผลทดสอบ","ดูผลงาน","หยุดงาน","ยกเลิกงาน","show status","cancel job","show tests","show results"].includes(query)
    if(help||(!j&&status))return process.env.TEAM_CHAT_VIEW==="en"
      ?"Describe the desired change and how to check it. No job was submitted. Use the existing conversation for previous work."
      :"บอกสิ่งที่อยากแก้และผลที่ต้องการ เช่น แก้ปุ่มบันทึกบนมือถือและทดสอบให้ด้วย ยังไม่ได้ส่งงาน หากต้องการติดตามงานเดิมให้เปิดบทสนทนาเดิม"
    if(j&&status){
      const current=await snapshot(j)
      const en=query.startsWith("show ")||query==="cancel job"
      const proof=current.verdict?.result
      return explain(current,en?"en":"th",base()+"/#jobs/"+id(current.job_id))+
        (query==="ดูผลทดสอบ"||query==="show tests"?"\n\n"+(en?"Recorded verdict: ":"ผลตรวจที่บันทึกไว้ ")+(["PASS","FAIL"].includes(proof)?proof:"NOT_RUN / UNKNOWN"):"")
    }
    if (!j) {
      if (text.startsWith("/")) throw Error("First prompt must be a goal");
      const row = this.db
        .prepare("SELECT binding FROM links WHERE origin=? AND k=?")
        .get(this.space, k)!;
      // First prompt is always retried under the session key, including after a crash.
      const created = await api(
        "jobs",
        { ...JSON.parse(String(row.binding)), goal: text },
        createHash("sha256").update(k).digest("hex"),
      );
      j = id(created.job_id);
      this.db
        .prepare("UPDATE links SET j=? WHERE origin=? AND k=?")
        .run(j, this.space, k);
    } else if (text === "/cancel") await cancel(j, key);
    else if (text.startsWith("/decision ")) {
      const match = /^\/decision ([\w-]+) (retry|cancel) (\d+)$/.exec(text);
      if (!match) throw Error("Use /decision ID retry|cancel REVISION");
      await resolveDecision(j, match[1], match[2], Number(match[3]), key);
    } else if (text.startsWith("/artifact ")) {
      return JSON.stringify(await artifact(j, text.slice(10)));
    } else if (text.startsWith("/events ")) {
      const after = Number(text.slice(8));
      if (!Number.isSafeInteger(after) || after < 0)
        throw Error("Invalid cursor");
      return JSON.stringify(await events(j, after));
    } else if (text !== "/status")
      await api(job(j) + "/messages", { content: text }, key);
    return summary(await snapshot(j));
  }
}
