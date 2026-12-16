#!/usr/bin/env bash
# Fresh private site only. Leave an existing deployment intact.
set -euo pipefail
umask 077
cd /opt/agent-team
R=/data/agent-team
C=/etc/agent-team/fleet.json
F=$R/fleet
ENVFILE=$R/secrets/service.env
[ "$(id -u)" = 0 ] && mountpoint -q /data || exit 1
python3 -B ops/coding_gate.py --gate DEPLOYMENT_READY
fleet(){ python3 -B site/fleet.py "$1" "$C"; }
dc(){ docker compose -p agent-team-qml --env-file "$ENVFILE" -f compose.qml.yaml "$@"; }
case "${1:-}" in
 init)
  : "${BACKUP:?independent backup mount}" "${ORIGIN:?private TLS origin}"
  mountpoint -q "$BACKUP"
  [ "$(stat -c %d "$BACKUP")" != "$(stat -c %d /data)" ]
  [ ! -e "$R" ] && [ ! -L "$R" ] || { echo 'Preserve existing installation';exit 1; }
  [ -z "$(docker ps -aq --filter label=com.docker.compose.project=agent-team-qml)" ]
  if docker network inspect agent-team >/dev/null 2>&1;then exit 1;fi
  python3 -B site/fleet.py validate "$C"
  python3 -B - "$C" "$ORIGIN" <<'PY'
import ipaddress,json,sys,hashlib,re
from pathlib import Path
ip,port=re.fullmatch(r'https://([0-9.]+):([0-9]{4,5})',sys.argv[2]).groups()
a=ipaddress.ip_address(ip)
if (not a.is_private and a not in ipaddress.ip_network('100.64.0.0/10')) or a.is_loopback or a.is_unspecified or not 1023<int(port)<65536:sys.exit(1)
if json.load(open(sys.argv[1]))['machine']!=hashlib.sha256(Path('/etc/machine-id').read_text().strip().encode()).hexdigest():sys.exit(1)
PY
  install -d -m 700 "$R" "$R/secrets" "$R/state" "$F"
  install -d -m 755 "$R/config" "$R/state/monitor"
  install -d -m 700 -o 999 -g 999 "$R/state/postgres"
  install -d -m 700 -o 1000 -g 1000 "$R/state/control"
  python3 -B - "$ENVFILE" "$ORIGIN" <<'PY'
import sys
from pathlib import Path
sys.path.insert(0,'site')
import teamctl
teamctl.service_credentials(Path(sys.argv[1]),sys.argv[2],False)
PY
  mkdir "$BACKUP/agent-team-initial"
  cp "$ENVFILE" "$C" "$BACKUP/agent-team-initial/"
  sha256sum SOURCE_MANIFEST.json "$C" "$ENVFILE" compose.qml.yaml > "$F/identity"
  fleet inventory ;;
 probe|observe|serve|drain|resume|inventory|reconcile)
  sha256sum -c "$F/identity";fleet "$1";;
 deploy)
  sha256sum -c "$F/identity"
  python3 -B - "$C" <<'PY'
import sys
sys.path.insert(0,'site')
from fleet import *
c=load(private(sys.argv[1]));s=next(s for s in registry(c) if s['id']==c['candidate'])
p=load(DB/'probe.json')
review(s,c,p)
r=load(MON/'adoption.json')
require(r['ready'] and clock()-r['at']<10000 and r['digest']==digest(p),'broker unavailable')
write(ROOT/'config/adopt.json',dict(id=s['id'],digest=digest(p)),0o644)
PY
  [ -z "$(docker ps -aq --filter label=com.docker.compose.project=agent-team-qml)" ] || exit 1
  dc build control
  dc up -d --wait db
  for op in up verify; do dc run --rm --no-deps control node ops/migrate.ts "$op"; done
  dc up -d --no-build --wait control
  dc ps -aq | sort > "$F/containers"
  curl -fsS http://127.0.0.1:4310/api/v1/health/ready ;;
 rollback)
  sha256sum -c "$F/identity"
  diff -u "$F/containers" <(dc ps -aq | sort)
  fleet drain
  [ ! -e "$F/unknown" ]
  [ "${JOBS_RECONCILED:-}" = yes ] || exit 1
  if systemctl is-active --quiet agent-team-adopt-edge.service;then systemctl stop agent-team-adopt-edge.service;fi
  dc stop control
  systemctl stop agent-team-adopt-serve.service
  rm -f "$R/state/monitor/coding.sock"
  fleet rollback
  dc stop db ;;
 *) exit 2;;
esac
