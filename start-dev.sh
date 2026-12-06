#!/usr/bin/env bash
set -e

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"

echo "[FUSE Control App] Verificando PostgreSQL en puerto 5439..."
docker compose up -d postgres

echo "[FUSE Control App] Liberando puertos 3010 y 3020..."
fuser -k 3010/tcp 2>/dev/null || true
fuser -k 3020/tcp 2>/dev/null || true
sleep 1

echo "[FUSE Control App] Iniciando Backend API (NestJS) en puerto 3010..."
nohup node --env-file=.env apps/api/dist/main.js > /tmp/fuse_api.log 2>&1 &
API_PID=$!
disown $API_PID 2>/dev/null || true

echo "[FUSE Control App] Iniciando Frontend Web (Next.js 15) en puerto 3020..."
PORT=3020 \
INTERNAL_API_URL="http://localhost:3010" \
nohup pnpm --filter @fuse/web exec next start -p 3020 > /tmp/fuse_web.log 2>&1 &
WEB_PID=$!
disown $WEB_PID 2>/dev/null || true

sleep 3
echo "================================================================="
echo "  FUSE Control App LEVANTADO CON ÉXITO"
echo "================================================================="
echo "  Web:        http://localhost:3020/sign-in"
echo "  API:        http://localhost:3010/api"
echo "  PostgreSQL: localhost:5439 (DB: fuse_control_db)"
echo "  Logs API:   tail -f /tmp/fuse_api.log"
echo "  Logs Web:   tail -f /tmp/fuse_web.log"
echo "================================================================="
