"""Bounded local loopback fixture tests for verify_voyage_origin.py."""
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import subprocess
import sys
import threading
import time
import unittest

SCRIPT = Path(__file__).with_name('verify_voyage_origin.py')

SECRET_ID = 'secret-server-id-marker'
SECRET_NAME = 'SECRET-HOST-NAME-MARKER'
SECRET_PAYLOAD = 'TOP-SECRET-PAYLOAD-MARKER'
PAGE = ('<!doctype html><html><head>'
        '<script type="module" src="/assets/live-secret-mark.js"></script>'
        '<link rel="stylesheet" href="/assets/live-secret-mark.css">'
        '</head><body>' + SECRET_PAYLOAD + '</body></html>')


def stamp(epoch):
    return datetime.fromtimestamp(epoch, timezone.utc).isoformat()


class State:
    def __init__(self):
        self.mode = 'advance'
        self.fixed = time.time() - 1.0
        self.calls = 0
        self.leak_jobs = False
        self.leak_inventory = False
        self.assets = {
            '/assets/live-secret-mark.js':
                (b'console.log("' + SECRET_PAYLOAD.encode() + b'");',
                 'text/javascript'),
            '/assets/live-secret-mark.css':
                (b'body{color:#000}', 'text/css'),
        }
        self.lock = threading.Lock()

    def snapshot(self):
        with self.lock:
            self.calls += 1
            index = self.calls - 1
        now = time.time()
        if self.mode == 'advance':
            at = now - 2.0 + index * 0.1
        elif self.mode == 'no_advance':
            at = self.fixed
        elif self.mode == 'stale':
            at = now - 120.0
        elif self.mode == 'future':
            at = now + 120.0
        else:
            at = now - 1.0
        last = at
        if self.mode == 'mismatch':
            last = at - 1.0
        text = stamp(at)
        sample = dict(at=text, cpu=1.0, ram=1.0, ramTotal=10.0, disk=1.0,
                      diskTotal=10.0, netIn=0, netOut=0, uptime=1, gpus=[],
                      models=[], issues=[])
        return dict(servers=[dict(id=SECRET_ID, name=SECRET_NAME, enabled=True,
                                  online=True, lastSeen=stamp(last),
                                  sample=sample, history=[])],
                    models=[])


class Handler(BaseHTTPRequestHandler):
    state = None

    def log_message(self, *args):
        pass

    def do_GET(self):
        state = self.state
        if self.path == '/':
            self.send(200, 'text/html; charset=utf-8', PAGE.encode())
        elif self.path in state.assets:
            body, mime = state.assets[self.path]
            self.send(200, mime, body)
        elif self.path == '/api/v1/voyage':
            body = json.dumps(state.snapshot()).encode()
            self.send(200, 'application/json', body)
        elif self.path == '/api/v1/jobs' and state.leak_jobs:
            self.send(200, 'application/json',
                      json.dumps(dict(leak=SECRET_PAYLOAD)).encode())
        elif self.path == '/inventory.json' and state.leak_inventory:
            self.send(200, 'application/json',
                      json.dumps(dict(leak=SECRET_PAYLOAD)).encode())
        else:
            self.send(404, 'text/plain', b'not found')

    def send(self, status, mime, body):
        self.send_response(status)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'private, no-store')
        self.end_headers()
        self.wfile.write(body)


class LoopbackFixture(unittest.TestCase):
    def setUp(self):
        self.state = State()
        handler = type('BoundHandler', (Handler,), {'state': self.state})
        self.server = HTTPServer(('127.0.0.1', 0), handler)
        self.thread = threading.Thread(target=self.server.serve_forever,
                                       daemon=True)
        self.thread.start()
        self.port = self.server.server_address[1]

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)

    def run_cli(self, wait='0.15', interval='0.03'):
        result = subprocess.run(
            [sys.executable, '-B', str(SCRIPT), '--port', str(self.port),
             '--wait', wait, '--interval', interval],
            capture_output=True, text=True, timeout=15)
        self.assertNotIn(SECRET_ID, result.stdout + result.stderr)
        self.assertNotIn(SECRET_NAME, result.stdout + result.stderr)
        self.assertNotIn(SECRET_PAYLOAD, result.stdout + result.stderr)
        self.assertNotIn('live-secret-mark', result.stdout + result.stderr)
        return result

    def test_pass_advancing_and_sanitized(self):
        result = self.run_cli()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('VERDICT: PASS checks=5/5', result.stdout)
        self.assertEqual(result.stderr, '')

    def test_stale_timestamp_fails(self):
        self.state.mode = 'stale'
        result = self.run_cli()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('FAIL api_samples (stale_or_future)', result.stdout)

    def test_future_timestamp_fails(self):
        self.state.mode = 'future'
        result = self.run_cli()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('FAIL api_samples (stale_or_future)', result.stdout)

    def test_no_advance_fails(self):
        self.state.mode = 'no_advance'
        result = self.run_cli(wait='0.12', interval='0.03')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('FAIL api_samples (no_advance)', result.stdout)

    def test_identity_mismatch_fails(self):
        self.state.mode = 'mismatch'
        result = self.run_cli()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('FAIL api_samples (identity_mismatch)', result.stdout)

    def test_jobs_route_leak_fails(self):
        self.state.leak_jobs = True
        result = self.run_cli()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('FAIL route_jobs_hidden (route_exposed)', result.stdout)

    def test_inventory_route_leak_fails(self):
        self.state.leak_inventory = True
        result = self.run_cli()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('FAIL route_inventory_hidden (route_exposed)',
                      result.stdout)

    def test_missing_asset_fails(self):
        del self.state.assets['/assets/live-secret-mark.css']
        result = self.run_cli()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('FAIL assets (status_404)', result.stdout)

    def test_inconclusive_response(self):
        from unittest.mock import patch
        import verify_voyage_origin as check
        with patch.object(check, 'get', return_value=(429, {}, b'')):
            with self.assertRaises(check.VerifyError):
                check.check_hidden(18444, '/api/v1/jobs')

    def test_public_cache_rejected(self):
        import verify_voyage_origin as check
        headers = {'content-type': 'text/html', 'cache-control': 'public, no-store'}
        with self.assertRaises(check.VerifyError):
            check.require_ok((200, headers, b'page'), 'text/html', {'text/html'})

    def test_invalid_port_rejected(self):
        result = subprocess.run(
            [sys.executable, '-B', str(SCRIPT), '--port', '0'],
            capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 2)
        self.assertEqual(result.stdout, '')


if __name__ == '__main__':
    unittest.main()
