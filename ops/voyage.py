"""Read-only Linux observer for ModelVoyage. No inference or inbound socket."""
import argparse
import csv
import getpass
import ipaddress
from http.client import HTTPException
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
from urllib import error, parse, request

MIB = 1024**2


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


HTTP = request.build_opener(request.ProxyHandler({}), NoRedirect())


def origin(value):
    url = parse.urlsplit(value)
    if (not url.hostname or url.username is not None or url.path not in ('', '/')
            or url.fragment or url.query or not (url.port or url.port is None)):
        raise ValueError('expected an origin')
    if url.scheme != 'https':
        if url.scheme != 'http' or not ipaddress.ip_address(url.hostname).is_loopback:
            raise ValueError('require HTTPS or HTTP on a loopback IP')
    return value.rstrip('/')


def probe(value):
    kind, port = value.split('=')
    if kind not in ('ollama', 'openai', 'llama.cpp', 'vllm') or not 1 <= int(port) <= 65535:
        raise ValueError('unsupported probe')
    return kind, int(port)


def post(url, token, sample):
    req = request.Request(origin(url) + '/api/v1/voyage/heartbeat',
                          data=json.dumps(sample, ensure_ascii=False, allow_nan=False).encode(),
                          headers={'Authorization': 'Bearer ' + token,
                                   'Content-Type': 'application/json'})
    with HTTP.open(req, timeout=8) as res:
        if not 200 <= res.status < 300:
            raise ValueError('heartbeat rejected')


def get(port, path):
    req = request.Request(f'http://127.0.0.1:{port}{path}')
    with HTTP.open(req, timeout=2) as res:
        raw = res.read(2 * MIB + 1)
        if len(raw) > 2 * MIB:
            raise ValueError('oversized response')
        return raw.decode() if path == '/metrics' else json.loads(raw)


def counters():
    cpu = list(map(int, Path('/proc/stat').read_text().splitlines()[0].split()[1:9]))
    interfaces = [line.split(':', 1)[1].split() for line in
                  Path('/proc/net/dev').read_text().splitlines()[2:]
                  if line.split(':', 1)[0].strip() != 'lo']
    return (time.monotonic(), sum(cpu), sum(cpu[3:5]),
            sum(int(i[0]) for i in interfaces), sum(int(i[8]) for i in interfaces))


def host(before, mount):
    info = {line.split(':')[0]: int(line.split()[1]) for line in
            Path('/proc/meminfo').read_text().splitlines()}
    disk = shutil.disk_usage(mount)
    after = counters()
    elapsed, total, idle, rx, tx = [x-y for x, y in zip(after, before)]
    data = dict(uptime=int(float(Path('/proc/uptime').read_text().split()[0])),
                ramTotal=round(info['MemTotal']/1024, 2),
                ram=round((info['MemTotal'] - info['MemAvailable'])/1024, 2),
                disk=round(disk.used/MIB, 2), diskTotal=round(disk.total/MIB, 2))
    if total > 0 and 0 <= idle <= total:
        data['cpu'] = round((1-idle/total)*100, 2)
    if elapsed > 0 and min(rx, tx) >= 0:
        data.update(netIn=round(rx/elapsed), netOut=round(tx/elapsed))
    return data, after


def devices():
    binary = shutil.which('nvidia-smi')
    if not binary:
        raise FileNotFoundError('nvidia-smi unavailable')
    raw = subprocess.check_output([
        binary, '--query-gpu=name,uuid,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw',
        '--format=csv,noheader,nounits'], text=True, stderr=subprocess.DEVNULL, timeout=4,
        env={'PATH': os.defpath, 'LC_ALL': 'C'})
    result = []
    for name, uuid, *values in csv.reader(raw.splitlines(), skipinitialspace=True):
        gpu = dict(name=name, uuid=uuid)
        for key, value in zip(('util', 'vram', 'vramTotal', 'temp', 'watts'), values):
            try:
                number = float(value)
                if math.isfinite(number) and number >= 0:
                    gpu[key] = number
            except ValueError:
                continue
        result.append(gpu)
    return result


def metrics(rows, raw, previous, port):
    # Attribute unlabelled gauges only on a single-model server.
    fields = {'llamacpp:predicted_tokens_seconds': 'tokensPerSec',
              'llamacpp:requests_deferred': 'queue',
              'vllm:num_requests_waiting': 'queue',
              'vllm:request_success_total': 'requests',
              'vllm:generation_tokens_total': 'generated'}
    now = time.monotonic()
    for line in raw.splitlines():
        if not line or line.startswith('#'):
            continue
        match = re.fullmatch(r'([:\w]+)(\{.*\})?\s+(\S+)(?:\s+\d+)?', line)
        if not match or match[1] not in fields:
            continue
        num = float(match[3])
        if not math.isfinite(num) or num < 0:
            continue
        label = re.search(r'(?:\{|,)\s*model_name="([^"]+)"', match[2] or '')
        name = label[1] if label else next(iter(rows)) if len(rows) == 1 else None
        if name in rows:
            key = fields[match[1]]
            entry = rows[name]
            entry[key] = entry.get(key, 0) + num
    for name, entry in rows.items():
        if 'generated' in entry:
            count = entry.pop('generated')
            old = previous.get((port, name))
            if old and count >= old[1] and now > old[0]:
                entry['tokensPerSec'] = round((count-old[1])/(now-old[0]), 2)
            previous[(port, name)] = now, count


