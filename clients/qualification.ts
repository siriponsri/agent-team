// This trusted operator program prepares a fresh runner fixture or collects canonical receipts.
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {api,binding,job} from './api.ts'
import assert from 'node:assert/strict'
import {join} from 'node:path'
const [cmd,key,arg]=process.argv.slice(2)
const suite=JSON.parse(readFileSync(new URL('../ops/task-suite.json',import.meta.url),'utf8'))
const t=suite.tasks.find((r:any)=>r.id===key)
assert(t)
const sha=(s:string)=>createHash('sha256').update(s).digest('hex')
const test=(x:any,y:any)=>"import fn from './index.mjs';import {test} from 'node:test';import assert from 'node:assert/strict';test('contract',()=>assert.deepEqual(fn("+JSON.stringify(x)+"),"+JSON.stringify(y)+"))"
if(cmd==='init'){
 mkdirSync(arg)
 writeFileSync(join(arg,'index.mjs'),t.source)
 writeFileSync(join(arg,'case.test.mjs'),test(t.input,t.expected))
 const git=(...a:string[])=>execFileSync('git',a,{cwd:arg,encoding:'utf8'}).trim()
 git('init','-q');git('add','.')
 git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm',key)
 console.log(JSON.stringify({head:git('rev-parse','HEAD'),oracle:sha(test(...[t.hidden[0],t.hidden[1]] as [any,any]))}))
}else if(cmd==='submit'){
 assert(process.env.TEAM_REQUEST_ID)
 const j=await api('jobs',{...binding(),goal:t.goal,preset_id:'focused-repair',model_policy_id:'local-only'},process.env.TEAM_REQUEST_ID)
 console.log(JSON.stringify({job:j.job_id,session:j.session_id,target:j.target_id,workspace:j.workspace_id}))
}else if(cmd==='receipt'){
 const j=await api(job(arg)),b=binding()
 assert.equal(j.goal,t.goal);assert.equal(j.target_id,b.target_id);assert.equal(j.workspace_id,b.workspace_id)
 assert(j.state==='completed'&&j.verification?.result==='PASS'&&j.model_policy_id==='local-only'&&j.provider==='pi'&&j.mode==='qml')
 assert(j.routes.length&&j.routes.every((v:any)=>v.admission?.digest&&v.external===false))
 const ops=await api(job(arg)+'/operations?limit=500')
 assert(!ops.next_cursor&&ops.items.some((o:any)=>o.tool==='terminal.start'&&o.outcome==='completed'))
 assert(j.artifacts.some((a:any)=>a.name==='report.json'))
 console.log(JSON.stringify({task:key,job:arg,session:j.session_id,model:j.model_policy_snapshot_id,release:j.routing?.revision,
 routes:j.routes.map((r:any)=>({role:r.role,profile:r.profile_digest,usage:r.usage,budget:r.budget,knowledge:r.knowledge})),
 tools:ops.items.length,ms:Date.parse(j.finished_at)-Date.parse(j.created_at),artifacts:j.artifacts.map((a:any)=>a.sha256)}))
}else if(cmd==='oracle'){
 // Emit an independent check for use inside a disposable, credential-free sandbox.
 console.log(test(t.hidden[0],t.hidden[1]))
}else throw Error('init | submit | receipt | oracle')
