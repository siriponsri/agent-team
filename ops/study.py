"""Durable reservations for offline, operator-owned study workers."""
from statistics_lab import stamp,require
import sqlite3,json,sys,re
from pathlib import Path
def budget(x):
 require(set(x)=={'calls','tokens','tools','ms'} and all(type(n)==int and 0<=n<2**52 for n in x.values()),'budget')
 return x
def apply(file,x):
 db=sqlite3.connect(file,timeout=10)
 db.row_factory=sqlite3.Row
 try:
  db.execute('pragma synchronous=FULL')
  db.execute('begin immediate')
  db.execute('create table if not exists journal(seq integer primary key, op text unique, data text, digest text unique)')
  prev='0'*64;limit=None;state=None;spent={};pending={};replay=None
  for row in db.execute('select * from journal order by seq'):
   y=json.loads(row['data'])
   require(row['digest']==stamp([prev,y]) and row['op']==y['op'],'journal integrity')
   prev=row['digest']
   if y['op']==x.get('op'):
    require(x==y,'reused operation')
    replay=prev
   if y['action']=='freeze':
    limit=y['limit'];state='running'
   if y['action']=='reserve':
    pending[y['op']]=y
    spent[y['op']]=y['max']
   if y['action']=='settle':
    del pending[y['reservation']]
    spent[y['reservation']]=y['actual']
   if y['action']=='pause':state='paused'
   if y['action']=='resume':state='running'
  if replay:return dict(replayed=True,digest=replay,dispatch=False)
  available={k:v-sum(r[k] for r in spent.values()) for k,v in (limit or {}).items()}
  a=x['action']
  if a=='inspect':return dict(state=state,head=prev,remaining=available,pending=list(pending))
  require(re.fullmatch('[a-zA-Z0-9_-]{1,96}',x['op']),'operation')
  if a=='freeze':
   require(not limit and budget(x['limit'])['calls']>0 and all(re.fullmatch('[a-f0-9]{64}',x[k]) for k in ['source','scorer','split','profile']),'immutable plan')
  elif a=='reserve':
   require(state=='running' and x['role'] in ('target','optimizer','merge','verifier','oracle','judge','embedding') and re.fullmatch('[0-9a-f]{64}',x['request']),'role or pause')
   require(budget(x['max'])['calls']==1 and x['max']['ms']>0 and all(x['max'][k]<=v for k,v in available.items()),'exhausted')
  elif a=='settle':
   r=pending.get(x['reservation'])
   require(r and x['request']==r['request'] and re.fullmatch('[0-9a-f]{64}',x['receipt']) and x['outcome'] in ('failed','completed','cancelled'),'receipt')
   require(budget(x['actual'])['calls']==1 and all(x['actual'][k]<=v for k,v in r['max'].items()),'overrun')
  elif a in ('pause','resume'):
   require(state==('running' if a=='pause' else 'paused') and x['head']==prev and re.fullmatch('[0-9a-f]{64}',x['checkpoint']),'state')
  else:raise ValueError('action')
  digest=stamp([prev,x])
  db.execute('insert into journal(op,data,digest) values(?,?,?)',(x['op'],json.dumps(x),digest))
  db.commit()
  return dict(digest=digest,dispatch=a=='reserve',replayed=False)
 finally:db.close()
if __name__=='__main__':print(json.dumps(apply(sys.argv[1],json.loads(Path(sys.argv[2]).read_bytes()))))
