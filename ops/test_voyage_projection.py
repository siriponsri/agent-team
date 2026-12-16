"""Local fixture checks for the ModelVoyage read-only build."""
from contextlib import closing
import http.client
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import threading
import time
import unittest
from unittest.mock import patch
import voyage_projection as projection


def host(base=1_000_000.0):
    import voyage_origin as origin
    at = origin.stamp(base)
    sample = dict(at=at, cpu=1.0, ram=1.0, ramTotal=10.0, disk=1.0,
                  diskTotal=10.0, netIn=0, netOut=0, uptime=1, gpus=[],
                  models=[], issues=[])
    return dict(servers=[dict(id='qml', name='QML', enabled=True, online=True,
                              lastSeen=at, sample=sample, history=[])],
                models=[])


class ProjectionTest(unittest.TestCase):
    def test_freshness_and_bytes(self):
        old = Path.cwd()
        with TemporaryDirectory() as tmp:
            os.chdir(tmp)
            try:
                Path('www/assets').mkdir(parents=True)
                Path('feed').mkdir()
                import voyage_origin as origin
                base = 1_000_000.0
                at = origin.stamp(base)
                self.assertTrue(origin.fresh(at, base))
                self.assertTrue(origin.fresh(at, base + 20))
                self.assertFalse(origin.fresh(at, base + 20.001))
                self.assertFalse(origin.fresh(at, base - 0.001))
                self.assertFalse(origin.fresh('not-a-time', base))
                self.assertFalse(origin.fresh('', base))
                self.assertFalse(origin.fresh(17, base))
                self.assertFalse(origin.fresh(None, base))
                self.assertTrue(origin.fresh(at.replace('+00:00', ''), base))
                # Oversize and nonfinite bytes fail closed before parsing.
                with self.assertRaises(ValueError):
                    origin._number('1e999')
                self.assertFalse(origin.validate_feed(b''))
                self.assertFalse(origin.validate_feed(b'{"servers": []}' + b' ' * (origin.MAX_FEED_BYTES + 1)))
                self.assertFalse(origin.validate_feed(b'{"servers": []}', base))
                doc = json.dumps(host()).encode()
                self.assertTrue(origin.validate_feed(doc, base))
                self.assertFalse(origin.validate_feed(doc.replace(b'1.0', b'NaN'), base))
                self.assertFalse(origin.validate_feed(doc.replace(b'1.0', b'Infinity'), base))
                mismatch = json.loads(json.dumps(host()))
                mismatch['servers'][0]['sample']['at'] = origin.stamp(base + 1)
                self.assertFalse(origin.validate_feed(json.dumps(mismatch).encode(), base))
                duplicate = json.dumps(host()).replace('"enabled": true', '"enabled": true, "enabled": true')
                self.assertFalse(origin.validate_feed(duplicate.encode(), base))
                missing = json.loads(json.dumps(host()))
                del missing['servers'][0]['lastSeen']
                self.assertFalse(origin.validate_feed(json.dumps(missing).encode(), base))
                for gone in (None, 17, True, []):
                    bad = json.loads(json.dumps(host()))
                    bad['servers'][0]['lastSeen'] = gone
                    self.assertFalse(origin.validate_feed(json.dumps(bad).encode(), base))
            finally:
                os.chdir(old)

    def test_pid_reuse_and_split(self):
        pins = {'7': {'name': 'Model A', 'start': '100'}}
        rows = [('A', '7', '20'), ('B', '7', '10')]
        with patch.object(projection, 'identity', return_value='100'):
            entry, = projection.attribute(rows, pins)
            self.assertEqual(entry['allocations'], {'A': 20, 'B': 10})
            self.assertNotIn('requests', entry)
        with patch.object(projection, 'identity', return_value='101'):
            self.assertEqual(projection.attribute(rows, pins)[0]['name'], 'Unattributed')

    def test_origin(self):
        old = Path.cwd()
        with TemporaryDirectory() as tmp:
            os.chdir(tmp)
            try:
                Path('www/assets').mkdir(parents=True)
                Path('feed').mkdir()
                import voyage_origin as origin
                server = origin.HTTPServer(('127.0.0.1', 0), origin.View)
                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()
                def status(path, verb='GET'):
                    with closing(http.client.HTTPConnection(*server.server_address, timeout=3)) as conn:
                        conn.request(verb, path)
                        return conn.getresponse().status
                def host_payload(at=None):
                    stamp = at if at is not None else origin.stamp()
                    sample = dict(at=stamp, cpu=1.0, ram=1.0, ramTotal=10.0,
                                  disk=1.0, diskTotal=10.0, netIn=0, netOut=0,
                                  uptime=1, gpus=[], models=[], issues=[])
                    return dict(servers=[dict(id='qml', name='QML', enabled=True,
                                              online=True, lastSeen=stamp,
                                              sample=sample, history=[])],
                                models=[])
                def write(payload, mtime=None):
                    origin.feed.write_text(payload)
                    if mtime is not None:
                        os.utime(origin.feed, (mtime, mtime))
                try:
                    api = '/api/v1/voyage'
                    # Valid projection serves, assets and routing unchanged.
                    write(json.dumps(host_payload()))
                    self.assertEqual(status(api), 200)
                    self.assertEqual(status('/inventory.json'), 404)
                    self.assertEqual(status('/api/v1/jobs'), 404)
                    self.assertEqual(status(api, 'POST'), 501)
                    # Preserved mtime freshness check: exact 0 and 20 valid, negative (future) and 21 stale invalid.
                    for mtime in (time.time(), time.time() - 19.9):
                        write(json.dumps(host_payload()), mtime)
                        self.assertEqual(status(api), 200, mtime)
                    for offset in (-60, 20.5):
                        at = time.time() - offset
                        write(json.dumps(host_payload()), at)
                        self.assertEqual(status(api), 503, offset)
                    # Fresh mtime but stale payload timestamps must fail closed.
                    write(json.dumps(host_payload(origin.stamp(time.time() - 120))))
                    self.assertEqual(status(api), 503)
                    # Fresh mtime, future payload timestamps must fail closed.
                    write(json.dumps(host_payload(origin.stamp(time.time() + 120))))
                    self.assertEqual(status(api), 503)
                    # Mismatched sample.at vs lastSeen must fail closed.
                    write(json.dumps(host_payload(origin.stamp(time.time() - 1))))
                    doc = json.loads(origin.feed.read_text())
                    doc['servers'][0]['sample']['at'] = origin.stamp()
                    write(json.dumps(doc))
                    self.assertEqual(status(api), 503)
                    # Missing or malformed timestamps must fail closed.
                    for broken in (json.dumps(host_payload()).replace('"lastSeen"', '"seen"'),
                                   json.dumps(host_payload('not-a-time')),
                                   json.dumps(host_payload(17)),
                                   json.dumps(host_payload()).replace('"at": "', '"at": '),
                                   json.dumps(dict(servers=[])),
                                   '{bad json',
                                   json.dumps(host_payload()) + json.dumps(host_payload()),
                                   json.dumps(host_payload()).replace('"enabled": true', '"enabled": true, "enabled": true'),
                                   json.dumps(host_payload()).replace('1.0', 'NaN'),
                                   json.dumps(host_payload()).replace('1.0', 'Infinity'),
                                   '[]',
                                   json.dumps(host_payload()) + ' ' * (origin.MAX_FEED_BYTES + 1)):
                        write(broken)
                        self.assertEqual(status(api), 503, broken[:40])
                finally:
                    server.shutdown()
                    server.server_close()
                    thread.join()
            finally:
                os.chdir(old)


if __name__ == '__main__':
    unittest.main()
