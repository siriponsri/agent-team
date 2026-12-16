import test from 'node:test'
import assert from 'node:assert/strict'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,mkdirSync,rmSync,statSync,writeFileSync,symlinkSync} from 'node:fs'
import {prepareWorkerTree,unitArgs} from './journey-host.ts'

test('private QML mirror preserves root-only parent, executable bits, relative pnpm links and rejects escapes',{skip:process.platform==='win32'},t=>{
 const root=mkdtempSync(join(tmpdir(),'mirror-'))
 t.after(()=>rmSync(root,{force:true,recursive:true}))
 const stage=join(root,'src'),dir=join(stage,'node_modules')
 mkdirSync(dir,{recursive:true,mode:0o700})
 const script=join(stage,'server.ts'),bin=join(dir,'initdb'),external=join(root,'secret')
 writeFileSync(script,'',{mode:0o600})
 writeFileSync(bin,'',{mode:0o700})
 writeFileSync(external,'',{mode:0o600})
 symlinkSync('initdb',join(dir,'alias'))
 prepareWorkerTree(stage)
 const perm=(f:string)=>statSync(f).mode&0o777
 assert.equal(perm(root),0o700)
 assert.equal(perm(stage),0o755)
 assert.equal(perm(dir),0o755)
 assert.equal(perm(script),0o644)
 assert.equal(perm(join(dir,'alias')),0o755)
 symlinkSync('../secret',join(stage,'unsafe'))
 assert.throws(()=>prepareWorkerTree(stage),/escaping worker link/)
 assert.equal(perm(external),0o600)
})
test('QML qualification worker pins browser, Node and network isolation',()=>{
 const args=unitArgs('agent-verify','/stage',process.execPath,'a'.repeat(64),randomUUID())
 assert(args.includes('PrivateNetwork=yes'))
 assert(args.includes('DynamicUser=yes'))
 assert(args.includes('--setenv=CHROMIUM_PATH='+process.execPath))
 assert(args.includes('--setenv=PATH='+dirname(process.execPath)+':/usr/local/bin:/usr/bin:/bin'))
 assert.match(args.at(-1)!,/vite.js build web .*&& node gpu\/journey-host.ts/)
 assert.throws(()=>unitArgs('u','/stage',process.execPath,'bad',randomUUID()),/invalid worker identity/)
})
