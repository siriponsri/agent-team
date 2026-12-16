import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {put} from './trials.ts'
import {verifyJourney,recordAttempt} from './journey-proof.ts'
import {hex} from './schedule.ts'

test('DR06 receipt substitution, missing assets, wrong runtime, profile and timeout refuse approval',t=>{
 const root=mkdtempSync(join(tmpdir(),'proof-'))
 t.after(()=>rmSync(root,{force:true,recursive:true}))
 const profileHash=hex('fixture'),session=randomUUID()
 const base={session,profileHash}
 const command=(name:string,stdout:string,status=0)=>put(root,{...base,name,stdout,status,request:randomUUID(),ms:5})
 const api='Q02 [ 401, 401, 403, 200 ] Q03 Q09 PASS real Pi synthetic full stack'
 const j={...base,api:command('api',api),migration:command('migration','G04 offline PostgreSQL recovery pass 1 fail 0'),browser:command('browser','Q01 Q07 mobile focus PASS topology stream reconnect Browser workflow {'),review:command('negative','Q08 reproduced both faults'),images:['Q07-before','Q07-after'].map((name,i)=>put(root,{...base,name,png:Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.from([i]),Buffer.from('IEND0000')]).toString('base64')}))}
 verifyJourney(root,j,profileHash,session)
 assert.throws(()=>verifyJourney(root,j,hex('other'),session))
 assert.throws(()=>verifyJourney(root,j,profileHash,randomUUID()))
 for(const alt of [{images:[]},{browser:hex('missing')},{review:true},{api:command('api',api,2)},{api:j.review}])assert.throws(()=>verifyJourney(root,{...j,...alt},profileHash,session))
 writeFileSync(join(root,j.api+'.json'),'{}')
 assert.throws(()=>verifyJourney(root,j,profileHash,session))
 for(const [error,status] of [[new Error('bad'),'FAILED'],[{code:'ETIMEDOUT'},'TIMEOUT']]){
  const a=recordAttempt(root,profileHash,'browser')
  a.fail(error,j.browser)
  const v=JSON.parse(readFileSync(join(root,'attempt-'+a.id+'.json'),'utf8'))
  assert.equal(v.status,status)
  assert.equal(v.receipt,j.browser)
 }
})
