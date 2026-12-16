"""Capture only selected, reviewed, bounded notes. Run as the source reader."""
import hashlib,json,os,re,subprocess,sys,time
from pathlib import Path
def need(b):
    if not b:raise ValueError('scope, provenance or approval')
def capture(spec,run=subprocess.run):
    name=spec['source'];kind=spec['kind']
    need(re.fullmatch('[A-Za-z0-9_][a-zA-Z0-9_.-]{0,95}',name) and '..' not in name)
    if kind=='desktop-private':
        path=Path(spec['file'])
        need(path.resolve()==path and path.is_relative_to(Path.home()) and path.stat().st_uid==os.getuid() and not path.stat().st_mode&0o077)
        text=path.read_text()
    else:
        args,body={'shared-policy':(['qml-memory',name],None),'project':(['qml-memory',name],None),'skill':(['qml-skills',name],None),'ai-memory':(['qml-team-memory'],json.dumps({'name':'memory_read_page','arguments':{'path':name}}))}[kind]
        text=run(args,input=body,text=True,capture_output=True,timeout=15,check=True).stdout
    need(0<len(text)<=4096)
    h=hashlib.sha256(text.encode()).hexdigest()
    need(h==spec['version'] and spec['expires']>time.time()*1000 and spec['workspace'] and spec['role'])
    if kind in ('shared-policy','project'):
        git=run(['git','-C','/data/qml/memory','rev-parse','HEAD'],text=True,capture_output=True,check=True).stdout.strip()
        need(git==spec['reviewedCommit'] and not run(['git','-C','/data/qml/memory','status','--porcelain'],text=True,capture_output=True,check=True).stdout)
    return dict(kind=kind,workspace=spec['workspace'],role=spec['role'],source=name,version=h,text=text,expires=spec['expires'])
def export(rows,path):
    need(all(r['kind']!='desktop-private' for r in rows))
    with path.open('x') as f:json.dump(rows,f)
if __name__=='__main__':
    os.umask(0o077)
    rows=[capture(s) for s in json.loads(Path(sys.argv[1]).read_text())]
    if sys.argv[2]=='--local':
        need(all(r['kind']=='desktop-private' for r in rows))
        for r in rows:print(r['text'])
    else:export(rows,Path(sys.argv[2]))
