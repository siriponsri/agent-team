"""Private loopback origin serving only compiled assets and the telemetry projection."""
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import json
import math
import os
import time

feed = Path('feed/voyage.json')
MAX_FEED_BYTES = 262144
FRESH_WINDOW = 20


def _pairs(pairs):
    seen = {}
    for key, value in pairs:
        if key in seen:
            raise ValueError('duplicate key')
        seen[key] = value
    return seen


def _constant(name):
    raise ValueError('nonfinite constant')


def _number(text):
    number = float(text)
    if not math.isfinite(number):
        raise ValueError('nonfinite number')
    return number


def epoch(value):
    if not isinstance(value, str) or not value:
        raise ValueError('timestamp')
    text = value[:-1] + '+00:00' if value.endswith('Z') else value
    stamp = datetime.fromisoformat(text)
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=timezone.utc)
    moment = stamp.timestamp()
    if not math.isfinite(moment):
        raise ValueError('nonfinite timestamp')
    return moment


def fresh(value, now):
    try:
        return 0 <= now - epoch(value) <= FRESH_WINDOW
    except Exception:
        return False


def stamp(when=None):
    return datetime.fromtimestamp(
        time.time() if when is None else when, timezone.utc).isoformat()


def validate_feed(data, now=None):
    """Fail closed on any deviation from the expected feed bytes."""
    now = time.time() if now is None else now
    try:
        if not data or len(data) > MAX_FEED_BYTES:
            return False
        if b'\x00' in data:
            return False
        doc = json.loads(data.decode('utf-8'), object_pairs_hook=_pairs,
                         parse_constant=_constant, parse_float=_number)
        if not isinstance(doc, dict):
            return False
        servers = doc['servers']
        if not isinstance(servers, list) or not servers:
            return False
        for server in servers:
            if not isinstance(server, dict):
                return False
            if not fresh(server['lastSeen'], now):
                return False
            sample = server['sample']
            if not isinstance(sample, dict):
                return False
            if not fresh(sample['at'], now):
                return False
            if epoch(sample['at']) != epoch(server['lastSeen']):
                return False
        return True
    except Exception:
        return False


assets = {'/': (Path('www/live.html'), 'text/html; charset=utf-8')}
for path in Path('www/assets').iterdir():
    if path.suffix in {'.css', '.js'} and not path.is_symlink():
        assets['/assets/' + path.name] = (path, 'text/css' if path.suffix == '.css' else 'text/javascript')


class View(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(4)

    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path == '/api/v1/voyage':
            try:
                with feed.open('rb') as stream:
                    data = stream.read(MAX_FEED_BYTES + 1)
                    modified = os.fstat(stream.fileno()).st_mtime
                now = time.time()
                valid = 0 <= now - modified <= FRESH_WINDOW and validate_feed(data, now)
            except OSError:
                valid = False
            if not valid:
                self.send_error(503)
                return
            source, mime = feed, 'application/json'
        elif self.path in assets:
            source, mime = assets[self.path]
        else:
            self.send_error(404)
            return
        payload = data if self.path == '/api/v1/voyage' else source.read_bytes()
        self.send_response(200)
        self.send_header('Cache-Control', 'private, no-store')
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(payload)))
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
        self.end_headers()
        self.wfile.write(payload)


if __name__ == '__main__':
    HTTPServer(('127.0.0.1', 18444), View).serve_forever()
