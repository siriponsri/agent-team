"""Operator side. No process in the agent container can publish to /policy."""
import argparse,hashlib,json,os,re,sys,uuid,fcntl
from pathlib import Path
def sha(x):return hashlib.sha256(json.dumps(x,sort_keys=True,separators=(',',':')).encode()).hexdigest()
def need(ok):
    if not ok:raise ValueError('evolution guard')
def candidate(trace,parent):
    need(trace['split']=='selection' and trace['approved'] is True and trace['tools']>0)
    p=dict(maxTools=min(256,trace['tools']+4),profiles={})
    for role,profile in trace['routes'].items():
        need(role in ('main','planner','frontend','backend','reviewer') and re.fullmatch('[a-zA-Z0-9_-]+',profile))
        need(trace['kind'] in ('general','risk','ui','review'))
        p['profiles'][trace['kind']+'.'+role]=profile
    if trace.get('skill'):
        need(re.fullmatch('[a-zA-Z0-9_-]+',trace['skill']))
        p['skill']=trace['skill']
    return {'parent':parent,'trace':sha(trace),'policy':p,'family':trace['family']}
def evaluate(tasks,c,rows):
    need(len(tasks)>=2 and {t['split'] for t in tasks}=={'selection','holdout'})
    for k in ('id','head','family','oracle'):
        need(len(set(t[k] for t in tasks))==len(tasks))
    need(len(rows)==len(tasks)*2 and len({r['job'] for r in rows})==len(rows))
    pairs=[];seen=set()
    for task in tasks:
        if task['split']=='holdout':need(task['family']!=c['family'])
        arms=[]
        for arm in ['base','shadow']:
            matching=[r for r in rows if r['task']==sha(task) and r['arm']==arm]
            need(len(matching)==1)
            r=matching[0]
            need(r['release']==(sha(c) if arm=='shadow' else c['parent']) and r['oracle']==task['oracle'])
            need(r['job'] and r['job'] not in seen and r['qaOK'] is True and r['passed'] is True)
            seen.add(r['job'])
            for k in ['ms','tokens','tools','costMicros','qaP95']:
                need(type(r[k])==int and 0<=r[k]<=task['limits'][k])
            need(r['ms']>0 and r['qaP95']>0 and r['tokens']>0)
            arms.append(r)
        a,b=arms
        need(a['environment']==b['environment'] and b['tools']<=a['tools'] and b['costMicros']<=a['costMicros'])
        pairs.append(dict(id=task['id'],split=task['split'],delta={k:b[k]-a[k] for k in task['limits']}))
    return dict(candidate=sha(c),suite=sha(tasks),receipts=sha(rows),pairs=pairs)
def read(p):return json.loads(Path(p).read_bytes())
def store(p,x):
    with p.open('x') as f:json.dump(x,f,sort_keys=True)
def publish(root,action,params):
    current=root/'router.json'
    old=read(current) if current.exists() else None
    parent=old['revision'] if old else None
    if action=='propose':
        record=candidate(read(params[0]),parent)
        suite=read(params[1])
        record['suite']=sha(suite)
        record['previousHash']=sha(old)
        rev=sha(record)
        store(root/(rev+'.proposal'),dict(record=record,previous=old))
        print(rev);return
    rev=params[0];need(re.fullmatch('[a-f0-9]{64}',rev))
    obj=read(root/(rev+'.proposal'));rec=obj['record'];need(sha(rec)==rev and rec["previousHash"]==sha(obj["previous"]))
    if action=='stage':
        destination=Path(params[1])
        need(destination.resolve()==destination and destination.is_dir() and destination!=root and not destination.is_relative_to(root))
        store(destination/'router.json',dict(**rec['policy'],revision=rev))
        (destination/'router.json').chmod(0o644)
        return
    if action=='rollback':
        need(parent==rev and (obj['previous'] or {}).get('revision')==rec['parent'])
        new=obj['previous']
    else:
        need(parent==rec['parent'])
        if action=='shadow':
            suite=read(params[1]);need(sha(suite)==rec['suite'])
            rows=read(params[2])
            attempt=root/(rev+'.attempt')
            store(attempt,dict(rows=sha(rows)))
            result=evaluate(suite,rec,rows)
            store(root/(rev+'.result'),result);print(sha(result));return
        result=read(root/(rev+'.result'))
        need(result['candidate']==rev and result['suite']==rec['suite'] and sha(result)==params[1])
        need(action=='promote' and params[2]=='--owner-approved')
        new=dict(**rec['policy'],revision=rev)
    store(root/(uuid.uuid4().hex+'.transition'),dict(action=action,previous=old,new=new))
    if new is None:current.unlink()
    else:
        p=root/uuid.uuid4().hex;store(p,new);p.chmod(0o644);os.replace(p,current)
if __name__=='__main__':
    root=Path('/data/agent-team/config')
    need(os.geteuid()==0 and root.resolve()==root and root.stat().st_uid==0 and not root.stat().st_mode&0o022)
    os.umask(0o077)
    with (root/'.shadow.lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        publish(root,sys.argv[1],sys.argv[2:])
