#!/usr/bin/env bash
# Runs real PostgreSQL 17 integration tests in an ephemeral RAM-only container.
# NEVER touches production or local development databases.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONTAINER_NAME="fuse-control-it-pg-$$"
PG_PORT="${PG_IT_PORT:-55499}"
PG_USER="fuse_test"
PG_PASS="fuse_test_ephemeral"
PG_DB="fuse_control_it"

cleanup() {
  docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

echo "== Starting ephemeral RAM-only Postgres 17 ($CONTAINER_NAME on 127.0.0.1:$PG_PORT)"
docker run -d --rm \
  --name "$CONTAINER_NAME" \
  --tmpfs /var/lib/postgresql/data:rw,noexec,nosuid,size=256m \
  -p "127.0.0.1:${PG_PORT}:5432" \
  -e POSTGRES_USER="$PG_USER" \
  -e POSTGRES_PASSWORD="$PG_PASS" \
  -e POSTGRES_DB="$PG_DB" \
  postgres:17-alpine >/dev/null

for _ in $(seq 1 30); do
  if docker exec "$CONTAINER_NAME" pg_isready -U "$PG_USER" -d "$PG_DB" >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done

if ! docker exec "$CONTAINER_NAME" pg_isready -U "$PG_USER" -d "$PG_DB" >/dev/null 2>&1; then
  echo "ERROR: ephemeral Postgres container did not become ready in time." >&2
  exit 1
fi

export DATABASE_URL="postgresql://${PG_USER}:${PG_PASS}@127.0.0.1:${PG_PORT}/${PG_DB}?schema=public"
export EXECUTION_MODE="shadow"
export BSALE_ACCESS_TOKEN="disabled-for-integration-tests"
export SHOPIFY_ACCESS_TOKEN="disabled-for-integration-tests"
export ALLOW_PG_INTEGRATION_TESTS="1"

echo "== Pushing Prisma schema to ephemeral DB ($PG_DB)"
cd "$ROOT_DIR"
pnpm --filter @fuse/api exec prisma db push --skip-generate --schema=../../prisma/schema.prisma >/dev/null

echo "== Running real-Postgres integration suite"
pnpm --filter @fuse/api exec jest \
  --runInBand \
  --no-coverage \
  --testRegex='.*\.pg-int\.spec\.ts$' \
  --testPathIgnorePatterns='[]'
