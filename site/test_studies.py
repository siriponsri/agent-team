import sys,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'ops'))
from statistics_lab import paired,horizon,stamp
class Studies(unittest.TestCase):
 def test_J07_human_crossing_and_unidentified(self):
  rows=[dict(id=(f,d,i),family=str(f),humanMinutes=2**d,passed=i<4-d,agentMs=500,idleMs=400,activeMs=90,steps=3,uptimeMs=10000000) for f in range(8) for d in range(5) for i in range(4)]
  data=dict(scope='synthetic',baseliner='fixture',skill='simulated',rubric='boolean',thresholdRule='all tests',rows=rows)
  r=horizon(data)
  self.assertAlmostEqual(r['fit']['h50HumanMinutes'],4)
  self.assertEqual((r['agentMs'],r['activeMs'],r['maxServiceUptimeMs'],r['steps'],r['successFraction']),(80000,14400,10000000,480,.5))
  self.assertEqual(r['identifiedResamples'],400)
  for change in [dict(passed=True),dict(humanMinutes=None),dict(humanMinutes=5)]:
   self.assertNotIn('fit',horizon(dict(data,rows=[dict(x,**change) for x in rows])))
  self.assertNotIn('fit',horizon(dict(data,baseliner=None)))
  with self.assertRaises(ValueError):horizon(dict(data,rows=rows+rows))
 def test_J06_SYNTHETIC_DEMO_family_missing_and_drift(self):
  p=dict(base='x',candidate='y',repeats=2,rubric='tests',metric='pass_delta',tasks=[dict(id=i,head=str(i),family=i) for i in range(8)])
  rows=[dict(task=i,repeat=j,arm=a,job=(i,j,a),head=str(i),environment='clean',profile=p[a],plan=stamp(p),state='fail' if a=='base' else 'pass',ms=2,tokens=1,tools=1,retries=0,humanEdits=0,costMicros=0) for i in range(8) for j in range(2) for a in ('base','candidate')]
  result=paired(p,rows)
  self.assertEqual(result['interval95'],[1,1])
  self.assertEqual(result['costs']['base']['ms'],32)
  for cut in [[],rows[:-1],[dict(rows[0],state='unknown')]+rows[1:],[dict(rows[0],tokens=None)]+rows[1:]]:
   self.assertEqual(paired(p,cut)['status'],'INCONCLUSIVE')
  with self.assertRaises(ValueError):paired(dict(p,rubric='other'),rows)
  with self.assertRaises(ValueError):paired(p,[dict(rows[0],head='unmatched')]+rows[1:])
 def test_L16_failed_release_keeps_evidence_and_requires_new_recheck(self):
  import tempfile,json
  from defects import digest,capture,correction
  with tempfile.TemporaryDirectory() as d:
   root=Path(d)
   x=dict.fromkeys(['source','image','profile','site','operation'],'a'*64)
   x.update(requirement='L06',cause='migration',result='FAIL',expected='ready',observed='failed',safeState='stopped',log='Authorization: Bearer PRIVATE\n'+'z'*5000,reproduce='teamctl inspect')
   pid=capture(root,x)
   file=root/(pid+'.json')
   before=file.read_bytes()
   self.assertNotIn(b'PRIVATE',before)
   self.assertEqual(len(json.loads(before)['log']),2048)
   self.assertEqual(pid,capture(root,x))
   for k,v in [('qa-pressure','LIMIT'),('permissions','SITE'),('adapter','WORK'),('missing-feature','WORK'),('runtime','WORK')]:
    self.assertEqual(json.loads((root/(capture(root,dict(x,cause=k))+'.json')).read_bytes())['category'],v)
   with self.assertRaises(ValueError):capture(root,dict(x,result='PASS'))
   reg=root/'reg';log=root/'log';log.write_text('fixture migration regression')
   fix=dict(parent=pid,newSource='b'*64,regression=reg,log=log,recheck='repeat migration under QA limits')
   for status in ('FAIL','PASS'):
    reg.write_text(json.dumps(dict(result=status,tree=fix['newSource'],cases=['L06'],log=digest(log.read_bytes()))))
    fix.update(regressionDigest=digest(reg.read_bytes()))
    if status=='FAIL':
     with self.assertRaises(ValueError):correction(root,fix)
    else:
     out=correction(root,fix)
     self.assertEqual(json.loads((root/(out+'.json')).read_bytes())['result'],'NOT_RUN')
   self.assertEqual(file.read_bytes(),before)
   log.write_text('changed')
   with self.assertRaises(ValueError):correction(root,fix)
 def test_H04_parallel_recovery_unknown_and_pause(self):
  import tempfile,concurrent.futures,sqlite3
  from study import apply
  with tempfile.TemporaryDirectory() as d:
   file=Path(d)/'study.db'
   def run(**x):return apply(file,x)
   h='a'*64
   cap=dict(calls=1,tokens=40,tools=2,ms=120)
   run(op='start',action='freeze',source=h,profile=h,scorer=h,split=h,limit=dict(cap,calls=2))
   def attempt(i):
    try:return run(op=str(i),action='reserve',role='oracle',request=h,max=cap)['dispatch']
    except ValueError:return False
   with concurrent.futures.ThreadPoolExecutor(8) as pool:out=list(pool.map(attempt,range(8)))
   self.assertEqual(sum(out),1)
   idx=out.index(True)
   self.assertFalse(attempt(idx))
   view=lambda:run(action='inspect')
   self.assertEqual(view()['remaining']['tokens'],0)
   run(action='pause',head=view()['head'],op='stop',checkpoint=h)
   settlement=dict(action='settle',op='charge',reservation=str(idx),request=h,outcome='failed',actual=dict(cap,tokens=5,tools=0,ms=1),receipt=h)
   run(**settlement)
   self.assertTrue(run(**settlement)['replayed'])
   self.assertEqual(view()['remaining']['tokens'],35)
   small=dict(action='reserve',op='more',role='target',request=h,max=dict(cap,tokens=10,ms=100))
   with self.assertRaises(ValueError):run(**small)
   run(action='resume',head=view()['head'],op='go',checkpoint=h)
   self.assertTrue(run(**small)['dispatch'])
   with self.assertRaises(ValueError):run(**dict(small,role='merge'))
   db=sqlite3.connect(file)
   db.execute("delete from journal where op='charge'");db.commit();db.close()
   with self.assertRaises(ValueError):view()
