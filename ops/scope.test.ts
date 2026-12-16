import assert from "node:assert/strict"
import test from "node:test"
import {codingJob,codingMutation,selectScope} from "../control/scope.ts"
test("Coding profile keeps owner acceptance and skills, denies research and previous nonlocal work",()=>{
 assert.equal(selectScope("qml"),"coding")
 assert.equal(selectScope("fixture"),"full")
 assert.equal(selectScope("pi-loopback","coding"),"coding")
 assert.throws(()=>selectScope("qml","typo"))
 assert(codingMutation({kind:"job",action:"attest"}))
 assert(codingMutation({kind:"skill"}))
 for(const kind of ["training","research","candidate","export","experiment","release","job"])assert(!codingMutation({kind,action:"promote"}))
 const job={model_policy_id:"local-only",snapshot:{patch:null,release:null}}
 assert(codingJob(job))
 for(const modifier of [{campaign:{}},{model_policy_id:"approved-external"},{snapshot:{patch:{}}},{snapshot:{release:"old"}}])assert(!codingJob({...job,...modifier}))
})
