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


class ProjectionTest(unittest.TestCase):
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
                origin.feed.write_text(json.dumps({'servers': []}))
                server = origin.HTTPServer(('127.0.0.1', 0), origin.View)
                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()
                def status(path, verb='GET'):
                    with closing(http.client.HTTPConnection(*server.server_address, timeout=3)) as conn:
                        conn.request(verb, path)
                        return conn.getresponse().status
                try:
                    api = '/api/v1/voyage'
                    self.assertEqual(status(api), 200)
                    self.assertEqual(status('/inventory.json'), 404)
                    self.assertEqual(status('/api/v1/jobs'), 404)
                    self.assertEqual(status(api, 'POST'), 501)
                    for at in (time.time()-60, time.time()+60):
                        os.utime(origin.feed, (at, at))
                        self.assertEqual(status(api), 503)
                finally:
                    server.shutdown()
                    server.server_close()
                    thread.join()
            finally:
                os.chdir(old)


if __name__ == '__main__':
    unittest.main()
