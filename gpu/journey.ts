import {lstatSync,realpathSync,mkdtempSync,mkdirSync,cpSync,readFileSync,writeFileSync,symlinkSync,rmSync,readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {spawnSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {check,hex} from './schedule.ts'
import {atomic} from './resource.ts'
import {recordAttempt,verifyJourney} from './journey-proof.ts'
export function fixturePath(p:string){
 if(p.split('/').includes('node_modules')||p.endsWith('.env'))return false
 check(!lstatSync(p).isSymbolicLink()&&realpathSync(p)===resolve(p),'symlinked fixture')
 return true
}
export function journey(out:string,profileHash:string,session:string=randomUUID()){
 check(process.getuid?.()!==0,'qualification runner requires unprivileged service user')
 const dir=mkdtempSync(join(tmpdir(),'team-q-')),screen=join(dir,'screen')
 const store=(v:any)=>{const digest=hex(JSON.stringify(v));atomic(join(out,digest+'.json'),v);return digest}
 const run=(args:string[],name:string)=>{
  const start=Date.now(),request=randomUUID(),attempt=recordAttempt(out,profileHash,name)
  const r=spawnSync(process.execPath,args,{cwd:dir,env:{TEAM_CODING_PROBE:"1",TEAM_RELEASE_SCOPE:"coding",PATH:process.env.PATH,HOME:process.env.HOME,CHROMIUM_PATH:process.env.CHROMIUM_PATH||'/usr/bin/chromium',SCREEN_DIR:screen},encoding:'utf8',timeout:360000,maxBuffer:8000000})
  const receipt=store({request,session,name,args,start,profileHash,ms:Date.now()-start,status:r.status,stdout:r.stdout,stderr:r.stderr})
  if(r.status!==0){attempt.fail(r.error,receipt);if(r.error)throw r.error;console.error(r.stderr?.slice(-1300));throw Error('GPU_BLOCKED '+name+' '+receipt)}
  attempt.finish(receipt)
  return receipt
 }
 function edit(file:string,from:string,to:string){
  const f=join(dir,file),s=readFileSync(f,'utf8')
  check(s.includes(from),'fixture lineage '+file)
  writeFileSync(f,s.replace(from,to))
 }
 try{
  for(const f of ['package.json','tests','control','pi','web','runner','catalog','config','clients','gpu','ops','migrations','docs/research','schemas','contracts','acceptance']){
   cpSync(f,join(dir,f),{recursive:true,filter:fixturePath})
  }
  symlinkSync(resolve('node_modules'),join(dir,'node_modules'),'dir')
  mkdirSync(join(dir,'evidence'))
  mkdirSync(screen)
  edit('tests/integration.ts','const scopedHeaders =',`
    const authPath=base+"admin/model-aliases"
    const runnerCredential=JSON.parse(readFileSync(join(root,"runner","identity.json"),"utf8")).token
    const codes=await Promise.all([null,runnerCredential,env.TEAM_JOB_TOKEN,token].map(async t=>(await fetch(authPath,{headers:t?{authorization:"Bearer "+t}:{}})).status))
    assert.deepEqual(codes,[401,401,403,200])
    await api("jobs",{...payload,unexpected:true},randomUUID(),400)
    console.log("Q02",codes)
    const scopedHeaders =`)
  edit('tests/integration.ts','const longText =',`
    const de=(await api(conflictPath+"/events?format=json&limit=500")).items.filter(x=>x.type==="decision.resolved")
    assert.equal(de.length,1); console.log("Q03",de[0].event_id)
    const longText =`)
  edit('tests/integration.ts','await stop(control);',`
    const firstOp=(await ops()).find(x=>x.tool==="terminal.start")
    assert(firstOp.operation_id)
    await stop(control);`)
  edit('tests/integration.ts','const final = await done(path);',`const final = await done(path);
    assert.equal((await ops()).find(x=>x.tool==="terminal.start").operation_id,firstOp.operation_id)
    console.log("Q09",firstOp.operation_id)`)
  edit('web/e2e.ts',`await page.locator('[name="workspace"]').selectOption(workspace_id);`,`
    if(!process.env.Q01_COVERED){process.env.Q01_COVERED='yes'
    await page.setViewportSize({width:390,height:844})
    const toggle=page.locator(".lang").first()
    await page.bringToFront();await page.locator("body").evaluate(e=>{e.tabIndex=-1;e.focus()});for(let i=0;i<30;i++){await page.keyboard.press("Tab");if(await toggle.evaluate(e=>e===document.activeElement))break}
    assert(await toggle.evaluate(e=>e===document.activeElement))
    const oldText=await toggle.innerText()
    await page.keyboard.press("Enter")
    await page.waitForFunction(t=>document.querySelector(".lang")?.textContent?.trim()!==t,oldText)
    await toggle.press("Enter")
    await page.locator('textarea[name=goal]').focus()
    const form=page.locator("main form").first()
    const aria=await form.ariaSnapshot()
    assert.match(aria,/textbox "/)
    const focus=await page.evaluate(()=>{const e=document.activeElement!,r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight&&(s.outlineStyle!=="none"||s.boxShadow!=="none")})
    assert(focus,"visible keyboard focus")
    const css=await page.addStyleTag({content:"main form{min-width:780px !important}"})
    assert(await form.evaluate(e=>e.getBoundingClientRect().width>innerWidth))
    await page.screenshot({path:join(screen!,"Q07-before.png")})
    await css.evaluate(e=>e.remove())
    assert(await form.evaluate(e=>e.getBoundingClientRect().width<=innerWidth))
    await shot("Q07-after")
    console.log("Q01 Q07 mobile focus",aria.slice(0,100))
    await page.setViewportSize({width:1366,height:900}); await page.reload();await page.locator("textarea[name=goal]").waitFor()}
    await page.locator('[name="workspace"]').selectOption(workspace_id);`)
  edit("web/e2e.ts","const job = await submit();","const job = await submit();await watch.bringToFront()")
  edit("web/e2e.ts","await watch.close();","await watch.close();await page.bringToFront()")
  const browser=run(['tests/integration.ts','--web'],'browser')
  const images=['Q07-before','Q07-after'].map(name=>store({name,profileHash,session,png:readFileSync(join(screen,name+'.png')).toString('base64')}))

  const review=run(['gpu/negative.ts'],'negative')
  const api=run(['tests/integration.ts'],'api')
  const migration=run(['--test','ops/backup.test.ts'],'migration')
  const result={profileHash,session,api,migration,browser,images,review}
  verifyJourney(out,result,profileHash,session)
  return result
 }finally{rmSync(dir,{recursive:true,force:true})}
}
if(import.meta.main){mkdirSync(process.argv[2],{recursive:true});console.log(JSON.stringify(journey(process.argv[2],process.argv[3]||hex('synthetic'),process.argv[4])))}
