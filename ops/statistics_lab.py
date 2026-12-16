"""Offline evaluator for owner-controlled task evidence. Never infers a GPU result."""
import json,math,random,sys,hashlib,statistics
from collections import defaultdict
from pathlib import Path
def require(value,msg):
    if not value: raise ValueError(msg)
def stamp(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':'),allow_nan=False).encode()).hexdigest()
def positive(n):return type(n) in (int,float) and math.isfinite(n) and n>0
def bounds(x):
    s=sorted(x);return [s[int((len(s)-1)*f)] for f in (.025,.975)]
def fit(points):
    # Logistic MLE on log2 human minutes, declining success. Reject separation.
    x=[math.log2(d) for d,y in points];y=[v for _,v in points]
    if len(set(y))<2 or max(x)-min(x)<2:return
    a=b=0.
    for _ in range(60):
        p=[1/(1+math.exp(-max(-40,min(40,a+b*t)))) for t in x]
        w=[v*(1-v) for v in p]
        g=sum(i-j for i,j in zip(y,p));h=sum((i-j)*t for i,j,t in zip(y,p,x))
        A=sum(w);B=sum(u*t for u,t in zip(w,x));C=sum(u*t*t for u,t in zip(w,x));det=A*C-B*B
        if det<1e-9:return
        da=(C*g-B*h)/det;db=(A*h-B*g)/det
        a+=da;b+=db
        if abs(da)+abs(db)<1e-8:
            if b>=-1e-7 or not min(x)<=-a/b<=max(x):return
            return dict(intercept=a,slope=b,h50HumanMinutes=2**(-a/b))
def horizon(record):
    rows=record['rows'];out=dict(status='INCONCLUSIVE',input=stamp(record),scope=record['scope'],reliability95=None,method='logistic on log2 human minutes, family cluster bootstrap seed 713')
    require(record['scope'] in ('synthetic','observed'),'scope')
    if not rows or not all(record.get(k) for k in ['baseliner','skill','rubric','thresholdRule']):return out
    families=defaultdict(list);ids=set()
    for r in rows:
        if not positive(r.get('humanMinutes')) or not r.get('family'):return out
        require(r['id'] not in ids and type(r['passed']) is bool and positive(r['agentMs']) and 0<=r['idleMs']<=r['agentMs'],'observation')
        require(all(type(r.get(k))==int and r[k]>=0 for k in ['steps','activeMs','uptimeMs']) and r['activeMs']+r['idleMs']<=r['agentMs'],'clock')
        ids.add(r['id']);families[r['family']].append((r['humanMinutes'],r['passed']))
    out.update(n=len(rows),families=len(families),agentMs=sum(r['agentMs'] for r in rows),idleMs=sum(r['idleMs'] for r in rows))
    out.update(activeMs=sum(r['activeMs'] for r in rows),steps=sum(r['steps'] for r in rows),maxServiceUptimeMs=max(r['uptimeMs'] for r in rows),successFraction=sum(r['passed'] for r in rows)/len(rows))
    if len(families)<4 or len(rows)<16 or any(len(v)<2 for v in families.values()):return out
    points=sum(families.values(),[]);model=fit(points)
    if not model:return out
    rng=random.Random(713);boot=[];rates=[]
    for _ in range(400):
        draw=sum(rng.choices(list(families.values()),k=len(families)),[])
        rates.append(sum(y for x,y in draw)/len(draw))
        sample=fit(draw)
        if sample:boot.append(sample['h50HumanMinutes'])
    out.update(identifiedResamples=len(boot),reliability95=bounds(rates))
    if len(boot)>=360:out.update(status='ESTIMATED',fit=model,interval95=bounds(boot))
    return out
def paired(plan,rows):
    require(plan['repeats']>=2 and plan['base']!=plan['candidate'] and plan['rubric'] and plan['metric']=='pass_delta','plan')
    frozen=stamp(plan)
    required={(t['id'],n,arm) for t in plan['tasks'] for n in range(plan['repeats']) for arm in ('base','candidate')}
    require(len(required)==2*len(plan['tasks'])*plan['repeats'],'duplicates')
    observed={};ids=set();missing=[]
    costs={arm:dict(ms=0,tokens=0,tools=0,retries=0,humanEdits=0,costMicros=0) for arm in ('base','candidate')}
    for r in rows:
        key=r['task'],r['repeat'],r['arm']
        require(key in required and key not in observed and r['job'] not in ids and r['plan']==frozen and r['profile']==plan[r['arm']],'drift')
        require(r['state'] in ('pass','fail','cancelled','invalid','unknown','infrastructure'),'state')
        ids.add(r['job']);observed[key]=r
        for k in costs[r['arm']]:
            if r.get(k) is None:missing.append([r['job'],k]);costs[r['arm']][k]=None;continue
            require(type(r[k])==int and r[k]>=0,'usage')
            if costs[r['arm']][k] is not None:costs[r['arm']][k]+=r[k]
    out=dict(status='INCONCLUSIVE',plan=frozen,n=len(rows),expected=len(required),costs=costs,unmeasured=missing,failures=[r['job'] for r in rows if r['state']!='pass'],rows=stamp(rows))
    if not required or set(observed)!=required:return out
    clusters=defaultdict(list)
    for t in plan['tasks']:
        for n in range(plan['repeats']):
            a,b=[observed[t['id'],n,k] for k in ('base','candidate')]
            require(a['head']==b['head']==t['head'] and a['environment']==b['environment'],'unpaired')
            if any(r['state'] not in ('pass','fail') for r in (a,b)):return out
            clusters[t['family']].append(int(b['state']=='pass')-int(a['state']=='pass'))
    means=list(map(statistics.mean,clusters.values()))
    out.update(families=len(means),delta=statistics.mean(means))
    if len(means)<8 or missing:return out
    rng=random.Random(713);lo,hi=bounds([statistics.mean(rng.choices(means,k=len(means))) for _ in range(1000)])
    out.update(interval95=[lo,hi],status='IMPROVED' if lo>0 else 'REGRESSED' if hi<0 else 'INCONCLUSIVE')
    return out
if __name__=='__main__':
    args=[json.loads(Path(f).read_bytes()) for f in sys.argv[2:]]
    print(json.dumps({'paired':paired,'horizon':horizon}[sys.argv[1]](*args),indent=2))
