import {spawnSync} from 'node:child_process'
import {check,hex,type Profile} from './schedule.ts'
import {entries,identify} from './host.ts'
export function diagnose(p:Profile,inventory:string,binary:string,log:string){
 const observed=inventory.trim().split('\n').map(l=>l.split(',').map(v=>v.trim()))
 check(observed.length===p.devices.length&&p.devices.every(d=>observed.some(([id,arch])=>id===d.uuid&&arch==='7.0')),'device mismatch')
 check(/sm_70\b/.test(binary),'missing Volta kernel')
 const layers=log.match(/offloaded\s+(\d+)\/(\d+)\s+layers to GPU/i)
 check(layers&&Number(layers[1])>0&&Number(layers[1])>=Math.min(p.gpuLayers,Number(layers[2])),'GPU offload shortfall')
 check(!/CUDA error|no kernel image|not supported on this GPU|out of memory|failed to allocate|unsupported op/i.test(log),'operator or allocation failure')
 const buffers=log.split('\n').filter(l=>/CUDA\d+.*buffer size/i.test(l))
 check(p.devices.every((_,i)=>buffers.some(l=>l.includes('CUDA'+i))),'device buffers')
 return {observed,sm:'70',layers:[Number(layers[1]),Number(layers[2])],buffers,logHash:hex(log),binaryHash:hex(binary)}
}
export function capture(p:Profile,nonce:string){
 const row=entries().find(r=>r.nonce===nonce&&r.state==='live')
 check(row?.cid&&row.p.digest===p.digest,'trial identity')
 const docker=(...args:string[])=>{
 const r=spawnSync('docker',args,{timeout:20000,encoding:'utf8',maxBuffer:16000000})
 check(r.status===0,'diagnostic command failed')
 return r.stdout+(args[0]==='logs'?r.stderr:'')
 }
 identify(row,JSON.parse(docker('inspect',row.cid))[0])
 const inventory=docker('exec',row.cid,'nvidia-smi','--query-gpu=uuid,compute_cap','--format=csv,noheader,nounits')
 const binary=docker('exec',row.cid,'cuobjdump','--list-elf','/src/build/bin/libggml-cuda.so')
 const log=docker('logs',row.cid)
 return {...diagnose(p,inventory,binary,log),nonce,image:p.image,engine:p.engine,profile:p.digest}
}
