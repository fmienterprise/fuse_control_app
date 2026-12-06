#!/usr/bin/env bash
# Arranca (o reconcilia) el stack de la base de datos. No borra nada.
#
#   ./db-up.sh            -> levanta/reconcilia
#   ./db-up.sh status     -> solo muestra el estado
#
# No usa `down` nunca: el volumen con nombre sobrevive igual, pero un `down`
# deja la base sin contenedor y la app falla al arrancar. Para parar a
# propósito: docker compose -f db.compose.yml stop
set -euo pipefail
cd "$(dirname "$0")"

COMPOSE="docker compose -f db.compose.yml"

if [[ "${1:-}" == "status" ]]; then
  $COMPOSE ps
  exit 0
fi

[[ -f .env ]] || { echo "FALLO: falta .env (cp .env.example .env y complétalo)" >&2; exit 1; }

# Valida el compose antes de tocar nada: si falta una credencial, falla aquí
# nombrando la variable, no a mitad del arranque.
$COMPOSE config -q || { echo "FALLO: db.compose.yml no resuelve. Revisa .env" >&2; exit 1; }

$COMPOSE up -d
$COMPOSE ps

# Espera a que Postgres acepte conexiones.
for i in $(seq 1 30); do
  st=$(docker inspect -f '{{.State.Health.Status}}' fuse-control-db 2>/dev/null || echo missing)
  [[ "$st" == healthy ]] && { echo "OK: base de datos sana"; exit 0; }
  [[ "$st" == exited || "$st" == missing ]] && { echo "FALLO: contenedor $st" >&2; $COMPOSE logs --tail=40; exit 1; }
  sleep 2
done

echo "FALLO: la base no quedó sana a tiempo" >&2
$COMPOSE logs --tail=40
exit 1
