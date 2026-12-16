// Operator report. Preserves failed task evidence and does not grant profile approval.
import {resolveEvidence} from './trials.ts'
import {taskIds} from './qualification.ts'
import {check,hex} from './schedule.ts'
import {cases,run} from './task-runner.ts'
export function compare(root:string,a:string,b:string){
 const seen=new Set<string>()
 const arms=[a,b].map(id=>{
  const r=resolveEvidence(root,id)
  check(/^[a-f0-9]{64}$/.test(r.profileHash)&&r.suite===hex(JSON.stringify(cases))&&r.tasks.length===taskIds.length,'fixed suite')
  const rows=taskIds.map((name,i)=>{
   const t=r.tasks[i]
   check(t.id===name&&Number.isFinite(t.elapsedMs)&&t.elapsedMs>0&&[t.retries,t.corrections].every(n=>Number.isSafeInteger(n)&&n>=0)&&!seen.has(t.receipt),'accounting')
   seen.add(t.receipt)
   const x=resolveEvidence(root,t.receipt)
   check(x.id===name&&x.profileHash===r.profileHash&&typeof x.accepted==='boolean'&&x.accepted===t.accepted,'receipt binding')
   if(x.accepted){
    const verified=run(i,x.answer)
    check(verified.accepted&&verified.exit===x.exit&&verified.diff===x.diff,'rerun')
   }
   return {id:name,success:x.accepted,acceptedChange:x.accepted&&!!x.diff,receipt:t.receipt,ms:t.elapsedMs,retries:t.retries,humanCorrections:t.corrections}
  })
  const sum=(key:'ms'|'retries'|'humanCorrections')=>rows.reduce((s,x)=>s+x[key],0)
  return {report:id,profile:r.profileHash,rows,success:rows.filter(x=>x.success).length,acceptedChanges:rows.filter(x=>x.acceptedChange).length,failed:rows.filter(x=>!x.success).map(x=>x.id),totalTaskMs:sum('ms'),retries:sum('retries'),humanCorrections:sum('humanCorrections')}
 })
 check(arms[0].profile!==arms[1].profile,'same profile')
 return {baseline:arms[0],candidate:arms[1]}
}
if(import.meta.main)console.log(JSON.stringify(compare(process.argv[2],process.argv[3],process.argv[4]),null,2))