def discover(kind, port, previous, issues):
    start = time.monotonic()
    if kind == 'ollama':
        items = get(port, '/api/tags')['models']
        available = {item['name']: item for item in items}
        loaded = {item['name']: item for item in get(port, '/api/ps')['models']}
        available.update(loaded)
    else:
        available = {item['id']: item for item in get(port, '/v1/models')['data']}
        loaded = {}
    delay = round(1000*(time.monotonic()-start), 2)
    rows = {}
    for name, item in available.items():
        if not isinstance(name, str) or not name.isprintable() or not name or not name.strip():
            raise ValueError('invalid model identifier')
        entry = dict(name=name, status='loaded' if name in loaded else 'available',
                     runtime=kind, latency=delay)
        context = item.get('context_length', item.get('max_model_len'))
        if type(context) is int and context > 0:
            entry['context'] = context
        rows[name] = entry
    if kind in ('llama.cpp', 'vllm'):
        try:
            metrics(rows, get(port, '/metrics'), previous, port)
        except (ValueError, OSError, HTTPException, error.URLError):
            issues.append(f'{kind} {port} metrics unavailable')
            for row in rows.values():
                row.pop('generated', None)
    return list(rows.values())


def collect(before, mount, probes, previous):
    data, after = host(before, mount)
    data.update(models=[], gpus=[], issues=[])
    issues = data['issues']
    try:
        data['gpus'] = devices()
    except (OSError, ValueError, subprocess.SubprocessError, csv.Error):
        issues.append('GPU telemetry unavailable')
    for kind, port in probes or [('ollama', 11434)]:
        try:
            rows = discover(kind, port, previous, issues)
            if len(probes or []) > 1:
                for row in rows:
                    row['name'] = f"{kind}:{port}/{row['name']}"
            data['models'].extend(rows)
            previous[port] = [(row['name'], row['runtime']) for row in rows]
        except (OSError, ValueError, KeyError, TypeError, HTTPException, error.URLError):
            if probes or port in previous:
                issues.append(f'{kind} {port} discovery failed')
                for name, runtime in previous.get(port, []):
                    data['models'].append(dict(name=name, runtime=runtime, status='error'))
    # Keep the host visible even when an exporter returns a large inventory.
    data['issues'] = issues[:31]
    data['gpus'] = data['gpus'][:64]
    kept = []
    seen = set()
    remaining = 250_000 - len(json.dumps([data['issues'], data['gpus']]).encode())
    skipped = 0
    for row in data['models']:
        key = row['name']
        size = len(json.dumps(row, ensure_ascii=False).encode()) + 2
        if (len(kept) == 512 or size > remaining or key in seen or
                len(key.encode('utf-16-le')) > 512 or key != key.strip()):
            skipped += 1
            continue
        kept.append(row)
        seen.add(key)
        remaining -= size
    data['models'] = kept
    if skipped:
        data['issues'].append(f'{skipped} ambiguous or oversized model records omitted')
    return data, after


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--url', type=origin, required=True)
    parser.add_argument('--pair', action='store_true', help='enter token without echo')
    parser.add_argument('--once', action='store_true')
    parser.add_argument('--probe', type=probe, action='append', metavar='RUNTIME=PORT')
    parser.add_argument('--mount', default='/')
    parser.add_argument('--interval', type=int, default=15, choices=range(5, 46), metavar='SECONDS')
    args = parser.parse_args()
    if args.probe and len({p for _, p in args.probe}) != len(args.probe):
        parser.error('each loopback port must be unique')
    if args.pair and not sys.stdin.isatty():
        parser.error('pair requires a terminal')
    token = getpass.getpass('ModelVoyage token: ') if args.pair else os.environ.pop('VOYAGE_TOKEN', '')
    if not token and os.getenv('CREDENTIALS_DIRECTORY'):
        token = (Path(os.environ['CREDENTIALS_DIRECTORY'])/'voyage').read_text().strip()
    if not token or not token.isprintable():
        parser.error('set VOYAGE_TOKEN or use --pair')
    previous = {}
    before = counters()
    time.sleep(.25)
    while True:
        try:
            data, before = collect(before, args.mount, args.probe, previous)
            post(args.url, token, data)
            if args.once:
                print('Heartbeat accepted')
                return 0
        except error.HTTPError as exc:
            print('Heartbeat HTTP', exc.code, file=sys.stderr)
            if args.once or exc.code in (401, 403):
                return 1
        except (OSError, ValueError, HTTPException, error.URLError) as exc:
            print('Observer failed', type(exc).__name__, file=sys.stderr)
            if args.once:
                return 1
        time.sleep(args.interval)


if __name__ == '__main__':
    sys.exit(main())
