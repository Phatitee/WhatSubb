#!/usr/bin/env bash
# Retake docs/report/screenshots with synthetic data only: throwaway PostgreSQL, fake OCR,
# fictional Feed services. Needs Docker, npm ci and Playwright's Chromium.
#   bash docs/report/tools/screenshots.sh
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
db="whatsubb-report-shots-$$"
tmp="$(mktemp -d)"
api=""
trap '[ -z "$api" ] || kill "$api" 2>/dev/null || true; docker rm -f "$db" >/dev/null 2>&1 || true; rm -rf "$tmp"' EXIT

docker run -d --rm --name "$db" -e POSTGRES_PASSWORD=local -e POSTGRES_DB=report -p 127.0.0.1:55439:5432 postgres:16-alpine >/dev/null
for _ in $(seq 60); do
  docker exec "$db" pg_isready -h 127.0.0.1 -U postgres -d report >/dev/null 2>&1 && break
  sleep 1
done

export DATABASE_URL=postgresql://postgres:local@127.0.0.1:55439/report
export BASE_URL=http://127.0.0.1:3917 WEB_ORIGIN=http://127.0.0.1:3917 API_PORT=3917 SERVE_WEB=1
export MAIL_FROM=noreply@whatsubb.local MAIL_OUTBOX_DIR="$tmp/outbox"
export RECEIPT_STORAGE_DRIVER=local RECEIPT_STORAGE_DIR="$tmp/receipts" RECEIPT_OCR_PROVIDER=fake
export INBOUND_EMAIL_DOMAIN=inbound.example.com INBOUND_WEBHOOK_SECRET=local-synthetic-secret
export FEED_PROVIDER=fixture
PROMPTPAY_ENCRYPTION_KEY="$(head -c 32 /dev/zero | base64)"
export PROMPTPAY_ENCRYPTION_KEY
cd "$repo"
npm run build >"$tmp/build.log" 2>&1 || { tail -30 "$tmp/build.log"; exit 1; }
npm run db:migrate >/dev/null
npm run feed:run -- --force >/dev/null
node_modules/.bin/tsx apps/api/src/main.ts >"$tmp/api.log" 2>&1 &
api=$!
for _ in $(seq 60); do curl -sf -o /dev/null "$BASE_URL/" && break; sleep 1; done
node "$here/screenshots.mjs" || { tail -20 "$tmp/api.log"; exit 1; }
