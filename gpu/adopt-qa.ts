// Use the existing authenticated DR observer and the candidate's queue exporter.
import {fetchDr} from './dr-contract.ts'
import {createHash} from 'node:crypto'
import {readFileSync,rmSync} from 'node:fs'
import {atomic,json} from './resource.ts'
import {check} from './schedule.ts'
import {setTimeout as wait} from 'node:timers/promises'
import {statSync,realpathSync} from 'node:fs'
const [fleet,probe]=process.argv.slice(2)
function trusted(p:string){
 const st=statSync(p)
 check(st.uid===0&&realpathSync(p)===p&&!(st.mode&0o022),'telemetry permissions')
 return json(p)
}
check(probe==='/etc/agent-team/dr-policy.json','policy path')
const c=trusted(fleet),s=c.services.find((x:any)=>x.id===c.candidate)
check(process.getuid?.()===0&&c.qa.file==='/run/agent-team/qa.json'&&s.mode==='adopted','host configuration')
while(true){
 try{
  const policy=trusted(probe)
  const policyDigest=createHash('sha256').update(readFileSync(probe)).digest('hex')
  check(policy.maintenanceHold===false && policy.probe.scope.source===c.qa.source,'DR hold or source')
  const dr=await fetchDr({...policy.probe,maxQAms:Math.min(policy.probe.maxQAms,c.qa.maxP95),
    minSamples:Math.max(20,c.qa.samples,policy.probe.minSamples),
    maxAgeMs:Math.min(10000,c.qa.ageMs,policy.probe.maxAgeMs)})
  check(JSON.stringify(trusted(probe))===JSON.stringify(policy),'DR policy drift')
  const m=trusted(s.telemetry),now=Date.now()
  check(m.service===s.id&&Number.isSafeInteger(m.pid)&&m.pid>1&&Number.isSafeInteger(m.at)&&m.at<=now&&now-m.at<=c.qa.ageMs&&[m.active,m.queue].every(v=>Number.isSafeInteger(v)&&v>=0),'queue source')
  check(Array.isArray(m.instance)&&m.instance.length===3&&m.instance[0]===m.pid,'queue instance')
  atomic(c.qa.file,{...dr,policyDigest,instance:m.instance,at:Math.min(m.at,dr.at),schema:'dr-qa/v1',pid:m.pid,queue:m.queue,active:m.active})
 }catch{rmSync(c.qa.file,{force:true});console.error('QA or service telemetry unavailable')}
 await wait(1000)
}
