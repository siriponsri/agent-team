// The root-owned site installer runs disposable application probes as a dedicated,
// transient systemd identity. Only content-addressed, validated evidence returns.
import {mkdtempSync,rmSync,cpSync,chmodSync,lstatSync,realpathSync,readlinkSync,accessSync,constants} from 'node:fs'
import {readdirSync} from 'node:fs'
import {join,dirname,isAbsolute,resolve,sep} from 'node:path'
import {randomUUID} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {check,hex} from './schedule.ts'
import {atomic} from './resource.ts'
import {recordAttempt,verifyJourney,loadProof} from './journey-proof.ts'
import {journey} from './journey.ts'

// The install umask is 077. Normalize only a private disposable copy. Never
// chmod through pnpm links or make the original root-owned release public.
export function prepareWorkerTree(root:string) {
 const base=realpathSync(root)
 function visit(p:string) {
  const st=lstatSync(p)
  if(st.isSymbolicLink()){
   const to=readlinkSync(p)
   check(!isAbsolute(to)&&resolve(dirname(p),to).startsWith(base+sep)&&realpathSync(p).startsWith(base+sep),'escaping worker link')
   return
  }
  check(st.isDirectory()||st.isFile(),'invalid worker file')
  chmodSync(p,st.isDirectory()||(st.mode & 0o111)?0o755:0o644)
  if(st.isDirectory())for(const f of readdirSync(p))visit(join(p,f))
 }
 visit(base)
}

export function unitArgs(unit:string,stage:string,browser:string,profileHash:string,session:string) {
 check(/^[0-9a-f]{64}$/.test(profileHash)&&/^[0-9a-f-]{36}$/.test(session),'invalid worker identity')
 check(isAbsolute(browser)&&!/[\r\n]/.test(browser),'invalid Chromium path')
 accessSync(browser,constants.X_OK)
 return ['--quiet','--pipe','--wait','--collect','--unit='+unit,
    '-p','DynamicUser=yes','-p','PrivateNetwork=yes','-p','PrivateTmp=yes',
    '-p','RuntimeMaxSec=1800','-p','MemoryMax=4G','-p','CPUQuota=200%',
    '-p','RuntimeDirectory='+unit,'-p','BindReadOnlyPaths='+stage+':/opt/verification',
    '-p','WorkingDirectory=/run/'+unit,'--setenv=HOME=/run/'+unit,
    '--setenv=CHROMIUM_PATH='+browser,
    '--setenv=PATH='+dirname(process.execPath)+':/usr/local/bin:/usr/bin:/bin',
    '/bin/sh','-ec','cp -R /opt/verification/. . && node node_modules/vite/bin/vite.js build web >&2 && node gpu/journey-host.ts '+profileHash+' '+session]
}

export function qualifyApplication(root:string,profileHash:string){
 const attempt=recordAttempt(root,profileHash,'application')
 const session=attempt.id
 let scratch=''
 try{
  let result
  if(process.getuid?.()!==0)result=journey(root,profileHash,session)
  else{
   scratch=mkdtempSync('/var/lib/agent-journey-')
   const stage=join(scratch,'src')
   // No credentials, weights or site storage in the transient working directory.
   for(const f of ['package.json','tests','control','pi','web','runner','catalog','config','clients','gpu','ops','migrations','docs/research','schemas','contracts','acceptance','node_modules'])
     cpSync(f,join(stage,f),{recursive:true,verbatimSymlinks:true})
   prepareWorkerTree(stage)
   const unit='agent-verify-'+randomUUID()
   const args=unitArgs(unit,stage,process.env.CHROMIUM_PATH||'/usr/bin/chromium',profileHash,session)
   const r=spawnSync('systemd-run',args,{timeout:1850000,maxBuffer:32*1024*1024})
   if(r.error)throw r.error
   check(r.stdout?.length,'verification worker failed to start or build ('+r.status+')')
   const envelope=JSON.parse(r.stdout.toString())
   for(const value of envelope.receipts){
    const h=hex(JSON.stringify(value))
    atomic(join(root,h+'.json'),value)
   }
   if(r.status!==0)throw Object.assign(Error('GPU_BLOCKED application unit failed'),{code:envelope.code})
   result=envelope.result
  }
  verifyJourney(root,result,profileHash,session)
  const hash=hex(JSON.stringify(result));atomic(join(root,hash+'.json'),result);attempt.finish(hash)
  return hash
 }catch(e){attempt.fail(e);throw e}
 finally{if(scratch)rmSync(scratch,{recursive:true,force:true})}
}

if(import.meta.main){
 check(process.getuid?.()!==0,'unprivileged journey worker required')
 const dir=mkdtempSync('journey-')
 let result,code
 try{result=journey(dir,process.argv[2],process.argv[3])}
 catch(e:any){code=e.code;process.exitCode=1}
 const receipts=readdirSync(dir).filter(n=>/^[a-f0-9]{64}\.json$/.test(n)).map(n=>loadProof(dir,n.slice(0,-5)))
 console.log(JSON.stringify({result,receipts,code}))
}
