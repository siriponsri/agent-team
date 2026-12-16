"""Offline, fail-closed admission of the local coding installer. No live-site claims."""
import hashlib, json, sys, re
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'site'))
import teamctl
def need(condition, message):
    if not condition: raise ValueError(message)
def sha(b): return hashlib.sha256(b).hexdigest()
def read(p): return json.loads(p.read_bytes())
def content(root,rel):
    p=root/rel
    need(not p.is_symlink() and p.resolve().is_relative_to(root) and p.is_file(), 'missing or unsafe '+rel)
    return p.read_bytes()
# Scope is fixed by this program, not chosen from the ledger's claimed state or an env var.
def groups():
    return {
     'install':['Done in'],
     'build':['tsc --noEmit','built in'],
     'coding':['SC04 live Pi','SC09 real journal','C06 native process-tree','SC10 persisted API','DR06 receipt substitution','single GPU denies pressure','two and three GPUs','CPU offloading','QA JSON observer','Coding profile keeps owner','K07 match every integrity','CLI submit','MCP Streamable HTTP','AHP 1.1 WebSocket','ACP 1 create'],
     'site':['test_crash_after_each_effect_receipt','test_gate_is_bound_to_source','test_install_credentials','test_uncertainty_and_defect'],
     'observer':['Ran '], 'acquire':['Ran '],
     'recovery':['DR12 held active job','recovery hold','rollback A'],
     'journey':[],
    }
def verify_logs(e,tree,lock):
    rec=read(e/'run.json')
    need(rec['scope']=='coding' and rec['tree']==tree and rec['lock']==lock,'stale software proof')
    expected=groups()
    need(set(rec['runs'])==set(expected),'incomplete coding run')
    for name,markers in expected.items():
        run=rec['runs'][name]
        body=content(e,name+'.log')
        need(run['exit']==0 and run['sha256']==sha(body) and run['command'],'failed or altered '+name)
        log=body.decode()
        need(all(marker in log for marker in markers),'missing checks in '+name)
        if name=='coding':
            need(re.search(r'(?m)^ℹ pass [1-9]\d*$',log) and all(('ℹ '+s+' 0\n') in log for s in ['fail','skipped','cancelled']),'incomplete unit tests')
        if name in ('site','observer','acquire'):
            need(log.strip().endswith('OK') and re.search(r'Ran [1-9]\d* tests',log),'incomplete '+name)
    index=read(e/'journey.log')
    need(index['profileHash']==tree and index['session']==rec['session'],'stale journey')
    for key,markers in {'api':['PASS coding scope isolation','Q02 ','Q03 ','Q09 ','PASS SC02','PASS real PostgreSQL','PASS real Pi synthetic full stack'],'browser':['PASS topology stream reconnect','Browser workflow','"scope":"coding"'],'review':['Q08 reproduced both faults'],'migration':['G04 offline PostgreSQL recovery']}.items():
        digest=index[key]
        need(re.fullmatch(teamctl.HEX,digest),'bad journey digest')
        raw=content(e,digest+'.json')
        item=json.loads(raw)
        need(sha(raw)==digest and item['profileHash']==tree and item['session']==rec['session'] and item['status']==0 and all(m in item['stdout'] for m in markers),'bad journey '+key)
    need(len(set(index['images']))==2,'screenshots missing')
    for digest in index['images']:
        need(re.fullmatch(teamctl.HEX,digest) and sha(content(e,digest+'.json'))==digest,'changed screenshot')
    return list(expected)
def check(root=ROOT):
    tree=teamctl.seal(root)
    entries=read(root/'SOURCE_MANIFEST.json')['files']
    need(sha(json.dumps(entries,sort_keys=True,ensure_ascii=False,separators=(',',':')).encode())==tree,'tree mismatch')
    ledger=read(root/'COMPLETION_LEDGER.json')
    need(ledger['source']['tree_sha256']==tree and ledger['record_kind']=='RELEASE_EVIDENCE','wrong release')
    ids=[x['id'] for x in read(root/'acceptance/REQUIREMENTS.json')['requirements']]
    need(len(ids)==len(set(ids))==len(ledger['requirements'])==115 and set(ids)=={x['id'] for x in ledger['requirements']},'lost scope')
    audit={r['id']:r for r in ledger['audit_findings']}
    required={p+str(i).zfill(2) for p,n in [('SC',15),('DR',13),('HC',10)] for i in range(1,n+1)}
    need(set(audit)==required and len(ledger['audit_findings'])==38,'audit missing')
    for key in sorted(required-{'SC01','SC15','DR13'}):
        need(audit[key]['status']=='CLOSED_VERIFIED' and audit[key]['closure_paths'],'open coding finding '+key)
    # DR13 full-program sign-off remains independent. The installer has its own
    # source, clean build, task, adapter, site, rollback and resource checks.
    need('TEAM_RELEASE_SCOPE: coding' in (root/'compose.qml.yaml').read_text(),'deployment scope')
    lock=sha(content(root,'pnpm-lock.yaml'))
    need(lock==read(root/'docs/build/DEPENDENCIES.json')['lockSHA256'],'lock mismatch')
    scan=read(root/'evidence/weight-scan.json')
    need(scan['tree']==tree and scan['result']=='PASS' and scan['suspected_weight_files']==0 and ledger['weight_policy']['local_real_payload_count']==0,'local payload')
    for item in read(root/'PACKAGE_MANIFEST.json')['files']:
        need(not re.search(r'\.(gguf|safetensors|pt|pth|bin|onnx|part|pem|key|sqlite)$',item['path'],re.I),'forbidden payload')
    checks=verify_logs(root/'evidence/coding',tree,lock)
    return dict(scope='coding',state='DEPLOYMENT_READY',result='PASS',tree=tree,checks=checks,installation='eligible for site preflight',activation='NOT_RUN',research='separate full ledger')
if __name__=='__main__':
    try:
        need(sys.argv[1:]==['--gate','DEPLOYMENT_READY'],'expected --gate DEPLOYMENT_READY')
        print(json.dumps(check(),indent=2))
    except Exception as ex:
        print(json.dumps(dict(scope='coding',result='FAIL',reason=str(ex))))
        sys.exit(1)
