import {check,hash,job,type DB} from './store.ts'
import {sha} from './workflow.ts'
import {readFileSync} from 'node:fs'
// Always re-read the stored artifact bytes and accepted operations at release boundaries.
export async function lineage(c:DB,project:string,id:string){
 const j=await job(c,id)
 check(j.workspace_id===project&&j.state==='completed'&&!j.campaign,'INELIGIBLE_SOURCE',409)
 const blobs=(await c.query('select id,content,metadata from artifacts where job=$1 order by id',[id])).rows
 check(blobs.length>0&&blobs.length===j.artifacts.length&&blobs.every(b=>b.metadata.sha256===hash(b.content)&&j.artifacts.some((a:any)=>a.artifact_id===b.id&&a.sha256===b.metadata.sha256)),'SOURCE_ARTIFACT_UNAVAILABLE',409)
 const receipts=(await c.query('select o.id,o.outcome,r.digest from operations o join receipts r on o.id=r.operation where o.job=$1 order by o.id,r.seq',[id])).rows
 check(receipts.length,'SOURCE_RECEIPTS_UNAVAILABLE',409)
 const scorer=['workflow.ts','oracle.ts','acceptance.ts','campaign.ts','proof.ts'].map(p=>hash(readFileSync(new URL(p,import.meta.url))))
 return sha([project,id,j.baseline.head,j.catalog_digest,j.policy_snapshot_id,j.model_policy_snapshot_id,hash(JSON.stringify(j.models)),scorer,blobs.map(b=>[b.id,b.metadata.sha256]),receipts])
}
export async function verifySource(c:DB,e:any){
 if(e.data.job_id)check(e.data.origin===await lineage(c,e.project_id,e.data.job_id),'SOURCE_CHANGED',409)
 const {used, ...spec}=e.data
 check(sha(spec)===e.digest,'EXPERIMENT_DRIFT',409)
}
export function verifyCandidate(x:any,e:any){
 const {project_id,base,patch,source,proposal,experiment_id,reason}=x.data
 check(experiment_id===e.id&&source===e.digest&&x.digest===sha({project_id,base,patch,source,proposal,experiment_id,reason})&&x.project_id===project_id&&e.project_id===project_id,'CANDIDATE_DRIFT',409)
}
