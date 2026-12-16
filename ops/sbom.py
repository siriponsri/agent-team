"""Resolve licenses for lock-only platform packages via exact npm metadata. Never fetch archives."""
import concurrent.futures as cf,json,urllib.request,urllib.parse,hashlib
from pathlib import Path
root=Path('docs/build')
packages=json.loads((root/'DEPENDENCIES.json').read_text())['packages']
def enrich(p):
 name,v=p['key'].rsplit('@',1)
 license=p['license']
 if not license:
  try:
   req='https://registry.npmjs.org/'+urllib.parse.quote(name,safe='@')+'/'+v
   j=json.load(urllib.request.urlopen(req,timeout=15))
   if j['dist']['integrity']!=p['integrity'] or j['name']!=name or j['version']!=v:raise ValueError('identity mismatch')
   license=j.get('license')
  except Exception as ex:print(p['key'],type(ex).__name__)
 alg,value=p['integrity'].split('-',1)
 import base64
 ref='pkg:npm/'+name.replace('@','%40')+'@'+v
 c=dict(type='library',name=name,version=v,purl=ref,hashes=[{'alg':alg.upper().replace('SHA','SHA-'),'content':base64.b64decode(value).hex()}],properties=[dict(name='resolution',value=p['source'])])
 if license:c['licenses']=[{'license':{'name':str(license)}}]
 return c
with cf.ThreadPoolExecutor(max_workers=6) as pool: items=list(pool.map(enrich,packages))
(root/'SBOM.cdx.json').write_text(json.dumps({'bomFormat':'CycloneDX','specVersion':'1.5','version':1,'components':items},indent=2))
print('packages',len(items),'unresolved licenses',[p['name'] for p in items if 'licenses' not in p])
