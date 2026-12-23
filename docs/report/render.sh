#!/usr/bin/env bash
# Regenerate every report diagram: ER diagrams and schema.txt from the migrations,
# then PNGs from all diagrams/*.puml. Needs only Docker.
#   bash docs/report/render.sh            everything
#   bash docs/report/render.sh uc seq-01  only diagrams whose name starts with these
set -euo pipefail

PLANTUML_IMAGE="plantuml/plantuml:1.2026.10@sha256:2cf2f097652701319e29b9e6a809e68d4ddb06fbeeb696705c097da8fa6d0507"
POSTGRES_IMAGE="postgres:16-alpine"

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
db="whatsubb-report-er-$$"
tmp="$(mktemp -d)"
trap 'docker rm -f "$db" >/dev/null 2>&1 || true; rm -rf "$tmp"' EXIT

# 1. ER from the real schema
docker run -d --rm --name "$db" -e POSTGRES_PASSWORD=local -e POSTGRES_DB=report "$POSTGRES_IMAGE" >/dev/null
for _ in $(seq 60); do
  docker exec "$db" pg_isready -h 127.0.0.1 -U postgres -d report >/dev/null 2>&1 && break
  sleep 1
done
for migration in "$repo"/apps/api/db/migrations/*.sql; do
  sed -n '/^-- Down Migration/q;p' "$migration" |
    docker exec -i "$db" psql -q -v ON_ERROR_STOP=1 -U postgres -d report >/dev/null
done
docker exec "$db" mkdir -p /out/diagrams
docker exec -i "$db" psql -q -v ON_ERROR_STOP=1 -U postgres -d report <"$here/tools/schema-to-puml.sql" >/dev/null
docker cp "$db:/out/." "$tmp/"
cp "$tmp"/diagrams/*.puml "$here/diagrams/"
cp "$tmp/schema.txt" "$here/schema.txt"

# 2. PNGs
files=()
if [ "$#" -eq 0 ]; then
  for f in "$here"/diagrams/*.puml; do files+=("diagrams/$(basename "$f")"); done
else
  for prefix in "$@"; do
    for f in "$here"/diagrams/"$prefix"*.puml; do files+=("diagrams/$(basename "$f")"); done
  done
fi
docker run --rm --user "$(id -u):$(id -g)" -e PLANTUML_LIMIT_SIZE=16384 -e HOME=/tmp \
  -v "$here:/data" -v "$here/fonts:/usr/share/fonts/truetype/sarabun:ro" -w /data \
  "$PLANTUML_IMAGE" -charset UTF-8 -failfast2 -tpng -o ../images "${files[@]}"
echo "Rendered ${#files[@]} diagrams into docs/report/images/"
