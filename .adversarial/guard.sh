#!/usr/bin/env bash
# Falla si la rama modifica o borra archivos protegidos respecto a la base.
# Uso: guard.sh <ref-base>    (p. ej. origin/main)
set -euo pipefail
base="${1:?Uso: guard.sh <ref-base>}"
cd "$(git rev-parse --show-toplevel)"

# Una base inexistente debe fallar, nunca pasar en silencio.
git rev-parse --verify --quiet "$base^{commit}" >/dev/null || { echo "ERROR: no existe la base '$base'" >&2; exit 1; }

# La configuración se lee de la BASE: la rama no puede relajar sus propias reglas.
if ! config="$(git show "$base:.adversarial/config.env" 2>/dev/null)"; then
  echo "La base aún no tiene configuración adversarial: primera instalación."
  exit 0
fi
eval "$config"

read -r -a rutas <<< "${PROTEGIDOS:-}"
[ "${#rutas[@]}" -gt 0 ] || { echo "ERROR: PROTEGIDOS está vacío" >&2; exit 1; }

cambios="$(git diff --name-status --no-renames --diff-filter=MDT "$base...HEAD" -- "${rutas[@]}")"

if [ -z "$cambios" ]; then
  echo "Archivos protegidos intactos."
elif [ "${CAMBIOS_APROBADOS:-0}" = "1" ]; then
  printf 'Cambios protegidos aprobados por un humano:\n%s\n' "$cambios"
else
  printf 'BLOQUEADO: se modificaron o borraron archivos protegidos:\n%s\n' "$cambios" >&2
  exit 1
fi
