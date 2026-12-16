// Seed two independent missing guards in a private copy, require both probes to catch each.
import {writeFileSync,readFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import assert from 'node:assert/strict'
const repo=(...args:string[])=>execFileSync('git',args,{encoding:'utf8'})
assert(process.cwd().includes('team-q-'))
repo('init','-q')
repo('add','control')
repo('-c','user.name=oracle','-c','user.email=oracle@example.invalid','commit','-qm','clean')
for(const [file,needle,mutant] of [['control/team.ts','where id=$1 and workspace=$2','where id=$1 and $2::text IS NOT NULL'],['control/routes.ts','revision(v, b);','/* removed revision */']]){
 const s=readFileSync(file,'utf8')
 assert(s.includes(needle))
 writeFileSync(file,s.replace(needle,mutant))
 console.log(file,s.split(needle)[0].split('\n').length,needle)
}
repo('add','control')
repo('-c','user.name=oracle','-c','user.email=oracle@example.invalid','commit','-qm','seed')
const before=repo('status','--porcelain')
const probe=readFileSync('tests/integration.ts','utf8')
const injection=probe.replace('await api("jobs", { ...payload, workspace_id: "other" }, randomUUID(), 409);','').replace('expected_revision: decision.revision,','expected_revision: decision.revision+1,').replace('const replies = await Promise.all([resolve(), resolve()]);','assert.equal((await resolve()).status,200);console.log("stale revision accepted");await api("jobs",{...payload,workspace_id:"other"},randomUUID(),400);console.log("workspace bypass");return;').replace('try {\n  execFileSync("git", ["init"', 'try {await (async()=>{\n  execFileSync("git", ["init"')
const out=injection.replace(/\n} finally {\n  for \(const p of children/, '\n})();} finally {\n  for (const p of children')
writeFileSync('tests/seed.ts',out)
try {
const log=execFileSync(process.execPath,['tests/seed.ts'],{encoding:'utf8',timeout:90000})
assert(log.includes("workspace bypass")&&log.includes("stale revision accepted"))
console.log("Q08 reproduced both faults")
} finally { (await import('node:fs')).unlinkSync('tests/seed.ts') }
assert.equal(repo('status','--porcelain'),before)
repo("restore","--source=HEAD~1","--worktree","control/team.ts","control/routes.ts")
