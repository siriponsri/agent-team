import {z} from "zod"
import {check,canonical,hash} from "./store.ts"
const role=z.enum(['main','planner','frontend','backend','reviewer','reporter'])
const code=z.string().regex(/^[A-Za-z0-9._-]{1,96}$/)
export const design=z.strictObject({version:z.literal(1),nodes:z.array(z.strictObject({
  role,needs:z.array(role).max(5),required_tools:z.array(code).max(24).default([]),
  writer:z.enum(['frontend','backend']).optional()
})).min(2).max(6), repairs:z.number().int().min(0).max(4), parallel:z.boolean()})
export function sealPlan(input:unknown,roles:string[],allowed:(role:string,tool:string)=>boolean){
 const plan=design.parse(input)
 const ordered=new Set<string>(), writers=new Set<string>()
 const nodes=plan.nodes.map((n,i)=>{
   check(n.role===roles[i]&&!ordered.has(n.role),'UNKNOWN_NODE')
   check(new Set(n.needs).size===n.needs.length&&n.needs.every(d=>ordered.has(d))&&(i===0?!n.needs.length:n.needs.length>0),'INVALID_EDGE')
   check(n.required_tools.every(tool=>allowed(n.role,tool)),'UNAVAILABLE_TOOL')
   const write=['frontend','backend'].includes(n.role)
   check(write? n.writer===n.role && !writers.has(n.writer) : !n.writer,'WRITER_CONFLICT')
   if(n.writer)writers.add(n.writer)
   const parents=n.needs.map(d=>'handoff.v1/'+d)
   ordered.add(n.role)
   return {...n,inputs:parents,output:'handoff.v1/'+n.role,contract:n.role==='reviewer'?'combined-test':n.role==='reporter'?'receipts':'handoff',isolated:write&&roles.includes('frontend')&&roles.includes('backend')}
 })
 check(nodes.length===roles.length&&nodes[0].role==='main'&&nodes.at(-1)?.role==='reporter','ACCEPTANCE_UNREACHABLE')
 function ancestors(key:string):Set<string>{
   const out=new Set<string>()
   for(const dep of nodes.find(v=>v.role===key)?.needs??[]){out.add(dep);for(const t of ancestors(dep))out.add(t)}
   return out
 }
 check(ancestors("reporter").size===roles.length-1,'UNREACHABLE_NODE')
 for(const w of writers)check(ancestors('reviewer').has(w)&&(!ordered.has('planner')||ancestors(w).has('planner')),'BYPASS_REVIEW')
 check(!writers.size||nodes.at(-2)?.role==='reviewer','MISSING_REVIEW')
 const data={...plan,nodes,reason:writers.size>1?'isolated shared contract':writers.size?'focused single writer':'read only',
 max_steps:nodes.length*(plan.repairs+1),max_dispatches:nodes.length*(plan.repairs+1)+6,
 transitions:{repair:[...writers],complete:'reporter',otherwise:'awaiting_decision'}}
 return {...data,digest:canonical(data)}
}
export function next(j:any,proposal?:unknown):number[]{
 const {digest,...plan}=j.graph
 if(plan.version===1)check(canonical(plan)===digest,'GRAPH_CHANGED')
 const ready:number[]=[]
 check(j.tasks.length===plan.nodes.length,'MISMATCHED_TASK')
 for(const [i,t] of j.tasks.entries()){
   const n=plan.nodes[i]
   check(n.role===t.role&&canonical(t.depends_on)===canonical(n.needs.map((r:string)=>j.tasks.find((x:any)=>x.role===r)?.task_id)),'GRAPH_CHANGED')
   if(t.state==='succeeded')continue
   check(t.state==='pending'||t.state==='running','TASK_NOT_RUNNABLE')
   if(t.depends_on.every((id:string)=>j.tasks.some((v:any)=>v.task_id===id&&v.state==='succeeded')))ready.push(i)
 }
 if(proposal!==undefined){
   const p=z.strictObject({role,graph:z.string().regex(/^sha256:[a-f0-9]{64}$/)}).parse(proposal)
   const k=ready.find(i=>j.tasks[i].role===p.role)
   check(k!==undefined&&p.graph===digest,'INVALID_TRANSITION')
   return [k]
 }
 check(ready.length||j.tasks.every((v:any)=>v.state==='succeeded'),'NO_PROGRESS')
 // Parallel execution is independent of model residency. Pi admission remains serial here.
 return j.mode==='fixture'&&plan.parallel&&!j.round&&ready.every(i=>plan.nodes[i].isolated)?ready:ready.slice(0,1)
}
export function reserve(j:any,task:any,key:string){
 if(!j.graph.version)return
 const b=j.workflow_budget??={admitted:[],deadline:Date.now()+86400000}
 if(b.admitted.includes(key))return
 check(b.admitted.length<j.graph.max_dispatches&&Date.now()<b.deadline,'WORKFLOW_BUDGET')
 check(next(j,{role:task.role,graph:j.graph.digest}).length===1,'INVALID_TRANSITION')
 b.admitted.push(key)
}
export function invalidate(j:any,roots:string[],reason:string){
 const affected=new Set<string>()
 check(roots.length&&roots.every(r=>j.tasks.some((v:any)=>v.role===r)),'UNKNOWN_NODE')
 for(const t of j.tasks){
   if(roots.includes(t.role)||t.depends_on.some((d:string)=>affected.has(d))){
     affected.add(t.task_id)
     if(t.handoff)(j.superseded??=[]).push({task:t.task_id,handoff:t.handoff,reason:hash(reason)})
     t.state='pending';delete t.handoff;delete t.answer
   }
 }
 delete j.verdict;delete j.verification;delete j.browser_failure
 return [...affected]
}
export function feedback(j:any,reason:string){
 const signature=canonical([j.verification?.source??null,j.verification?.failure_signature??reason])
 const history=j.feedback??=[]
 check(j.round<j.graph.repairs&&!history.includes(signature),'NO_PROGRESS')
 const roots=j.tasks.filter((v:any)=>['frontend','backend'].includes(v.role)).map((v:any)=>v.role)
 check(roots.length,'NO_WRITER')
 history.push(signature);j.round++;j.repair=reason;j.state='executing'
 return invalidate(j,roots,reason)
}
