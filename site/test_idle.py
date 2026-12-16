import unittest
import fleet as f
import test_fleet
class Idle(unittest.TestCase):
 def setUp(self):
  x=test_fleet.Fleet();x.setUp()
  self.s,self.c=x.s,x.c
  scope=dict(source='dr',kind='fixture',model='fixture',build='one',revision='two',uuid='GPU-dr')
  self.p=dict(scope=scope,allowVerifiedIdle=True,maxAgeMs=10000,maxQAms=120,minSamples=20,windowMs=300000,policyDigest='d')
  self.q=dict(x.qa,status='verified-idle',verifiedIdle=True,complete=True,healthy=True,scope=scope,policyDigest='d',p95=None,errorRatePct=None,samples=0,requests=0,successfulSamples=0,ready=0,running=0,queued=0,unresolved=0)
  self.g={'GPU-dr':dict(owners={},free=11264),'GPU-ab':dict(owners={'q':90},sm='7.0',free=200)}
 def run_gate(self,**kw):
  q=dict(self.q,**kw)
  f.verify_projection(q,self.p,2100)
  return f.admit(self.s,self.c,q,self.g,1000,2100,verified_idle=True)
 def test_idle(self):
  self.assertIsNone(self.run_gate()['qa'])
  self.p['allowVerifiedIdle']=False
  with self.assertRaises(ValueError):self.run_gate()
 def test_hold(self):
  for k in ['active','queue','queued','running','ready','unresolved','oom','requests','errors','samples','successfulSamples','drain','p95']:
   with self.subTest(k=k),self.assertRaises(ValueError):self.run_gate(**{k:1})
 def test_device(self):
  for d in [dict(free=11263),dict(owners={'q':1}),dict(owners={'another':1})]:
   self.g['GPU-dr'].update(d)
   with self.assertRaises(ValueError):self.run_gate()
   self.g['GPU-dr'].update(free=11264,owners={})

 def test_transition(self):
  from unittest.mock import patch
  with patch.object(f,'check',return_value={'qa':123,'policyDigest':'d'}):
   with self.assertRaisesRegex(ValueError,'DR state changed'):
    f.confirm_dispatch({}, {}, {'qa':None,'policyDigest':'d'})
 def test_missing(self):
  for k in ['p95','errorRatePct','requests','healthy','verifiedIdle','complete','queued','running','ready','unresolved','oom','drain']:
   q=self.q.copy();del q[k]
   with self.subTest(k=k),self.assertRaises(ValueError):f.verify_projection(q,self.p,2100)

 def test_device_config(self):
  h=dict(DeviceRequests=[dict(Count=0,DeviceIDs=['GPU-ab'],Capabilities=[['gpu']])],Privileged=False,Devices=[],DeviceCgroupRules=[])
  info=dict(HostConfig=h,Config=dict(Env=['NVIDIA_VISIBLE_DEVICES=GPU-ab']),Mounts=[])
  f.idle_devices(self.s,info)
  for change in [dict(Privileged=True),dict(Devices=['x']),dict(DeviceCgroupRules=['x']),dict(DeviceRequests=[]),dict(DeviceRequests=[dict(h['DeviceRequests'][0],DeviceIDs=['GPU-dr'])])]:
   with self.assertRaises(ValueError):f.idle_devices(self.s,dict(info,HostConfig=dict(h,**change)))
  with self.assertRaises(ValueError):f.idle_devices(self.s,dict(info,Config=dict(Env=['NVIDIA_VISIBLE_DEVICES=all'])))

 def test_idle_expiry(self):
  f.verify_projection(self.q,self.p,self.q['at']+3000)
  with self.assertRaises(ValueError):f.verify_projection(self.q,self.p,self.q['at']+3001)
