#!/usr/bin/env bash
# Ejecuta una fase usando los comandos de .adversarial/config.env
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
source .adversarial/config.env

fase="${1:-}"
case "$fase" in
  instalar)    cmd="${CMD_INSTALAR:-}" ;;
  invariantes) cmd="${CMD_INVARIANTES:-}" ;;
  tests)       cmd="${CMD_TESTS:-}" ;;
  adversarial) cmd="${CMD_ADVERSARIAL:-}" ;;
  *) echo "Uso: gate.sh instalar|invariantes|tests|adversarial" >&2; exit 2 ;;
esac

if [ "$fase" = adversarial ]; then
  dir="${DIR_ADVERSARIAL:?falta DIR_ADVERSARIAL}"
  if [ ! -d "$dir" ] || [ -z "$(find "$dir" -type f ! -name .gitkeep ! -name '*.md' ! -name __init__.py ! -name conftest.py ! -path '*/__pycache__/*' -print -quit)" ]; then
    echo "No hay tests adversariales que ejecutar."
    exit 0
  fi
fi

if [ -z "$cmd" ]; then
  echo "ERROR: falta el comando de la fase '$fase' en .adversarial/config.env" >&2
  exit 1
fi

echo "+ $cmd"
bash -euo pipefail -c "$cmd"
