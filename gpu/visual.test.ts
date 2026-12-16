import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {inflateSync} from 'node:zlib'
import {visual,verifyVisual} from './visual.ts'
test('E03 vision transport decodes four actual PNGs and rejects constant answer, omitted evidence and wrong profile',async()=>{
 let blind=false
 const s=createServer(async(req,res)=>{
  let raw=''
  for await(const part of req)raw+=part
  const b=Buffer.from(JSON.parse(raw).messages[0].content[0].image_url.url.split(',')[1],'base64')
  const rgb=inflateSync(b.subarray(41,41+b.readUInt32BE(33))).subarray(1,4).toString('hex')
  const content=blind?'red':new Map([['ff0000','red'],['00ff00','green'],['0000ff','blue'],['ffff00','yellow']]).get(rgb)
  res.end(JSON.stringify({choices:[{message:{content}}],usage:{prompt_tokens:99}}))
 })
 await new Promise<void>(done=>s.listen(0,'127.0.0.1',done))
 try{
  const run=()=>visual('http://127.0.0.1:'+(s.address() as any).port,'test','abc',AbortSignal.timeout(5000))
  const rows=await run()
  assert.throws(()=>verifyVisual(rows,'other'))
  assert.throws(()=>verifyVisual(rows.slice(1),'abc'))
  blind=true
  await assert.rejects(run(),/vision evidence/)
 }finally{s.close()}
})
