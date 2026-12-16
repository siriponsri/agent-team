#!/usr/bin/env bash
set -euo pipefail
test "$(id -u)" -eq 0
# Do not change the NVIDIA driver or restart an existing Docker daemon.
packages=(git curl ca-certificates openssl libpcre2-8-0 libcrypt1 zlib1g)
if ! command -v docker >/dev/null; then packages+=(docker.io docker-compose-v2); elif ! docker compose version >/dev/null; then packages+=(docker-compose-v2); fi
if ! command -v nvidia-ctk >/dev/null; then packages+=(nvidia-container-toolkit); fi
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l
# Use the distribution's package names for the time64 ABI transition.
packages+=(libnss3 libnspr4 libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 libxfixes3 libxrandr2 libxkbcommon0 libgbm1 libdrm2 libpango-1.0-0 libcairo2 fonts-liberation fonts-thai-tlwg)
apt-get update
for lib in libasound2 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdbus-1-3 libglib2.0-0 libatspi2.0-0 libgtk-3-0; do
  if apt-cache show "${lib}t64" >/dev/null 2>&1; then packages+=("${lib}t64"); else packages+=("$lib"); fi
done
apt-get --no-remove install -y --no-install-recommends "${packages[@]}"
# Extract a private nginx executable to avoid auto-starting a public default listener.
if ! command -v nginx >/dev/null; then
  temp=$(mktemp -d)
  cd "$temp"
  apt-get download nginx
  dpkg-deb -x nginx_*.deb tree
  install -m755 tree/usr/sbin/nginx /usr/local/sbin/agent-team-nginx
  /usr/local/sbin/agent-team-nginx -v
fi
if ! getent passwd agent-team >/dev/null; then
  useradd --system --home-dir /nonexistent --shell /usr/sbin/nologin agent-team
fi
install -d -m 700 -o agent-team /var/lib/agent-team-nginx
if ! command -v pnpm >/dev/null; then npm install -g pnpm@11.25.0; fi
test "$(pnpm --version)" = 11.25.0
docker compose version
docker info >/dev/null
nvidia-ctk --version
