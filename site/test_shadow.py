import contextlib,io
import unittest,tempfile,sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'ops'))
import evolution as e
class Shadow(unittest.TestCase):
    def test_shadow(self):
        self.enterContext(contextlib.redirect_stdout(io.StringIO()))
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            limits=dict(tokens=100,ms=500,tools=8,costMicros=0,qaP95=300)
            tasks=[dict(id=k,head=k,family=k,split=k,oracle=k,limits=limits) for k in ('selection','holdout')]
            trace=dict(split='selection',family='selection',tools=3,kind='ui',routes={'frontend':'coder'},approved=True)
            e.store(root/'trace',trace);e.store(root/'suite',tasks)
            e.publish(root,'propose',[root/'trace',root/'suite'])
            prop=next(root.glob('*.proposal'));rev=prop.stem
            rec=e.read(prop)['record']
            rows=[dict(**limits,job=t['id']+arm,arm=arm,passed=True,qaOK=True,environment='local',task=e.sha(t),oracle=t['oracle'],release=rev if arm=='shadow' else None) for t in tasks for arm in ['base','shadow']]
            for bad in [rows[:-1],rows[:3]+[dict(rows[3],qaOK=False)],rows[:3]+[dict(rows[3],tokens=101)]]:
                with self.assertRaises(ValueError):e.evaluate(tasks,rec,bad)
            e.store(root/'rows',rows)
            args=[rev,root/'suite',root/'rows']
            e.publish(root,'shadow',args)
            with self.assertRaises(FileExistsError):e.publish(root,'shadow',args)
            self.assertFalse((root/'router.json').exists())
            e.publish(root,'promote',[rev,e.sha(e.read(root/(rev+'.result'))),'--owner-approved'])
            self.assertEqual(e.read(root/'router.json')['revision'],rev)
            e.publish(root,'rollback',[rev])
            self.assertFalse((root/'router.json').exists())
