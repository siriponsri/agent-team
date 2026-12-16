"""Run on the sealed source archive. Clone manifest records in a temporary directory."""
import sys, tempfile, shutil, json, unittest
from pathlib import Path
from coding_gate import ROOT, check, read, sha

class Gate(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name).resolve()
        self.manifest=read(ROOT/'PACKAGE_MANIFEST.json')
        for entry in self.manifest['files']:
            p=entry['path']
            (self.root/p).parent.mkdir(exist_ok=True,parents=True)
            shutil.copyfile(ROOT/p,self.root/p)
        shutil.copyfile(ROOT/'PACKAGE_MANIFEST.json', self.root/'PACKAGE_MANIFEST.json')
    def edit(self,name,fn):
        p=self.root/name
        payload=read(p)
        fn(payload)
        p.write_text(json.dumps(payload))
        next(r for r in self.manifest['files'] if r['path']==name)['sha256']=sha(p.read_bytes())
        (self.root/'PACKAGE_MANIFEST.json').write_text(json.dumps(self.manifest))
    def test_independent(self):
        self.edit('COMPLETION_LEDGER.json',lambda d:next(x for x in d['requirements'] if x['id']=='J10')['work_verification'].update(status='BLOCKED'))
        self.assertEqual(check(self.root)['result'],'PASS')
    def test_tampered_code(self):
        (self.root/'control/team.ts').write_text('changed')
        with self.assertRaisesRegex(Exception,'SOURCE_MISMATCH'):check(self.root)
    def test_missing_scope(self):
        self.edit('COMPLETION_LEDGER.json',lambda d:d['requirements'].pop())
        with self.assertRaisesRegex(ValueError,'lost scope'):check(self.root)
    def test_missing_qa(self):
        self.edit('COMPLETION_LEDGER.json',lambda d:next(r for r in d['audit_findings'] if r['id']=='DR05').update(status='IN_PROGRESS'))
        with self.assertRaisesRegex(ValueError,'DR05'):check(self.root)
    def test_recovery(self):
        self.edit('evidence/coding/run.json',lambda d:d['runs']['recovery'].update(exit=1))
        with self.assertRaisesRegex(ValueError,'recovery'):check(self.root)
    def test_stale(self):
        self.edit('evidence/coding/run.json',lambda d:d.update(tree='0'*64))
        with self.assertRaisesRegex(ValueError,'stale'):check(self.root)
    def test_wrong_session(self):
        self.edit('evidence/coding/run.json',lambda d:d.update(session='swapped'))
        with self.assertRaisesRegex(ValueError,'stale journey'):check(self.root)
    def test_payload(self):
        self.edit('evidence/weight-scan.json',lambda d:d.update(suspected_weight_files=1))
        with self.assertRaisesRegex(ValueError,'payload'):check(self.root)
if __name__=='__main__':unittest.main()
