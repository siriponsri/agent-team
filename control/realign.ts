import {readFileSync,existsSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {z} from 'zod'
const hex=z.string().regex(/^[0-9a-f]{64}$/)
const read=(path:string)=>JSON.parse(readFileSync(path,'utf8'))
export function bind(p:any,r:any,now=Date.now()){
 if(!hex.safeParse(p.digest).success||p.digest!==r.digest||p.id!==r.id||!r.ready||!Number.isSafeInteger(r.at)||now-r.at>10000||r.at>now||!r.model||!(r.context>=2048))throw Error('GPU_BLOCKED admission')
 return {id:r.id,profile_id:r.id,digest:r.digest,model:r.model,context:r.context,artifact_digest:r.artifact_digest,runtime_digest:r.runtime_digest,parser:r.parser,template_digest:r.template_digest,adopted:true,concurrency:1,qualification:'qualified'}
}
export function active(){
 if(!existsSync('/policy/adopt.json'))return null
 return bind(read('/policy/adopt.json'),read('/monitor/adoption.json'))
}
export function pinned(m:any){
 const p=active()
 if(!p||m.digest!==p.digest||m.model!==p.model||m.profile_id!==p.id)throw Error('GPU_BLOCKED changed')
 return p
}
export function fleet(){
 try{
 const data=read('/monitor/fleet.json')
 let a
 try{a=read('/monitor/adoption.json')}catch{}
 const now=Date.now()
 return {...data,age:now-data.at,stale:now-data.at>30000||data.at>now,lease:a?.lease,lastRequestMs:a?.last,admitted:!!activeSafe()}
 }catch{return {services:[],stale:true,admitted:false}}
}
function activeSafe(){try{return active()}catch{return null}}
const id=z.string().regex(/^[A-Za-z0-9_.-]{1,96}$/)
const item=z.strictObject({kind:z.enum(['shared-policy','project','ai-memory','skill','task']),workspace:id,role:id,source:id,version:hex,text:z.string().min(1).max(4096),expires:z.number().int(),job:id.optional()})
export function scoped(rows:unknown,workspace:string,role:string,job:string,now=Date.now()){
 return z.array(item).max(256).parse(rows).filter(x=>x.workspace===workspace&&x.role===role&&x.expires>now&&(x.kind!=='task'||x.job===job)&&createHash('sha256').update(x.text).digest('hex')===x.version).slice(0,4)
}
export function knowledge(workspace:string,role:string,job:string){
 const path='/policy/knowledge.json'
 return existsSync(path)?scoped(read(path),workspace,role,job):[]
}
const policy=z.strictObject({revision:hex,profiles:z.record(id,id),maxTools:z.number().int().positive(),skill:id.optional()})
export function plan(goal:string,preset:string,input:unknown,base:number){
 const cfg=policy.safeParse(input)
 const kind=preset==='review'?'review':/schema|migration|security|สิทธิ์|database/i.test(goal)?'risk':/frontend|interface|หน้าเว็บ|css/i.test(goal)?'ui':'general'
 if(!cfg.success)return {kind:'baseline',profiles:{} as Record<string,string>,maxTools:base,revision:null,skill:undefined}
 return {kind,revision:cfg.data.revision,profiles:cfg.data.profiles,maxTools:Math.min(base,cfg.data.maxTools),skill:cfg.data.skill}
}
export function adaptive(goal:string,preset:string,base:number){
 const p='/policy/router.json'
 return plan(goal,preset,existsSync(p)?read(p):null,base)
}
export function view(j:any,format:string,events:any[],cursor:number){
 const done=['completed','failed','cancelled'].includes(j.state)
 const state=({completed:'completed',failed:'failed',cancelled:'canceled',queued:'submitted',blocked_runner:'input-required'} as Record<string,string>)[j.state]??'working'
 const end=cursor>=j.latest_event_seq&&done
 if(format==='a2a')return {id:j.job_id,contextId:j.session_id,status:{state},artifacts:j.artifacts,history:events,cursor}
 return {runId:j.job_id,threadId:j.session_id,cursor,events:[...events.map(e=>({type:'CUSTOM',name:e.type??'job.event',value:e})),...(end?[{type:j.state==='completed'?'RUN_FINISHED':'RUN_ERROR',runId:j.job_id,threadId:j.session_id,message:j.state}]:[])]}
}
export function executionBinding(target:string,workspace:string){
 const f='/policy/locations.json'
 const row=existsSync(f)?read(f)[target]:null
 if(row&&(row.workspace!==workspace||!['notebook','server'].includes(row.location)))throw Error('Location binding mismatch')
 return {runner_id:target,workspace_id:workspace,location:row?.location??'selected-runner'}
}
