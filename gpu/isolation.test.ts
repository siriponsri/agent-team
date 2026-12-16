import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,rmSync,symlinkSync,writeFileSync,readFileSync,cpSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fixturePath} from './journey.ts'
test('Q fixtures reject linked directories and linked source leaves before mutation',()=>{
 const root=mkdtempSync(join(tmpdir(),'isolation-'))
 try{
 const src=join(root,'src'),copy=join(root,'copy'),file=join(src,'test.ts')
 mkdirSync(src);writeFileSync(file,'original')
 symlinkSync(src,join(root,'alias'),'dir')
 assert.throws(()=>fixturePath(join(root,'alias','test.ts')),/symlinked/)
 assert.throws(()=>cpSync(join(root,'alias'),copy,{recursive:true,filter:fixturePath}),/symlinked/)
 symlinkSync(file,join(src,'linked.ts'))
 assert.throws(()=>cpSync(src,copy,{recursive:true,filter:fixturePath}),/symlinked/)
 assert.equal(readFileSync(file,'utf8'),'original')
 }finally{rmSync(root,{recursive:true,force:true})}
})
