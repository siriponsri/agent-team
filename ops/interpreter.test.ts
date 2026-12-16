import test from "node:test"
import assert from "node:assert/strict"
import {sealPlan,next,feedback,invalidate,reserve} from "../control/interpreter.ts"
import {compile} from "../control/workflow.ts"
import {canonical,hash} from "../control/store.ts"
import {lockedTests,evaluate,testProof} from "../control/acceptance.ts"
const roles=["main","planner","frontend","backend","reviewer","reporter"]
const fixture=()=>({version:1,parallel:true,repairs:2,nodes:compile(roles).nodes.map(({role,needs}):any=>({role,needs,...(["frontend","backend"].includes(role)?{writer:role}:{})}))})
const seal=(p:any)=>sealPlan(p,roles,()=>false)
test("reject cycles, dangling edges, unbounded repairs, unavailable tools, overlapping writes and unreachable acceptance",()=>{
 for(const change of [(p:any)=>p.nodes[0].needs=["reporter"],(p:any)=>p.nodes[1].needs=[], (p:any)=>p.repairs=5,(p:any)=>p.nodes[1].required_tools=["root"],(p:any)=>p.nodes[2].writer="backend",(p:any)=>p.nodes[5].needs=["planner"]]){
  const p=fixture();change(p);assert.throws(()=>seal(p))
 }
})
test("replay, shared schema change, bounded repair and graph substitution",()=>{
 const graph=seal(fixture())
 const j:any={graph,round:0,mode:"fixture",tasks:graph.nodes.map((n,i)=>({role:n.role,task_id:n.role,depends_on:n.needs,state:i<2?"succeeded":"pending"}))}
 assert.deepEqual(next(j),[2,3])
 reserve(j,j.tasks[2],"one");reserve(j,j.tasks[2],"one");assert.equal(j.workflow_budget.admitted.length,1)
 assert.throws(()=>next(j,{role:"reviewer",graph:graph.digest}))
 const schema={output:"balance"}
 const run=(field:string)=>{for(const t of j.tasks.slice(2)){t.state="succeeded";t.handoff={field}}}
 run("amount")
 assert.notEqual(j.tasks[2].handoff.field,schema.output)
 assert.deepEqual(feedback(j,"contract changed"),roles.slice(2))
 assert.equal(j.superseded.length,4)
 assert.deepEqual(next(j),[2]);run(schema.output)
 assert.ok(j.tasks.slice(2,4).every((t:any)=>t.handoff.field===schema.output))
 assert.throws(()=>feedback(j,"contract changed"))
 assert.deepEqual(invalidate(j,["backend"],"backend failure"),roles.slice(3))
 j.graph.parallel=false;assert.throws(()=>next(j))
})
test("verified test receipts reject irrelevant green output, late regression, missing browser and stale evidence",()=>{
 const diff="a".repeat(12000)+"regression"
 const rules=[{id:"A",kind:"test",expected:"payment",environment:"runner",blocking:true},{id:"B",kind:"forbidden",expected:"regression",blocking:true},{id:"C",kind:"browser",expected:"review.png",blocking:true},{id:"D",kind:"test",environment:"target",blocking:false}]
 const j:any={tasks:[{role:"frontend"}],test_argv:["node","--test"],check_plan:{rules,digest:canonical(rules)},baseline:{head:"rev"},target_id:"x",workspace_id:"w",policy_snapshot_id:"p",catalog_digest:"c"}
 const proof=(text:string)=>testProof(text,{exit_code:0,operation_id:"a",state:"completed"},j.test_argv,j,diff)
 assert.equal(proof("ok 1 - unrelated\n# pass 1").result,"NOT_RUN")
 assert.equal(proof("APPROVE payment\n# pass 0").result,"NOT_RUN")
 const text="ok 1 - payment\n# pass 1"
 j.verification=proof(text);j.artifacts=[{operation_id:"a",sha256:hash(text),size:text.length}]
 const result=(current:string)=>Object.fromEntries(evaluate(j,[{id:"a",argv:j.test_argv,outcome:"completed"}],diff,hash(current),true).map(x=>[x.id,x.result]))
 assert.deepEqual(result(diff),{"artifact-integrity":"PASS","source-binding":"PASS","test-receipt":"PASS",A:"PASS",B:"FAIL",C:"NOT_RUN",D:"NOT_RUN"})
 assert.equal(result("stale")["test-receipt"],"FAIL")
 assert.notEqual(lockedTests("diff --git a/test.js b/test.js\n-assert"),lockedTests(""))
})
