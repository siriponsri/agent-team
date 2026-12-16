import { readFileSync, realpathSync, statSync } from "node:fs";
import { check } from "./schedule.ts";

export type Scope = Record<"source"|"kind"|"model"|"build"|"revision"|"uuid",string>;
export type Policy = {allowVerifiedIdle?:boolean; scope: Scope; minSamples:number; maxAgeMs:number; maxQAms:number; windowMs:number};
export function validateDr(x: any, c:Policy, now=Date.now()) {
  check(x?.schema==="dr-qa/v1" && x.complete===true, "DR incomplete");
  for(const k of ["source","kind","model","build","revision","uuid"] as const){
    check(typeof c.scope?.[k]==="string" && c.scope[k].trim().length>0 && x[k]===c.scope[k],"DR scope");
  }
  check(/^GPU-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x.uuid),"DR UUID");
  check(Number.isSafeInteger(x.at) && Number.isSafeInteger(c.maxAgeMs) &&
    c.maxAgeMs>0 && x.at<=now && now-x.at<=Math.min(10000,c.maxAgeMs),"DR stale");
  check(c.windowMs===300000 && x.windowMs===c.windowMs &&
    Number.isSafeInteger(c.minSamples) && c.minSamples>=20,"DR policy");
  const n=x.successfulSamples;
  check([n,x.requests,x.errors,x.oom,x.queued,x.ready,x.running,x.unresolved].every(
    v=>Number.isSafeInteger(v)&&v>=0),"DR unknown counts");
  if(c.allowVerifiedIdle===true && n===0){
    check(now-x.at<=3000 && x.verifiedIdle===true && x.requests===0 && x.p95===null && x.errorRatePct===null &&
      x.errors===0 && x.oom===0 && x.healthy===true && x.drain===false &&
      [x.queued,x.ready,x.running,x.unresolved].every(v=>v===0),"DR not idle");
    return {at:x.at,samples:0,windowMs:x.windowMs,p95:null,errors:0,oom:0,drain:false,
      source:x.source,scope:c.scope,status:"verified-idle",verifiedIdle:true,complete:true,healthy:true,
      requests:x.requests,successfulSamples:n,errorRatePct:x.errorRatePct,
      queued:x.queued,ready:x.ready,running:x.running,unresolved:x.unresolved};
  }
  check(n>=c.minSamples && x.requests===n+x.errors && x.errorRatePct===0 &&
    x.errors===0 && x.oom===0 && x.drain===false && x.healthy===true &&
    [x.queued,x.ready,x.running,x.unresolved].every(v=>v===0),"DR blocked");
  check(Number.isFinite(x.p95)&&x.p95>0&&Number.isFinite(c.maxQAms)&&
    c.maxQAms>0&&x.p95<=c.maxQAms,"DR latency");
  return {at:x.at,samples:n,windowMs:x.windowMs,p95:x.p95,errors:x.errors,
    oom:x.oom,drain:x.drain,source:x.source,scope:c.scope,status:"healthy"};
}
export async function fetchDr(c:Policy & {url:string;tokenFile:string}){
  const u=new URL(c.url);
  check(u.origin==="http://127.0.0.1:"+u.port && u.pathname==="/dr-qa/metrics" &&
    !u.search && !u.hash && !u.username && !u.password,"DR private URL");
  const st=statSync(c.tokenFile);
  check(realpathSync(c.tokenFile)===c.tokenFile && st.uid===0 && st.isFile() &&
    (st.mode&0o077)===0,"DR credential permissions");
  const key=readFileSync(c.tokenFile,"utf8").trim();
  check(key.length>=32 && !/\s/.test(key),"DR credential");
  const r=await fetch(u,{redirect:"error",signal:AbortSignal.timeout(3000),
    headers:{Authorization:"Bearer "+key}});
  if(r.status!==200 || !r.body){await r.body?.cancel();throw Error("DR unavailable")}
  const reader=r.body.getReader();
  const chunks:Buffer[]=[];
  let size=0;
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      check(size<65536,"DR oversized");
      chunks.push(Buffer.from(value));
    }
  }finally{await reader.cancel()}
  return validateDr(JSON.parse(Buffer.concat(chunks).toString("utf8")),c);
}

