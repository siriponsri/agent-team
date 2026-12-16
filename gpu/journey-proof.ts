import { check,hex } from './schedule.ts'
import { atomic } from './resource.ts'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { readFileSync, lstatSync } from 'node:fs'

const checks={
 api:['Q02 [ 401, 401, 403, 200 ]','Q03 ','Q09 ','PASS real Pi synthetic full stack'],
 migration:['G04 offline PostgreSQL recovery','pass 1','fail 0'],
 browser:['Q01 Q07 mobile focus','PASS topology stream reconnect','Browser workflow {'],
 review:['Q08 reproduced both faults'],
}
export function recordAttempt(root:string,profileHash:string,stage:string){
 const id=randomUUID(),started=Date.now()
 const save=(status:string,receipt?:string)=>atomic(join(root,'attempt-'+id+'.json'),{id,started,stage,profileHash,status,updated:Date.now(),receipt})
 save('STARTED')
 return {id,finish:(digest:string)=>save('COMPLETED',digest),fail:(error:any,receipt?:string)=>save(error?.code==='ETIMEDOUT'||error?.name==='TimeoutError'?'TIMEOUT':'FAILED',receipt)}
}
export function loadProof(root:string,digest:string){
 check(typeof digest==='string'&&/^[a-f0-9]{64}$/.test(digest),'bad proof identity')
 const path=join(root,digest+'.json'),st=lstatSync(path)
 check(st.isFile()&&st.size<=32*1024*1024,'unsafe receipt')
 const text=readFileSync(path,'utf8')
 check(hex(text)===digest,'journey receipt mismatch')
 return JSON.parse(text)
}
export function verifyJourney(root:string,j:any,profileHash:string,session:string){
 check(j?.profileHash===profileHash&&j.session===session&&typeof session==='string'&&/^[a-f0-9-]{36}$/.test(session),'wrong journey environment')
 const refs=new Set()
 for(const [field,markers] of Object.entries(checks)){
  const rec=loadProof(root,j[field])
  check(rec.name===(field==='review'?'negative':field)&&rec.session===session&&rec.profileHash===profileHash&&rec.status===0&&rec.ms>0&&typeof rec.request==='string'&&!refs.has(rec.request)&&markers.every(x=>rec.stdout.includes(x)),'failed journey '+field)
  refs.add(rec.request)
 }
 check(j.images?.length===2,'image pair missing')
 const png=j.images.map((h:string,i:number)=>{
  const r=loadProof(root,h)
  check(r.name===(i?'Q07-after':'Q07-before')&&r.session===session&&r.profileHash===profileHash&&r.png?.startsWith('iVBORw0KGgo')&&Buffer.from(r.png,'base64').subarray(-8,-4).toString()==='IEND','invalid image')
  return r.png
 })
 check(png[0]!==png[1],'missing visual change')
}
