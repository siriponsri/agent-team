import {chromium} from 'playwright'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
process.chdir(import.meta.dirname)
const browser=await chromium.launch({headless:true})
try{
for(const width of [1920,1366,390]){
const p=await browser.newPage({viewport:{width,height:920},deviceScaleFactor:width===390?2:1,reducedMotion:width===390?'reduce':'no-preference'})
const errors=[],requests=[]
p.on('pageerror',e=>errors.push(e.message))
let body={servers:[]}
await p.route('**/*',async r=>{
 const u=new URL(r.request().url())
 const file=u.pathname==='/'?'index.html':u.pathname.slice(1)
 requests.push(file)
 if(u.origin!=='https://fixture.invalid'||r.request().method()!=='GET'||!(/^(index.html|status.json|assets\/[\w.-]+)$/.test(file))){errors.push('unexpected '+file);return r.abort()}
 if(file==='status.json')return r.fulfill({json:body})
 return r.fulfill({path:path.resolve(process.env.MV_OUTPUT||'dist',file)})
})
await p.goto('https://fixture.invalid/')
await p.waitForTimeout(450)
console.log(width,errors,requests,(await p.locator('body').innerText()).slice(0,90))
assert.deepEqual(errors,[])
assert.equal(await p.locator('[role=status]').count(),1)
await p.screenshot({path:'empty-'+width+'.png',fullPage:true,scale:'css'})
await p.locator('.switch').click()
await p.waitForTimeout(550)
assert.equal(await p.locator('[role=note]').count(),1)
assert((await p.locator('body').innerText()).includes('Atlas Code'))
assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
await p.screenshot({path:'demo-'+width+'.png',fullPage:true,scale:'css'})
await p.evaluate(()=>window.scrollTo(0,document.body.scrollHeight))
await p.waitForTimeout(200)
assert.equal(await p.locator('.mode').innerText(),'ข้อมูลจำลอง')
assert.equal(await p.locator('.bar').evaluate(x=>x.getBoundingClientRect().top),0)
await p.locator('.mv-filter input').fill('Orbit')
assert.equal(await p.getByText('Atlas Code',{exact:true}).count(),0)
await p.locator('.switch').click()
await p.waitForTimeout(250)
assert(!(await p.locator('body').innerText()).includes('Atlas Code'))
body={servers:[{at:new Date().toISOString(),name:'private-host',cpu:29,ram:5200,ramTotal:64000,gpus:[{vram:1200,vramTotal:16000,util:3,uuid:'private-id'}],models:[{name:'private-model',status:'loaded',requests:2}]}]}
await p.reload();await p.waitForTimeout(500)
console.log(errors)
await p.screenshot({path:'layout-'+width+'.png',fullPage:true,scale:'css'})
const text=await p.locator('body').innerText()
assert(!text.includes('private-')&&text.includes('Model 1'))
assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
assert.equal(await p.locator('a,form,dialog').count(),0)
body.servers[0].at=new Date(Date.now()+100000).toISOString()
await p.reload();await p.waitForTimeout(400)
assert.equal(await p.locator('[role=status]').count(),1)
body.servers[0].at='2000-01-01T00:00:00Z'
await p.reload();await p.waitForTimeout(350)
assert.equal(await p.locator('[role=status]').count(),1)
assert.deepEqual(errors,[])
await p.close()
}
}finally{await browser.close()}
