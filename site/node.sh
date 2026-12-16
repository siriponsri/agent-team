#!/usr/bin/env bash
# Bootstrap target-side plan prerequisite from an independently verified digest.
set -euo pipefail
[[ $(id -u) = 0 && $(uname -m) = x86_64 && ${1:-} =~ ^[a-f0-9]{64}$ ]]
dest=/opt/agent-team-node24
if [[ ! -e $dest ]]; then
  tmp=$(mktemp -d /opt/agent-team-node.XXXXXX)
  trap 'rm -rf "$tmp"' EXIT
  curl --fail --proto '=https' --location --proto-redir '=https' --output "$tmp/node.tar.xz" https://nodejs.org/dist/v24.24.0/node-v24.24.0-linux-x64.tar.xz
  echo "$1  $tmp/node.tar.xz" | sha256sum -c -
  tar -xJf "$tmp/node.tar.xz" -C "$tmp" --no-same-owner
  mv -T "$tmp/node-v24.24.0-linux-x64" "$dest"
fi
test "$("$dest/bin/node" --version)" = v24.24.0
