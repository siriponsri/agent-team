"""python3 -B ops/test_voyage.py -v"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import subprocess
import sys
import threading
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
import voyage as v


class Target(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(self.server.payloads[self.path])

    def do_POST(self):
        self.server.calls.append((self.path, self.headers['Authorization'],
                                  json.loads(self.rfile.read(int(self.headers['Content-Length'])))))
        self.send_response(self.server.status)
        self.send_header('Location', '/unexpected')
        self.end_headers()


class TestVoyage(unittest.TestCase):
    def setUp(self):
        server = ThreadingHTTPServer(('127.0.0.1', 0), Target)
        server.calls = []
        server.status = 200
        server.payloads = {
            '/api/tags': b'{"models":[{"name":"demo"},{"name":"cold"}]}',
            '/api/ps': b'{"models":[{"name":"demo","context_length":8192}]}',
            '/v1/models': b'{"data":[{"id":"a"},{"id":"b"}]}',
            '/metrics': b'vllm:num_requests_waiting{model_name="a"} 3\nvllm:request_success_total{model_name="b"} 7\n'}
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.server = server
        self.port = server.server_port
        self.url = f'http://127.0.0.1:{self.port}'

    def test_linux_process_to_http_fixture(self):
        proc = subprocess.run([sys.executable, '-B', v.__file__, '--once', '--url', self.url,
                               '--probe', f'ollama={self.port}'],
                              env=dict(os.environ, VOYAGE_TOKEN='test-observer'),
                              timeout=15, capture_output=True)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertNotIn(b'test-observer', proc.stdout + proc.stderr)
        path, token, data = self.server.calls[0]
        self.assertEqual(path, '/api/v1/voyage/heartbeat')
        self.assertEqual(token, 'Bearer test-observer')
        self.assertGreater(data['ramTotal'], 0)
        self.assertGreater(data['diskTotal'], 0)
        self.assertEqual(data['models'][0]['context'], 8192)
        self.assertEqual([m['status'] for m in data['models']], ['loaded', 'available'])

    def test_metrics_attribution(self):
        a, b = v.discover('vllm', self.port, {}, [])
        self.assertEqual(a['queue'], 3)
        self.assertEqual(b['requests'], 7)
        self.assertNotIn('queue', b)
        self.assertNotIn('requests', a)
        self.server.payloads['/v1/models'] = b'{"data":[{"id":"c"}]}'
        self.server.payloads['/metrics'] = b'llamacpp:predicted_tokens_seconds 12.5\n'
        self.assertEqual(v.discover('llama.cpp', self.port, {}, [])[0]['tokensPerSec'], 12.5)

    def test_fail_closed(self):
        for url in ['http://example.org', 'http://localhost', 'https://u:p@host', 'https://host/path']:
            with self.assertRaises(ValueError):
                v.origin(url)
        self.server.status = 307
        with self.assertRaises(HTTPError):
            v.post(self.url, 'dummy', {})
        self.assertEqual(len(self.server.calls), 1)

    @patch('voyage.shutil.which', return_value='/usr/bin/nvidia-smi')
    @patch('voyage.subprocess.check_output', return_value='Tesla, GPU-a, 10, 300, 32000, 42, N/A\n')
    def test_gpu_parser(self, *_):
        gpu, = v.devices()
        self.assertNotIn('watts', gpu)
        self.assertEqual(gpu['vram'], 300)

    @patch('voyage.devices', return_value=[])
    @patch('voyage.discover', side_effect=lambda k,p,*_: [dict(name='shared',runtime=k,status='available')])
    def test_multiple_ports(self, *_):
        data,_=v.collect(v.counters(), '/', [('openai', 8111),('openai', 8222)], {})
        self.assertEqual([m['name'] for m in data['models']], ['openai:8111/shared','openai:8222/shared'])

    @patch('voyage.devices', return_value=[])
    def test_lost_exporter(self, *_):
        prev = {}
        args = ('/', [('openai', self.port)], prev)
        data, before = v.collect(v.counters(), *args)
        self.assertEqual(len(data['models']), 2)
        self.server.payloads['/v1/models'] = b'broken'
        data, _ = v.collect(before, *args)
        self.assertEqual(data['models'][0]['status'], 'error')
        self.assertTrue(data['issues'])


if __name__ == '__main__':
    unittest.main()
