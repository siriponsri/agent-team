import unittest
from unittest.mock import patch
import fleet as f

class Gate(unittest.TestCase):
    def test_policy(self):
        # Use a real root-owned read-only path for the metadata check only.
        with patch.object(f,'DR_POLICY',f.Path('/etc/os-release').resolve()):
            for hold in [True,None,0,'false',False]:
                with patch.object(f.Path,'read_bytes',return_value=f.pack(dict(maintenanceHold=hold,probe={'scope':{}}))):
                    if hold is False:
                        self.assertIn('scope',f.dr_policy())
                    else:
                        with self.assertRaises(ValueError): f.dr_policy()
    def test_projection(self):
        scope=dict(source='qa',kind='test',model='test',build='A',revision='B',uuid='GPU-test')
        policy=dict(policyDigest='d',maxQAms=200,scope=scope,minSamples=21,maxAgeMs=12000,windowMs=300000)
        signal=dict(policyDigest='d',p95=100,at=10000,samples=21,scope=scope)
        f.verify_projection(signal,policy,20000)
        for changes in [dict(policyDigest='old'),dict(p95=201),dict(at=9999),dict(at=20001),dict(samples=20),dict(samples=21.5),
                        *(dict(scope={**scope,k:'other'}) for k in scope)]:
            with self.assertRaises(ValueError): f.verify_projection({**signal,**changes},policy,20000)
    def test_hold_before_inventory(self):
        with patch.object(f,'dr_policy',side_effect=ValueError('hold')),patch.object(f,'inventory') as inv:
            with self.assertRaisesRegex(ValueError,'hold'): f.check({}, {})
            inv.assert_not_called()
    def test_probe_timeout_quarantines(self):
        import tempfile
        service=dict(id='test',mode='adopted',grants=['probe'],model={'alias':'test'})
        with tempfile.TemporaryDirectory() as tmp, patch.object(f,'DB',f.Path(tmp)), patch.object(f,'artifact',return_value=[[2,'3',4]]), patch.object(f,'check',return_value={'policyDigest':'a'}), patch.object(f,'request',side_effect=[b'{"data":[{"id":"test"}]}',TimeoutError()]):
            with self.assertRaises(TimeoutError): f.challenge(service,{})
            self.assertEqual(f.load(f.DB/'unknown')['kind'],'probe')
    def test_dispatch_policy_rotation_and_busy(self):
        with patch.object(f,'check',return_value={'policyDigest':'b'}):
            with self.assertRaisesRegex(ValueError,'dispatch held'): f.confirm_dispatch({}, {}, {'policyDigest':'a'})
        with patch.object(f,'check',side_effect=ValueError('busy')):
            with self.assertRaisesRegex(ValueError,'busy'): f.confirm_dispatch({}, {}, {'policyDigest':'a'})
    def test_receipt_invalidated(self):
        with patch.object(f,'artifact',return_value=[1]),patch.object(f,'check',return_value={'policyDigest':'b'}):
            r=dict(binding=f.digest({}),service='test',instance=[1],tool='proof',policyDigest='a')
            with self.assertRaisesRegex(ValueError,'policy changed'): f.review({'id':'test'}, {}, r)

    def test_pressure_requires_evidence(self):
        row='some avg10=0.25 avg60=0.10 avg300=0.05 total=123'
        self.assertEqual(f.host_pressure(0.25,row),0.25)
        for limit in [0.24,None,False,float('nan'),-1,101]:
            with self.assertRaises(ValueError): f.host_pressure(limit,row)
        for data in ['',row+'\n'+row,row.replace('some','full')]:
            with self.assertRaises(ValueError): f.host_pressure(1,data)
    def test_swap_counters(self):
        with patch.object(f.Path,'read_text',return_value='pswpin 3\npswpout 4\n'):
            self.assertEqual(f.swap_activity(),{'pswpin':'3','pswpout':'4'})
        with patch.object(f.Path,'read_text',return_value='pswpin 3\n'):
            with self.assertRaises(ValueError): f.swap_activity()
