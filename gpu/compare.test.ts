import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {cases,run} from './task-runner.ts'
import {put} from './trials.ts'
import {hex} from './schedule.ts'
import {compare} from './compare.ts'
test('E08 paired reports retain failures, retries, elapsed time, accepted edits and corrections',()=>{
 const dir=mkdtempSync(join(tmpdir(),'paired-'))
 try{
  const samples=cases.map((x,i)=>run(i,x[2]))
  const arm=(profileHash:string,failed:boolean)=>put(dir,{profileHash,suite:hex(JSON.stringify(cases)),tasks:samples.map((x,i)=>{
   const item=failed&&i===0?{...x,accepted:false,answer:'wrong',diff:''}:x
   return {id:x.id,receipt:put(dir,{...item,profileHash}),accepted:item.accepted,retries:i,elapsedMs:10,corrections:1}
  })})
  const a=arm(hex('A'),true),b=arm(hex('B'),false)
  const r=compare(dir,a,b)
  assert.deepEqual(r.baseline.failed,['focused-repair'])
  assert.equal(r.candidate.success,6)
  assert.equal(r.candidate.acceptedChanges,5)
  assert.equal(r.baseline.totalTaskMs,60)
  assert.equal(r.baseline.retries,15)
  assert.equal(r.baseline.humanCorrections,6)
  assert.throws(()=>compare(dir,put(dir,{suite:'wrong',profileHash:hex('A')}),b))
 }finally{rmSync(dir,{recursive:true,force:true})}
})
