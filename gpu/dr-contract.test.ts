import {test} from "node:test";
import assert from "node:assert/strict";
import {validateDr,fetchDr} from "./dr-contract.ts";
const scope={source:"fixture",kind:"fixture",model:"sample",build:"one",revision:"two",uuid:"GPU-12345678-abcd-abcd-abcd-123456789012"};
const c={scope,minSamples:20,maxAgeMs:10000,maxQAms:300,windowMs:300000};
const x={...scope,schema:"dr-qa/v1",at:500000,windowMs:300000,requests:20,successfulSamples:20,errors:0,errorRatePct:0,p95:150,oom:0,drain:false,healthy:true,complete:true,queued:0,ready:0,running:0,unresolved:0};
test("synthetic verified scope at age boundary",()=>assert.equal(validateDr(x,c,510000).samples,20));
for(const k of Object.keys(x))test("unknown "+k,()=>assert.throws(()=>validateDr({...x,[k]:null},c,500000)));
for(const [k,v] of Object.entries({source:"other",revision:"r2",uuid:"other",queued:1,ready:1,running:1,unresolved:1,complete:false,healthy:false,oom:1,errors:1,errorRatePct:1,drain:true,p95:301,requests:22,windowMs:1,at:500001}))
  test("reject "+k,()=>assert.throws(()=>validateDr({...x,[k]:v},c,500000)));
test("cannot dilute floor",()=>{
  assert.throws(()=>validateDr({...x,requests:19,successfulSamples:19},c,500000));
  assert.throws(()=>validateDr(x,{...c,maxAgeMs:12000},510001));
  assert.throws(()=>validateDr(x,{...c,minSamples:1},500000));
});
test("reject external URL before reading credential",async()=>await assert.rejects(fetchDr({...c,url:"https://example.invalid/dr-qa/metrics",tokenFile:"absent"}),/DR private URL/));


const idle={...x,verifiedIdle:true,requests:0,successfulSamples:0,p95:null,errorRatePct:null};
const allowed={...c,allowVerifiedIdle:true};
test("idle requires opt in",()=>assert.throws(()=>validateDr(idle,c,500000)));
test("idle no latency",()=>{
 const y=validateDr(idle,allowed,500000);
 assert.equal(y.status,"verified-idle");assert.equal(y.p95,null);
});
for(const [k,v] of Object.entries({requests:1,successfulSamples:1,p95:0,queued:1,ready:1,running:1,unresolved:1,
 errors:1,oom:1,drain:true,complete:false,healthy:false,at:489999,uuid:"bad",windowMs:1000}))
 test("idle blocks "+k,()=>assert.throws(()=>validateDr({...idle,[k]:v},allowed,500000)));
for(const k of Object.keys(idle)) test("idle missing "+k,()=>assert.throws(()=>validateDr({...idle,[k]:undefined},allowed,500000)));
test("idle option keeps busy minimum",()=>assert.throws(()=>validateDr({...x,requests:19,successfulSamples:19},allowed,500000)));

test("verified idle expires after three seconds",()=>{
 assert.equal(validateDr(idle,allowed,idle.at+3000).status,"verified-idle");
 assert.throws(()=>validateDr(idle,allowed,idle.at+3001));
});
