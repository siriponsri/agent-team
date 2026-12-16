import test from "node:test"
import assert from "node:assert/strict"
import {readFileSync} from "node:fs"
import {createHash} from "node:crypto"
import {parse} from "yaml"
test("K07 match every integrity, name and version to lock, dependency inventory and CycloneDX",()=>{
 const read=(f:string)=>readFileSync(f,"utf8")
 const raw=read("pnpm-lock.yaml"), lock=parse(raw).packages
 const records=JSON.parse(read("docs/build/DEPENDENCIES.json"))
 const components=JSON.parse(read("docs/build/SBOM.cdx.json")).components
 assert.equal(createHash("sha256").update(raw).digest("hex"),records.lockSHA256)
 const keys=Object.keys(lock).sort()
 assert.deepEqual(records.packages.map((p:any)=>p.key).sort(),keys)
 assert.deepEqual(components.map((p:any)=>p.name+"@"+p.version).sort(),keys)
 for(const row of records.packages){
   const p=components.find((p:any)=>p.name+"@"+p.version===row.key)
   assert.equal(row.integrity,lock[row.key].resolution.integrity)
   const [alg,data]=row.integrity.split("-")
   assert(p.hashes.some((h:any)=>h.alg.toLowerCase().replace("-","")===alg&&h.content===Buffer.from(data,"base64").toString("hex")))
   assert(p.licenses.length>0)
 }
 console.log("K07",keys.length,"components")
})
