"""Read-only operator check for the loopback ModelVoyage private origin.

Only GET requests to the explicit numeric loopback address 127.0.0.1 are
made. Redirects and environment proxies are never followed. Output contains
only fixed check names, fixed failure codes and aggregate counts.
"""
import argparse
from datetime import datetime, timezone
from html.parser import HTMLParser
import http.client
import json
import math
import re
import sys
import time

HOST = '127.0.0.1'
DEFAULT_PORT = 18444
FRESH_WINDOW = 20.0
MAX_API_BYTES = 262144
MAX_PAGE_BYTES = 1048576
MAX_ASSET_BYTES = 4194304
MAX_ASSETS = 32
REQUEST_TIMEOUT = 4.0
ASSET_PATH = re.compile(r'^/assets/[A-Za-z0-9._-]+\.(?:js|css)$')


class VerifyError(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def _pairs(pairs):
    seen = {}
    for key, value in pairs:
        if key in seen:
            raise ValueError('duplicate')
        seen[key] = value
    return seen


def _constant(_name):
    raise ValueError('constant')


def _number(text):
    number = float(text)
    if not math.isfinite(number):
        raise ValueError('nonfinite')
    return number


def parse_json(raw):
    try:
        text = raw.decode('utf-8')
        return json.loads(text, object_pairs_hook=_pairs,
                          parse_constant=_constant, parse_float=_number)
    except Exception:
        raise VerifyError('invalid_json')


def parse_epoch(value):
    if not isinstance(value, str) or not value or len(value) > 64:
        raise VerifyError('invalid_schema')
    try:
        text = value[:-1] + '+00:00' if value.endswith('Z') else value
        stamp = datetime.fromisoformat(text)
        if stamp.tzinfo is None:
            stamp = stamp.replace(tzinfo=timezone.utc)
        moment = stamp.timestamp()
    except Exception:
        raise VerifyError('invalid_schema')
    if not math.isfinite(moment):
        raise VerifyError('invalid_schema')
    return moment


def check_fresh(moment, now):
    if not 0.0 <= now - moment <= FRESH_WINDOW:
        raise VerifyError('stale_or_future')


def validate_snapshot(doc, now):
    """Return {server id: epoch} after validating identity and freshness."""
    if not isinstance(doc, dict):
        raise VerifyError('invalid_schema')
    servers = doc.get('servers')
    if not isinstance(servers, list) or not servers or len(servers) > 64:
        raise VerifyError('invalid_schema')
    seen = {}
    for server in servers:
        if not isinstance(server, dict):
            raise VerifyError('invalid_schema')
        sid = server.get('id')
        name = server.get('name')
        if (not isinstance(sid, str) or not sid.strip() or len(sid) > 128
                or not isinstance(name, str) or not name.strip()
                or len(name) > 128):
            raise VerifyError('invalid_schema')
        if sid in seen:
            raise VerifyError('invalid_schema')
        for flag in ('enabled', 'online'):
            if flag in server and not isinstance(server[flag], bool):
                raise VerifyError('invalid_schema')
        sample = server.get('sample')
        if not isinstance(sample, dict):
            raise VerifyError('invalid_schema')
        last = parse_epoch(server.get('lastSeen'))
        at = parse_epoch(sample.get('at'))
        if last != at:
            raise VerifyError('identity_mismatch')
        check_fresh(last, now)
        check_fresh(at, now)
        for key in ('cpu', 'ram', 'ramTotal', 'disk', 'diskTotal',
                    'netIn', 'netOut', 'uptime'):
            if key in sample:
                value = sample[key]
                if (isinstance(value, bool) or not isinstance(value, (int, float))
                        or not math.isfinite(value) or value < 0):
                    raise VerifyError('invalid_schema')
        for key in ('gpus', 'models', 'issues', 'history'):
            if key in sample and not isinstance(sample[key], list):
                raise VerifyError('invalid_schema')
        seen[sid] = at
    return seen


def get(port, path, max_bytes):
    """Single direct loopback GET. No redirects, no proxy, bounded body."""
    conn = http.client.HTTPConnection(HOST, port, timeout=REQUEST_TIMEOUT)
    try:
        conn.request('GET', path, headers={
            'Accept-Encoding': 'identity', 'Connection': 'close'})
        response = conn.getresponse()
        status = response.status
        headers = {key.lower(): value for key, value in response.getheaders()}
        body = response.read(max_bytes + 1)
    except Exception:
        raise VerifyError('request_failed')
    finally:
        conn.close()
    if len(body) > max_bytes:
        raise VerifyError('too_large')
    return status, headers, body


def content_type(headers):
    return headers.get('content-type', '').split(';', 1)[0].strip().lower()


def require_ok(response, expected_type, allowed_types=None):
    status, headers, body = response
    if status != 200:
        raise VerifyError('status_%d' % status)
    directives = {part.strip().lower() for part in headers.get('cache-control', '').split(',')}
    if not {'private', 'no-store'} <= directives or 'public' in directives:
        raise VerifyError('unsafe_cache')
    if content_type(headers) not in allowed_types:
        raise VerifyError('content_type')
    if not body:
        raise VerifyError('empty')
    return body


class _Refs(HTMLParser):
    def __init__(self):
        super().__init__()
        self.refs = []

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if tag == 'script' and values.get('src'):
            self.refs.append(('script', values['src']))
        elif tag == 'link' and values.get('href'):
            rels = (values.get('rel') or '').lower().split()
            if 'stylesheet' in rels:
                self.refs.append(('css', values['href']))
            elif 'modulepreload' in rels or 'preload' in rels:
                self.refs.append(('other', values['href']))


def check_page(port):
    body = require_ok(get(port, '/', MAX_PAGE_BYTES),
                      'text/html', {'text/html'})
    try:
        text = body.decode('utf-8')
    except Exception:
        raise VerifyError('invalid_page')
    parser = _Refs()
    try:
        parser.feed(text)
        parser.close()
    except Exception:
        raise VerifyError('invalid_page')
    assets = []
    for kind, ref in parser.refs:
        if not ASSET_PATH.fullmatch(ref):
            raise VerifyError('invalid_page_reference')
        if kind == 'script' and not ref.endswith('.js'):
            raise VerifyError('invalid_page_reference')
        if kind == 'css' and not ref.endswith('.css'):
            raise VerifyError('invalid_page_reference')
        if ref not in assets:
            assets.append(ref)
    if not any(kind == 'script' for kind, _ in parser.refs) or len(assets) > MAX_ASSETS:
        raise VerifyError('invalid_page_reference')
    return assets


def check_assets(port, assets):
    for ref in assets:
        expected = 'text/css' if ref.endswith('.css') else 'text/javascript'
        allowed = {expected}
        if ref.endswith('.js'):
            allowed.add('application/javascript')
        body = require_ok(get(port, ref, MAX_ASSET_BYTES), expected, allowed)
        if not body:
            raise VerifyError('empty')


def fetch_snapshot(port):
    body = require_ok(get(port, '/api/v1/voyage', MAX_API_BYTES),
                      'application/json', {'application/json'})
    doc = parse_json(body)
    now = time.time()
    return validate_snapshot(doc, now)


def check_api_advance(port, wait, interval):
    first = fetch_snapshot(port)
    deadline = time.monotonic() + wait
    paused = False
    while True:
        if paused:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise VerifyError('no_advance')
            time.sleep(min(interval, remaining))
        paused = True
        second = fetch_snapshot(port)
        if set(second) != set(first):
            raise VerifyError('identity_changed')
        if all(second[sid] > first[sid] for sid in first):
            return
        if time.monotonic() >= deadline:
            raise VerifyError('no_advance')


def check_hidden(port, path):
    status, _headers, _body = get(port, path, 4096)
    if status not in (401, 403, 404):
        raise VerifyError('route_exposed')


def run(port, wait, interval):
    checks = []
    page_assets = None
    try:
        page_assets = check_page(port)
        checks.append(('page', None))
    except VerifyError as error:
        checks.append(('page', error.code))
    if page_assets is not None:
        try:
            check_assets(port, page_assets)
            checks.append(('assets', None))
        except VerifyError as error:
            checks.append(('assets', error.code))
    else:
        checks.append(('assets', 'skipped'))
    try:
        check_api_advance(port, wait, interval)
        checks.append(('api_samples', None))
    except VerifyError as error:
        checks.append(('api_samples', error.code))
    for name, path in (('route_jobs_hidden', '/api/v1/jobs'),
                       ('route_inventory_hidden', '/inventory.json')):
        try:
            check_hidden(port, path)
            checks.append((name, None))
        except VerifyError as error:
            checks.append((name, error.code))
    for name, code in checks:
        print('PASS %s' % name if code is None else 'FAIL %s (%s)' % (name, code))
    passed = sum(1 for _name, code in checks if code is None)
    total = len(checks)
    verdict = 'PASS' if passed == total else 'FAIL'
    print('VERDICT: %s checks=%d/%d' % (verdict, passed, total))
    return 0 if verdict == 'PASS' else 1


def bounded_float(low, high):
    def convert(text):
        try:
            value = float(text)
        except ValueError:
            raise argparse.ArgumentTypeError('invalid number')
        if not math.isfinite(value) or not low <= value <= high:
            raise argparse.ArgumentTypeError('out of range')
        return value
    return convert


def bounded_port(text):
    try:
        value = int(text)
    except ValueError:
        raise argparse.ArgumentTypeError('invalid port')
    if not 1 <= value <= 65535:
        raise argparse.ArgumentTypeError('out of range')
    return value


def main(argv=None):
    parser = argparse.ArgumentParser(
        description='Verify the read-only loopback ModelVoyage origin.')
    parser.add_argument('--port', type=bounded_port, default=DEFAULT_PORT)
    parser.add_argument('--wait', type=bounded_float(0.0, 60.0), default=15.0,
                        help='seconds to wait for an advancing timestamp')
    parser.add_argument('--interval', type=bounded_float(0.02, 5.0),
                        default=1.0, help='poll interval in seconds')
    args = parser.parse_args(argv)
    return run(args.port, args.wait, args.interval)


if __name__ == '__main__':
    sys.exit(main())
