import {crc32,deflateSync} from 'node:zlib'
import {randomInt} from 'node:crypto'
import {check,hex} from './schedule.ts'
const colors={red:[255,0,0],green:[0,255,0],blue:[0,0,255],yellow:[255,255,0]}
type Color=keyof typeof colors
function num(n:number){const b=Buffer.alloc(4);b.writeUInt32BE(n);return b}
function chunk(k:string,data:Buffer){
 const bytes=Buffer.concat([Buffer.from(k),data])
 return Buffer.concat([num(data.length),bytes,num(crc32(bytes))])
}
function swatch(c:Color){
 const line=Buffer.from([0,...Array(64).fill(colors[c]).flat()])
 return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
 chunk('IHDR',Buffer.concat([num(64),num(64),Buffer.from([8,2,0,0,0])])),
 chunk('IDAT',deflateSync(Buffer.concat(Array(64).fill(line)))),chunk('IEND',Buffer.alloc(0))]).toString('base64')
}
export function verifyVisual(rows:any,profile:string){
 check(Array.isArray(rows)&&rows.length===4&&new Set(rows.map(x=>x.color)).size===4&&rows.every(x=>
 Object.hasOwn(colors,x.color)&&x.answer===x.color&&x.profile===profile&&x.png===hex(swatch(x.color))&&Number.isSafeInteger(x.tokens)&&x.tokens>0),'vision evidence')
}
export async function visual(origin:string,model:string,profile:string,signal:AbortSignal){
 const pool=Object.keys(colors) as Color[],rows=[]
 while(pool.length){
  const color=pool.splice(randomInt(pool.length),1)[0],image=swatch(color)
  const r=await fetch(origin+'/v1/chat/completions',{method:'POST',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(90000)]),headers:{'content-type':'application/json'},body:JSON.stringify({model,temperature:0,max_tokens:12,messages:[{role:'user',content:[
   {type:'image_url',image_url:{url:'data:image/png;base64,'+image}},
   {type:'text',text:'Name the solid color in this image. Reply with only red, green, blue or yellow.'}
  ]}]})})
  check(r.ok,'vision request')
  const data:any=await r.json()
  rows.push({color,answer:data.choices[0].message.content.trim().toLowerCase(),tokens:data.usage.prompt_tokens,png:hex(image),profile})
 }
 verifyVisual(rows,profile)
 return rows
}
