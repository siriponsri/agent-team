import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {Links} from './api.ts'
test('No-code IDE chat TH and EN reads the same job without extra submissions or false success',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'chat-'))
 let posts=0
 const s=createServer((req,res)=>{
  if(req.method==='POST')posts++
  res.setHeader('content-type','application/json')
  res.end(JSON.stringify({job_id:'known',state:'completed',goal:'[click](https://invalid)',artifacts:[]}))
 })
 await new Promise<void>(done=>s.listen(0,'127.0.0.1',done))
 Object.assign(process.env,{TEAM_URL:'http://127.0.0.1:'+(s.address() as any).port,TEAM_CHAT_VIEW:'th',TEAM_CLIENT_DIR:dir,TEAM_TARGET:'t',TEAM_WORKSPACE:'w',OWNER_TOKEN:'x'.repeat(32)})
 const links=new Links()
 try{
  links.begin('room')
  assert.match(await links.send('room','ช่วยเหลือ'),/ยังไม่ได้ส่งงาน/)
  assert.match(await links.send('room','ดูสถานะ'),/ยังไม่ได้ส่งงาน/)
  assert.equal(posts,0)
  assert.match(await links.send('room','ช่วยแก้ปุ่ม'),/โปรดตรวจผล/)
  for(const q of ['ดูผลทดสอบ','show tests','ดูสถานะ']){
   const text=await links.send('room',q)
   assert.match(text,/#jobs\/known/)
   assert.doesNotMatch(text,/invalid|PASS/)
  }
  assert.equal(posts,1)
 }finally{links.db.close();s.close();rmSync(dir,{recursive:true,force:true})}
})
