"""Synthetic local registry tests. No connection to any host."""
import json
import os
from pathlib import Path
import tempfile
import unittest
from test_voyage_projection import host


class Registry(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(tmp.name)
        Path('www/assets').mkdir(parents=True)
        Path('feed').mkdir()
        import voyage_origin as origin
        self.origin = origin
        self.now = 1_790_000_000.0
        self.registry = Path('servers.json')
        self.rows = [dict(id=k, name=k.upper(), enabled=True, environment=env)
                     for k, env in [('qml', 'Shared'), ('training', 'QA')]]
        self.first = Path('feed/voyage.json')
        self.second = Path('feed/training.snapshot.json')
        self.write(self.first, 'qml')
        self.write(self.second, 'training')

    def write(self, path, key, age=0):
        data = host(self.now - age)
        data['servers'][0].update(id=key, name='spoof', environment='spoof')
        path.write_text(json.dumps(data))
        os.utime(path, (self.now - 1, self.now - 1))

    def read(self):
        self.registry.write_text(json.dumps(self.rows))
        return json.loads(self.origin.registry_feed(self.registry, self.now))

    def test_registered_identity(self):
        doc = self.read()
        self.assertEqual([(x['name'], x['environment']) for x in doc['servers']],
                         [('QML', 'Shared'), ('TRAINING', 'QA')])
        self.assertEqual(doc['unavailable'], [])

    def test_missing_and_disabled(self):
        self.second.unlink()
        self.assertEqual(self.read()['unavailable'][0]['reason'], 'NO_DATA')
        self.rows[1]['enabled'] = False
        self.assertEqual(self.read()['unavailable'][0]['reason'], 'DISABLED')

    def test_stale_isolated_and_all_stale_rejected(self):
        self.write(self.first, 'qml', 21)
        doc = self.read()
        self.assertEqual([s['id'] for s in doc['servers']], ['training'])
        self.assertEqual(doc['unavailable'][0]['reason'], 'STALE')
        self.assertNotIn('sample', doc['unavailable'][0])
        self.write(self.second, 'training', 21)
        with self.assertRaises(ValueError):
            self.read()

    def test_reject_swapped_future_or_corrupt_source(self):
        self.write(self.second, 'qml')
        self.assertEqual(self.read()['unavailable'][0]['reason'], 'INVALID')
        self.write(self.second, 'training', -10)
        self.assertEqual(self.read()['unavailable'][0]['reason'], 'INVALID')
        self.second.write_text('{"servers":[],"servers":[]}')
        self.assertEqual(self.read()['unavailable'][0]['reason'], 'INVALID')

    def test_reject_duplicate_and_path(self):
        for key in ('qml', '../inventory', '/tmp', 'a/b', 'any.json'):
            self.rows[1]['id'] = key
            with self.assertRaises(ValueError):
                self.read()


if __name__ == '__main__':
    unittest.main()
