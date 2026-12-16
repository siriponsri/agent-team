"""Operator-only paired JSON endpoint trials on a digest-approved synthetic input."""
import json,sys
from pathlib import Path
from fleet import *
def compare(c,grant,payload):
    require(grant['purpose']=='synthetic-paired' and grant['expires']>clock() and grant['input']==digest(payload) and grant['binding']==digest(c),'grant')
    services={s['id']:s for s in registry(c)}
    require(len(grant['ids'])==2 and len(set(grant['ids']))==2,'pair')
    selected=[services[k] for k in grant['ids']]
    require(all(s['mode']=='managed' and 'managed' in s['grants'] and s['kind'] in ('medgemma','lens') for s in selected),'managed test endpoints only')
    rows=[]
    for s in selected:
        require(grant['expires']>clock(),'expired')
        q=load(c['qa']['file']);b=c['qa']
        require(q['source']==b['source'] and q['samples']>=b['samples'] and 0<=clock()-q['at']<=b['ageMs'] and not any(q[k] for k in ['errors','oom','queue','active','drain']) and 0<q['p95']<=min(b['maxP95'],b['baseline']*(1+b['degradationPct']/100)),'QA')
        start=clock();reply=json.loads(request(s,'/predict',payload))
        rows.append(dict(id=s['id'],runtime=s['runtimeSha256'],ms=clock()-start,result=digest(reply)))
    return dict(grant=digest(grant),input=digest(payload),runs=rows,equal=rows[0]['result']==rows[1]['result'])
if __name__=='__main__':
    c,g,x=[load(private(p)) for p in sys.argv[1:]]
    require(c['machine']==hashlib.sha256(Path('/etc/machine-id').read_text().strip().encode()).hexdigest() and os.path.ismount('/data'),'host')
    print(json.dumps(compare(c,g,x)))
