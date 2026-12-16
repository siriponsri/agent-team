import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {bind,plan,scoped,view} from '../control/realign.ts'
import {broker} from '../pi/provider.ts'
const digest='a'.repeat(64)
test('QML existing profile cannot survive stale heartbeat or silent replacement',()=>{
 const p={digest,id:'one'},r={...p,ready:true,at:99,model:'local',context:4096}
 assert.equal(bind(p,r,100).concurrency,1)
 for(const patch of [{at:101},{digest:'b'.repeat(64)},{ready:false},{id:'two'}])assert.throws(()=>bind(p,{...r,...patch},100))
 assert.throws(()=>bind(p,r,10100))
})
const native=process.env.TEST_QML_UDS==='1'
test((native?'Unix':'Loopback HTTP fixture')+' bridge transmits the profile pin and body with no provider credential',async()=>{
 const dir=mkdtempSync(tmpdir()+'/socket-'),path=dir+'/a'
 const server=createServer(async(req,res)=>{
 let b='';for await(const v of req)b+=v
 assert.equal(req.headers['x-profile'],digest);assert(!req.headers.authorization);assert.equal(b,'{}')
 res.end('data: [DONE]\n\n')
 })
 try{if(native)server.listen(path);else server.listen(0,'127.0.0.1');await once(server,'listening')
 assert.match(await (await broker('{}',digest,AbortSignal.timeout(2000),native?path:(server.address() as any).port)).text(),/DONE/)}
 finally{server.close();rmSync(dir,{recursive:true,force:true})}
})
test('memory pin expires, cannot cross workspaces, job, role or content version',()=>{
 const x={text:'lesson',version:createHash('sha256').update('lesson').digest('hex'),source:'manual',role:'main',kind:'task',workspace:'w',job:'j',expires:100}
 assert.equal(scoped([x,{...x,text:'changed'},{...x,job:'other'},{...x,role:'planner'},{...x,workspace:'other'},{...x,expires:20}],'w','main','j',25).length,1)
 assert.throws(()=>scoped([{...x,kind:'desktop-private'}],'w','main','j',25))
})
test('adaptive budgets cannot increase and malformed patch falls back',()=>{
 const c={revision:digest,profiles:{'ui.frontend':'local'},maxTools:8}
 assert.equal(plan('CSS','focused-repair',c,6).maxTools,6)
 assert.equal(plan('migration','focused-repair',c,12).kind,'risk')
 assert.equal(plan('CSS','focused-repair',{...c,allowShell:true},6).kind,'baseline')
})
test('event views preserve identity and delay terminal until final page',()=>{
 const j={job_id:'j',session_id:'s',state:'cancelled',latest_event_seq:3}
 assert.equal(view(j,'ag-ui',[],1).events?.length,0)
 assert.equal(view(j,'ag-ui',[],3).events?.at(-1)?.type,'RUN_ERROR')
 assert.equal(view(j,'a2a',[],3).status?.state,'canceled')
})
