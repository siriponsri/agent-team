"""Generate the coding-only Work receipts in a disposable source copy."""
from coding_gate import ROOT, sha, read, verify_logs
from pathlib import Path
import os, shutil, json, subprocess, uuid, sys, tempfile
sys.path.insert(0,str(ROOT/'ops'))
from tree import entries, canonical
def main():
    os.chdir(ROOT)
    rows=entries()
    if rows!=read(ROOT/'SOURCE_MANIFEST.json')['files']:
        sys.exit('Source differs from manifest')
    tree=sha(canonical(rows))
    e=ROOT/'evidence/coding'
    e.mkdir(parents=True,exist_ok=False)
    rec=dict(scope='coding',tree=tree,lock=sha(Path('pnpm-lock.yaml').read_bytes()),session=str(uuid.uuid4()),runs={})
    env=dict(os.environ,TEAM_RELEASE_SCOPE='coding',TEAM_CODING_PROBE='1',NO_COLOR='1')
    def run(name,*args):
        print('Running',name,flush=True)
        proc=subprocess.run(args,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
        data=proc.stdout.decode(errors='replace').replace(str(ROOT),'<source>').encode() if name!='journey' else proc.stdout
        (e/(name+'.log')).write_bytes(data)
        rec['runs'][name]=dict(command=[a if name!='journey' or i!=2 else '<disposable>' for i,a in enumerate(args)],exit=proc.returncode,sha256=sha(data))
        (e/'run.json').write_text(json.dumps(rec,indent=2))
        proc.check_returncode()
    run('install','pnpm','install','--frozen-lockfile')
    run('build','pnpm','build')
    run('site',sys.executable,'-B','-m','unittest','discover','-s','site','-v')
    run('observer',sys.executable,'-B','ops/test_voyage.py','-v')
    run('acquire',sys.executable,'-B','gpu/test_acquire.py','-v')
    run('recovery','node','site/rehearsal.ts')
    tests=[str(p) for name in ['runner','gpu','catalog','clients','pi','ops'] for p in sorted(Path(name).glob('*.test.ts')) if p.name not in {'trainer.test.ts','campaign.test.ts','campaign-trace.test.ts'}]
    run('coding','node','--test','--test-concurrency=3',*tests)
    with tempfile.TemporaryDirectory() as tmp:
        run('journey','node','gpu/journey.ts',tmp,tree,rec['session'])
        for f in Path(tmp).glob('*.json'):
            if len(f.stem)==64 and sha(f.read_bytes())==f.stem:shutil.copy(f,e/f.name)
    print(verify_logs(e,tree,rec['lock']))
if __name__=='__main__': main()
