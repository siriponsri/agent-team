#!/bin/sh
set -eu
# Run in an isolated, disposable local Docker project without GPU or artifacts.
tag="agent-team-check-$$"
export POSTGRES_PASSWORD="$(openssl rand -hex 32)"
project="at-image-$$"
trap 'docker rm -f "$tag" >/dev/null 2>&1 || true; docker compose -p "$project" -f compose.local.yaml down -v' EXIT
docker build --no-cache -t "$tag" -f ops/Dockerfile.control .
docker image inspect --format '{{.Id}} {{.Architecture}}' "$tag"
docker run --rm --network none "$tag" node ops/verify-image.ts
docker compose -p "$project" -f compose.local.yaml up -d --wait db
docker run --name "$tag" --network "${project}_default" -d -e OWNER_TOKEN="$(openssl rand -hex 32)" -e TEAM_HOME=/tmp/state -e TEAM_MODE=fixture -e DATABASE_URL="postgresql://agent:$POSTGRES_PASSWORD@db:5432/agent" "$tag"
for i in $(seq 1 30); do
 if docker exec "$tag" node -e "fetch('http://127.0.0.1:4310/api/v1/health/ready').then(x=>process.exit(x.ok?0:1)).catch(()=>process.exit(1))"; then exit 0; fi
 sleep 1
done
exit 1
