"""Private loopback origin serving only compiled assets and the telemetry projection."""
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import json
import math
import os
import re
import stat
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


def read_local(path):
    # Never follow a link, block on a FIFO, or fetch a configured URL.
    if not stat.S_ISREG(path.lstat().st_mode):
        raise ValueError('file')
    flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0) | getattr(os, 'O_BINARY', 0)
    with os.fdopen(os.open(path, flags), 'rb') as stream:
        meta = os.fstat(stream.fileno())
        if not stat.S_ISREG(meta.st_mode) or meta.st_size > MAX_FEED_BYTES:
            raise ValueError('size')
        data = stream.read(MAX_FEED_BYTES + 1)
        if len(data) > MAX_FEED_BYTES:
            raise ValueError('size')
        return data, meta.st_mtime


def registry_feed(registry, now):
    """Merge operator-pinned local projections. No access to control or inference."""
    rows = json.loads(read_local(registry)[0].decode(), object_pairs_hook=_pairs)
    if not isinstance(rows, list) or not 1 <= len(rows) <= 64:
        raise ValueError('registry')
    seen, servers, unavailable = set(), [], []
    for row in rows:
        if not isinstance(row, dict) or set(row) != {'id', 'name', 'environment', 'enabled'}:
            raise ValueError('fields')
        key = row['id']
        if (not isinstance(key, str) or not re.fullmatch('[a-z0-9][a-z0-9_-]{0,47}', key)
                or key in seen or type(row['enabled']) is not bool):
            raise ValueError('identity')
        seen.add(key)
        for field in ('name', 'environment'):
            label = row[field]
            if not isinstance(label, str) or not label.strip() or len(label) > 80 or not label.isprintable():
                raise ValueError('label')
        info = {k: row[k] for k in ('id', 'name', 'environment')}
        reason = 'DISABLED'
        if row['enabled']:
            try:
                raw, modified = read_local(feed if key == 'qml' else feed.parent / (key + '.snapshot.json'))
                doc = json.loads(raw.decode(), object_pairs_hook=_pairs,
                                 parse_constant=_constant, parse_float=_number)
                host, = doc['servers']
                if host['id'] != key or host['enabled'] is not True or host['online'] is not True:
                    raise ValueError('identity')
                if now - modified > FRESH_WINDOW or now - epoch(host['lastSeen']) > FRESH_WINDOW:
                    reason = 'STALE'
                elif modified > now or not validate_feed(raw, now):
                    reason = 'INVALID'
                else:
                    history = host.get('history', [])
                    if not isinstance(history, list) or len(history) > 30:
                        raise ValueError('history')
                    servers.append(dict(info, enabled=True, online=True, lastSeen=host['lastSeen'],
                                        sample=host['sample'], history=history))
                    continue
            except FileNotFoundError:
                reason = 'NO_DATA'
            except (OSError, ValueError, TypeError, KeyError, OverflowError, RecursionError):
                reason = 'INVALID'
        unavailable.append(dict(info, reason=reason))
    data = json.dumps(dict(servers=servers, unavailable=unavailable, models=[]),
                      allow_nan=False, separators=(',', ':')).encode()
    if not validate_feed(data, now):
        raise ValueError('no usable feed')
    return data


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
                registry = Path('servers.json')
                try:
                    registry.lstat()
                except FileNotFoundError:
                    data, modified = read_local(feed)
                else:
                    modified = time.time()
                    data = registry_feed(registry, modified)
                now = time.time()
                valid = 0 <= now - modified <= FRESH_WINDOW and validate_feed(data, now)
            except (OSError, ValueError, TypeError, RecursionError):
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
