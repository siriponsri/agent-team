"""Report publication, inventory, installation and activation as separate operations."""
from pathlib import Path
from hashlib import sha256
import json,subprocess,sys,re
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'site'))
import teamctl as ctl
def require(ok,msg):
 if not ok:raise ValueError(msg)
def manifest():
 tree=ctl.seal(ROOT)
 ledger=ctl.read(ROOT/'COMPLETION_LEDGER.json')
 require(tree==ledger['source']['tree_sha256'],'ledger tree mismatch')
 records=ctl.read(ROOT/'PACKAGE_MANIFEST.json')['files']
 for r in records:
  p=ROOT/r['path']
  require(not re.search(r'\.(gguf|onnx|safetensors|pth|pem|sqlite|pt|key|bin)$',p.name,re.I), 'review '+r['path'])
  data=p.read_bytes()
  require(not re.search(rb'-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|(?:ghp_|github_pat_)[A-Za-z0-9_]{28,}',data),'credential candidate '+r['path'])
 for folder in ['site','templates']:
  require(ctl.read(ROOT/folder/'QML_SITE_CONFIG.json')['ssh']['target'].endswith('.invalid'),'non-example SSH host')
 return tree
def handoff(report,tree):
 j=report['journal']
 active=report['active']
 require(report['site_id']=='qml' and report['command']=='report' and not j.get('uncertain'),'site or pending effect')
 require(j['binding']['release']==report['release_id']==active['release']==tree,'release drift')
 require(j['binding']['profile']==active['profile'] and report['plan_id']==active['plan'],'profile or plan drift')
 require(j['completed']==[k for k in ctl.STAGES if k!='rollback'],'incomplete activation')
 for stage in j['completed']:
  for step in ctl.STAGES[stage]:
   r=j['receipts'][stage+':'+step]
   require(r['sha256']==ctl.hashof(r['data']),'receipt mismatch')
 proof=j['receipts']['qualify:proof']['data']
 require(proof['profile']==active['profile'] and re.fullmatch(ctl.HEX,proof['report']),'qualification not bound')
 return {'release':tree,'activation_record':'consistent','model_report':proof['report'],'scope':'receipt consistency only'}
def main():
 tree=manifest()
 if len(sys.argv)>1:
  require(len(sys.argv)==3 and sys.argv[1]=='--report','expected --report FILE')
  print(json.dumps(handoff(ctl.read(Path(sys.argv[2])),tree)))
  return
 subprocess.run([sys.executable,'-B','ops/verify-repository.py'],cwd=ROOT,check=True)
 gate=subprocess.run([sys.executable,'-B','ops/coding_gate.py','--gate','DEPLOYMENT_READY'],cwd=ROOT,capture_output=True)
 result=json.loads(gate.stdout)
 print(json.dumps(dict(source=tree,repository='READY',site_inspect='AVAILABLE',installation='READY' if gate.returncode==0 and result['result']=='PASS' else 'BLOCKED',activation='NOT_ASSESSED',scope='coding',detail=result.get('reason'),full_scope='see COMPLETION_LEDGER.json'),indent=2))
if __name__=='__main__':main()
