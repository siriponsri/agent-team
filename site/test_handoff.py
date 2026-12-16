import unittest,sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'ops'))
from readiness import handoff,ctl
from copy import deepcopy
class Handoff(unittest.TestCase):
 def test_receipts(self):
  tree='a'*64
  stages=list(ctl.STAGES)[:-1]
  records={}
  for stage in stages:
   for step in ctl.STAGES[stage]:
    value={'report':'b'*64,'profile':'small'} if step=='proof' else {'step':step}
    records[stage+':'+step]=dict(data=value,sha256=ctl.hashof(value))
  active=dict(profile='small',plan='c'*64,release=tree)
  example=dict(active=active,site_id='qml',command='report',release_id=tree,plan_id=active['plan'],journal=dict(binding=active.copy(),completed=stages,receipts=records))
  self.assertEqual(handoff(example,tree)['release'],tree)
  for change in [lambda x:x['journal'].update(uncertain='trial'),lambda x:x['journal']['completed'].append('rollback'),lambda x:x['active'].update(profile='different'),lambda x:x['journal']['receipts']['activate:smoke'].update(data={}),lambda x:x.update(release_id='0'*64)]:
   broken=deepcopy(example);change(broken)
   with self.assertRaises(ValueError):handoff(broken,tree)
