import {visual,verifyVisual} from "./visual.ts"
import {verifyJourney,recordAttempt} from "./journey-proof.ts"
import { probe as roundTrip } from "./probe.ts";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { cases, run } from "./task-runner.ts";
import { atomic, read } from "./resource.ts";
import { check, hex, type Profile } from "./schedule.ts";
import { evaluate, fingerprint } from "./qualification.ts";
export function put(root: string, value: unknown) {
  const h = hex(JSON.stringify(value));
  atomic(root + "/" + h + ".json", value);
  return h;
}
export function resolveEvidence(root: string, h: string) {
  check(/^[a-f0-9]{64}$/.test(h), "evidence key");
  const raw = read(root + "/" + h + ".json");
  check(hex(raw) === h, "evidence tampering");
  return JSON.parse(raw);
}
export function verifyReport(root: string, p: Profile) {
  const report = resolveEvidence(root, p.proof.report);
  evaluate(p, report);
  if('binding' in p){
   const j=resolveEvidence(root,report.application)
   verifyJourney(root,j,fingerprint(p),j.session)
   const record=JSON.parse(read(root+"/attempt-"+j.session+".json"))
   check(record.profileHash===fingerprint(p)&&record.stage==="application"&&record.id===j.session&&record.status==="COMPLETED"&&record.receipt===report.application,"journey origin")
   const diag=resolveEvidence(root,report.operatorDiagnostics)
   check(diag.image===p.image&&diag.engine===p.engine&&diag.sm==='70'&&diag.layers[0]>0&&diag.observed.length===p.devices.length&&p.devices.every(d=>diag.observed.some((g:string[])=>g[0]===d.uuid&&g[1]==='7.0')),'operator diagnostic binding')
  }
  const raw = resolveEvidence(root, report.operatorLog);
  if(p.vision)verifyVisual(raw.visual,fingerprint(p))
  check(
    raw.profileHash === fingerprint(p) &&
      raw.stream.cancel &&
      raw.probe.includes("round-trip PASS") &&
      raw.samples.length >= 2,
    "measurement references",
  );
  check(report.tasks.length === cases.length, "task count");
  for (const t of report.tasks) {
    const data = resolveEvidence(root, t.receipt);
    check(
      data.profileHash === report.profileHash &&
      data.tool_receipts?.length===2&&data.tool_receipts[0].id!==data.tool_receipts[1].id&&data.tool_receipts[0].status===1&&data.tool_receipts[1].status===data.exit&&
        data.id === t.id &&
        data.accepted &&
        run(report.tasks.indexOf(t), data.answer).accepted &&
        (t.id === "review"
          ? !data.diff && data.exit === 1
          : data.diff && data.exit === 0),
      "missing assertion",
    );
  }
}
async function measure(
  p: Profile,
  origin: string,
  root: string,
  sample: () => any,
  baselineMs: number,
  signal: AbortSignal,
) {
  const profileHash = fingerprint(p);
  const request = async (text: string, stream = false) => {
    const r = await fetch(origin + "/v1/chat/completions", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(180000)]),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: p.model,
        stream,
        messages: [{ role: "user", content: text }],
        temperature: 0,
        max_tokens: 256,
      }),
    });
    check(r.ok && r.body, "trial request");
    return r;
  };
  const images=p.vision?await visual(origin,p.model,profileHash,signal):null;
  const started = performance.now();
  const stream = await request("repeat this phrase 80 times: NVIDIA GPU", true);
  const reader = stream.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let token = false;
  while (!token) {
    const chunk = await reader.read();
    check(!chunk.done && text.length < 65536, "partial stream");
    text += decoder.decode(chunk.value, { stream: true });
    for (const line of text.split("\n").slice(0, -1)) {
      if (!line.startsWith("data: ")) continue;
      const msg = JSON.parse(line.slice(6));
      const content = msg.choices?.[0]?.delta?.content;
      if (typeof content === "string" && content.length) {
        token = true;
        break;
      }
    }
  }
  const ttftMs = performance.now() - started;
  await reader.cancel();
  let canceled = false;
  for (let i = 0; i < 20 && !canceled; i++) {
    const slots: any = await (
      await fetch(origin + "/slots", {
        redirect: "error",
        signal: AbortSignal.timeout(1000),
      })
    ).json();
    canceled =
      slots.length === p.concurrency &&
      slots.every((s: any) => s.is_processing === false);
    if (!canceled) await new Promise((r) => setTimeout(r, 250));
  }
  check(canceled, "cancellation not confirmed");
  const startTool = performance.now();
  const probe = await roundTrip(origin, p.model);
  const toolMs = performance.now() - startTool;
  const timings = JSON.parse(probe.split("\n")[0]).timings;
  const concurrent = await Promise.all(
    Array.from({ length: p.concurrency }, async () => {
      const r = await request(
        " x".repeat(Math.max(8, p.context - 512)) + "\nReply with only 17",
      );
      const value: any = await r.json();
      check(
        value.choices[0].message.content.trim() === "17" &&
          value.usage.prompt_tokens >= p.context * 0.6,
        "context continuation",
      );
      return value.usage;
    }),
  );
  const tasks = [];
  for (const [i, [prompt, file, expected]] of cases.entries()) {
    const start = performance.now();
    const r: any = await (
      await request(
        prompt +
          ". Return only JSON for " +
          file +
          ". Shape example " +
          expected
            .replace(/\d/g, "0")
            .replace(/active/g, "inactive")
            .replace(/บันทึก/g, "text"),
      )
    ).json();
    const answer = r.choices[0].message.content;
    check(typeof answer === "string" && answer.length < 4096, "answer");
    const out = JSON.parse(
      execFileSync(
        process.execPath,
        [
          fileURLToPath(new URL("./task-runner.ts", import.meta.url)),
          String(i),
          answer,
        ],
        { encoding: "utf8", timeout: 15000 },
      ),
    );
    const receipt = put(root, { ...out, profileHash });
    tasks.push({
      id: out.id,
      receipt,
      accepted: out.accepted,
      elapsedMs: performance.now() - start,
      retries: 0,
      corrections: 0,
    });
  }
  const samples = sample();
  check(samples.length >= 2, "insufficient coexistence samples");
  const latest = samples.at(-1);
  const peakMiB = Object.fromEntries(
    p.devices.map((d) => [
      d.uuid,
      Math.max(
        ...samples.map(
          (x: any) => x.devices.find((g: any) => g.uuid === d.uuid).owned,
        ),
      ),
    ]),
  );
  const operatorLog = put(root, {
    visual:images,
    samples,
    probe,
    profileHash,
    stream: { cancel: true, ttftMs },
    concurrent,
  });
  return {
    profileHash,
    tasks,
    suite:hex(JSON.stringify(cases)),
    errors: Math.max(...samples.map((x: any) => x.qa.errors)),
    oom: Math.max(...samples.map((x: any) => x.qa.oom)),
    baselineMs,
    coexistenceMs: Math.max(...samples.map((x: any) => x.qa.p95)),
    peakMiB,
    ramMiB: latest.peak,
    prefillTps: timings.prompt_per_second,
    decodeTps: timings.predicted_per_second,
    ttftMs,
    toolMs,
    operatorLog,
    placement: p.devices.every((d) =>
      samples.every((x: any) =>
        x.devices.some(
          (g: any) =>
            g.uuid === d.uuid && Number.isFinite(g.owned) && g.owned > 0,
        ),
      ),
    ),
    cancel: canceled,
    toolRoundTrip: probe.includes("round-trip PASS"),
    qaRelease: false,
    vision: !!images,
    context: p.context,
    concurrency: p.concurrency,
    approved: false,
  };
}

export async function runTrial(...args:Parameters<typeof measure>){
 const a=recordAttempt(args[2],fingerprint(args[0]),'inference')
 try{
  const report=await measure(...args)
  a.finish(report.operatorLog)
  return report
 }catch(e){a.fail(e);throw e}
}
