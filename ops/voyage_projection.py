"""Read-only ModelVoyage snapshot. No job or inference access."""
import csv
import datetime
import json
import os
from pathlib import Path
import subprocess
import time
import voyage
from voyage_counts import project


def identity(pid):
    try:
        return Path(f'/proc/{pid}/stat').read_text().rsplit(')', 1)[1].split()[19]
    except (OSError, IndexError):
        return None


def attribute(rows, pins):
    models = {}
    for uid, pid, size in rows:
        pin = pins.get(pid)
        name = pin['name'] if pin and identity(int(pid)) == pin['start'] else 'Unattributed'
        model = models.setdefault(name, dict(name=name, runtime='GPU', status='resident', allocations={}))
        alloc = model['allocations']
        alloc[uid] = alloc.get(uid, 0) + int(size)
    return list(models.values())


def attach_counts(models, cfg):
    try:
        config = json.loads(Path('counts.json').read_bytes())
        pid = config['pid']
        pin = cfg['pins'][pid]
        if (cfg['boot'] != config['boot'] or pin['start'] != config['start']
                or identity(int(pid)) != pin['start']):
            return
        raw = Path('/run/modelvoyage16-counts/sample.json').read_bytes()
        counts = project(json.loads(raw), config, time.monotonic())
        for model in models:
            if model['name'] == pin['name']:
                model.update(counts)
    except (OSError, KeyError, TypeError, ValueError):
        return


def run():
    cfg = json.loads(Path('inventory.json').read_bytes())
    if cfg['boot'] != Path('/proc/sys/kernel/random/boot_id').read_text().strip():
        cfg['pins'] = {}
    prev = voyage.counters()
    history = []
    while True:
        time.sleep(5)
        sample, prev = voyage.host(prev, '/data')
        sample.update(gpus=[], models=[], issues=[])
        try:
            sample['gpus'] = voyage.devices()
            raw = subprocess.check_output(['/usr/bin/nvidia-smi',
                '--query-compute-apps=gpu_uuid,pid,used_memory',
                '--format=csv,noheader,nounits'], text=True, timeout=4)
            rows = list(csv.reader(raw.splitlines(), skipinitialspace=True))
            sample['models'] = attribute(rows, cfg['pins'])
            attach_counts(sample['models'], cfg)
        except (OSError, ValueError, subprocess.SubprocessError, csv.Error):
            sample['issues'].append('GPU telemetry unavailable')
        sample['at'] = datetime.datetime.now(datetime.timezone.utc).isoformat()
        history = (history + [sample])[-30:]
        host = dict(id='qml', name='QML', enabled=True, online=True, lastSeen=sample['at'],
                    sample=sample, history=history)
        tmp = Path('feed/sample.tmp')
        tmp.write_text(json.dumps(dict(servers=[host], models=[]), allow_nan=False))
        os.replace(tmp, 'feed/voyage.json')


if __name__ == '__main__':
    run()
