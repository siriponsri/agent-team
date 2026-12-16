#!/usr/bin/env bash
set -euo pipefail
cd /opt/agent-team
case "$1" in
serve|observe)
 exec systemd-run --unit="agent-team-adopt-$1" --property=Restart=on-failure --property=RestartSec=15 /bin/bash /opt/agent-team/site/adopt.sh "$1";;
edge)
 python3 -B site/smoke_adopted.py
 R=/data/agent-team
 sha256sum -c "$R/fleet/identity"
 LISTEN=$(sed -n 's|^PUBLIC_ORIGIN=https://||p' "$R/secrets/service.env")
 [ -n "$LISTEN" ] || exit 1
 install -d -o agent-team /var/lib/agent-team-nginx
 sed "s|@LISTEN@|$LISTEN|g;s|@TLS@|/etc/agent-team/tls|g" site/nginx.conf.in > "$R/fleet/edge.conf"
 nginx -t -e stderr -c "$R/fleet/edge.conf"
 exec systemd-run --unit=agent-team-adopt-edge "$(command -v nginx)" -e stderr -c "$R/fleet/edge.conf";;
*) exit 2;;
esac
