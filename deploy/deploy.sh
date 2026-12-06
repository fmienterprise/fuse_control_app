#!/usr/bin/env bash
# Despliegue con rollback automático. Se ejecuta EN EL SERVIDOR.
#
#   ./deploy.sh <sha>                 # despliegue normal
#   ./deploy.sh <sha> --with-tools    # además corre migrate + seed (cambió el esquema)
#   ./deploy.sh <sha> --allow-live    # salta los frenos de fase 1 (solo con decisión explícita)
#
# Qué hace, en este orden:
#   1. Comprueba que la fase 1 no se rompió (shadow / sin emisión).
#   2. Comprueba que las imágenes del SHA están cargadas en el servidor.
#   3. Valida el compose contra `.env` (si falta una variable, falla aquí).
#   4. Si corresponde, corre migrate + seed.
#   5. Levanta los contenedores y espera los healthchecks.
#   6. Si algo falla, vuelve SOLO a la versión anterior y lo dice.
#   7. Si todo va bien, borra imágenes antiguas (conserva la actual y la anterior).
#
# Nunca toca la base de datos ni el stack fuse-control-db.
set -euo pipefail
cd "$(dirname "$0")"

TAG=""
WITH_TOOLS=0
ALLOW_LIVE=0

for arg in "$@"; do
  case "$arg" in
    --with-tools) WITH_TOOLS=1 ;;
    --allow-live) ALLOW_LIVE=1 ;;
    -*) echo "opción desconocida: $arg" >&2; exit 2 ;;
    *) [[ -z "$TAG" ]] && TAG="$arg" || { echo "sobra el argumento: $arg" >&2; exit 2; } ;;
  esac
done

[[ -n "$TAG" ]] || { echo "uso: ./deploy.sh <sha> [--with-tools] [--allow-live]" >&2; exit 2; }
[[ -f .env ]] || { echo "FALLO: falta .env (cp .env.example .env y complétalo)" >&2; exit 1; }

export FUSE_CONTROL_TAG="$TAG"
COMPOSE="docker compose -f compose.yml"

log()  { printf '\n== %s\n' "$*"; }
fail() { printf '\nFALLO: %s\n' "$*" >&2; exit 1; }

env_get() { sed -n "s/^$1=//p" .env | tail -1 | tr -d '"' | tr -d "'"; }

# --- 1. Frenos de la fase de ingesta ------------------------------------------
mode="$(env_get EXECUTION_MODE)"
cron="$(env_get EMISSION_CRON)"
stock="$(env_get SHOPIFY_INVENTORY_WRITES_ENABLED)"

if [[ "$ALLOW_LIVE" -eq 0 ]]; then
  [[ "$mode" == "shadow" ]] || fail "EXECUTION_MODE='$mode'. Fase 1 exige shadow. Si de verdad quieres escribir, pasa --allow-live."
  [[ "$cron" != "on" ]]     || fail "EMISSION_CRON='on': emitiría documentos en BSale. Fase 1 es ingesta."
  [[ "$stock" != "true" ]]  || fail "SHOPIFY_INVENTORY_WRITES_ENABLED='true': publicaría stock. Fase 1 es ingesta."
fi

# --- 2. Imágenes presentes ----------------------------------------------------
for img in "fuse-control-api:$TAG" "fuse-control-web:$TAG"; do
  docker image inspect "$img" >/dev/null 2>&1 \
    || fail "no está la imagen $img. Constrúyela y envíala desde tu PC (deploy/build-and-ship.sh)."
done
if [[ "$WITH_TOOLS" -eq 1 ]]; then
  docker image inspect "fuse-control-tools:$TAG" >/dev/null 2>&1 \
    || fail "falta fuse-control-tools:$TAG (build-and-ship.sh --with-tools)."
fi

# --- 3. Compose válido --------------------------------------------------------
$COMPOSE config -q || fail "compose.yml no resuelve contra .env (el error de arriba nombra la variable)."

PREV="$(cat .current-tag 2>/dev/null || true)"

# --- 4. Migraciones (solo si se pidió) ----------------------------------------
if [[ "$WITH_TOOLS" -eq 1 ]]; then
  log "migrate + seed ($TAG)"
  $COMPOSE --profile tools run --rm tools
fi

# --- 5. Desplegar -------------------------------------------------------------
log "desplegando $TAG"
$COMPOSE up -d --no-build

wait_healthy() {
  local name="$1" tries="${2:-45}" i st
  for ((i = 1; i <= tries; i++)); do
    st=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$name" 2>/dev/null || echo missing)
    [[ "$st" == "healthy" ]] && return 0
    [[ "$st" == "exited" || "$st" == "dead" || "$st" == "missing" ]] && { echo "  $name => $st"; return 1; }
    sleep 2
  done
  echo "  $name => timeout (último estado: $st)"
  return 1
}

# Borra imágenes antiguas del stack conservando la versión desplegada y la
# anterior (la del rollback). Nunca toca contenedores en marcha ni la base.
cleanup_images() {
  if [[ -x ./prune-images.sh ]]; then
    log "limpiando imágenes antiguas (conserva la actual y la del rollback)"
    ./prune-images.sh || true
  fi
}

if wait_healthy fuse-control-api 45 && wait_healthy fuse-control-web 30; then
  echo "$TAG" > .current-tag
  [[ -n "$PREV" ]] && echo "$PREV" > .previous-tag
  log "OK: $TAG en marcha (api + web sanos)"
  cleanup_images
  exit 0
fi

# --- 6. Rollback --------------------------------------------------------------
log "healthcheck FALLÓ: rollback"
$COMPOSE logs --tail=40 fuse-control-api fuse-control-web 2>/dev/null || true

if [[ -z "$PREV" ]]; then
  $COMPOSE down
  fail "primer despliegue falló y no hay versión anterior. Contenedores detenidos. La base de datos NO se tocó."
fi

export FUSE_CONTROL_TAG="$PREV"
$COMPOSE up -d --no-build
if wait_healthy fuse-control-api 45 && wait_healthy fuse-control-web 30; then
  fail "revertido a $PREV (sano). Revisa el log de arriba antes de reintentar $TAG."
else
  fail "el rollback a $PREV también falló. PARA aquí: no reintentes a ciegas."
fi
