"""Optional read-only llama.cpp counters in a pinned runtime network namespace."""
import http.client
import json
import os
from pathlib import Path
import re
import time

FIELDS = {'llamacpp:requests_processing': 'requests',
          'llamacpp:requests_deferred': 'queue'}
LIMIT = 2**53 - 1


def parse_metrics(text):
    result = {}
    for line in text.splitlines():
        parts = line.split()
        if not parts or parts[0] not in FIELDS:
            continue
        key = FIELDS[parts[0]]
        if (key in result or len(parts) != 2 or
                not re.fullmatch('[0-9]+', parts[1])):
            raise ValueError('invalid counter')
        result[key] = int(parts[1])
    return result


def project(record, pin, now):
    if not isinstance(record, dict) or not isinstance(pin, dict):
        return {}
    for key in ('boot', 'pid', 'start'):
        value = pin.get(key)
        if not isinstance(value, str) or not value.strip() or record.get(key) != value:
            return {}
    at = record.get('at')
    if (type(at) not in (int, float) or type(now) not in (int, float)
            or not 0 <= at <= now or not 0 <= now - at <= 8):
        return {}
    counts = record.get('counts')
    if not isinstance(counts, dict) or any(
        k not in FIELDS.values() or type(v) is not int or not 0 <= v <= LIMIT
        for k, v in counts.items()
    ):
        return {}
    return dict(counts)


def bound(cfg):
    pid = cfg['pid']
    return (pid.isdecimal() and Path('/proc/sys/kernel/random/boot_id').read_text().strip() == cfg['boot']
            and os.stat('/proc/self/ns/net').st_ino == cfg['net']
            and Path('/proc', pid, 'stat').read_text().rsplit(')', 1)[1].split()[19] == cfg['start'])


def run():
    cfg = json.loads(Path('counts.json').read_bytes())
    path = Path(os.environ['RUNTIME_DIRECTORY'])
    secret = Path(os.environ['CREDENTIALS_DIRECTORY'], 'metrics')
    while bound(cfg):
        conn = http.client.HTTPConnection('127.0.0.1', cfg['port'], timeout=2)
        try:
            at = time.monotonic()
            conn.request('GET', '/metrics', headers={'Authorization': 'Bearer ' + secret.read_text().strip()})
            response = conn.getresponse()
            data = response.read(65537)
            if response.status == 200 and len(data) <= 65536 and bound(cfg):
                record = {k: cfg[k] for k in ('boot', 'pid', 'start')}
                record.update(at=at, counts=parse_metrics(data.decode()))
                record['counts'] = project(record, cfg, time.monotonic())
                temp = path / 'next'
                temp.write_text(json.dumps(record))
                temp.replace(path / 'sample.json')
        except (OSError, ValueError, http.client.HTTPException):
            pass
        finally:
            conn.close()
        time.sleep(4)


if __name__ == '__main__':
    run()
