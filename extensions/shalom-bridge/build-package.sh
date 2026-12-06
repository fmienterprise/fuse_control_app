#!/usr/bin/env bash
# Empaqueta la extensión FUSE × Shalom para la instalación interna.
#
# Chrome NO acepta un .zip: hay que descomprimirlo y usar
# «Cargar descomprimida». El .zip sirve para llevar el paquete a otra
# máquina (o al equipo técnico que prepara las máquinas de los operadores).
#
#   ./build-package.sh                    -> /tmp/fuse-shalom-bridge-<version>.zip
#   ./build-package.sh /ruta/paquete.zip  -> destino explícito
set -euo pipefail

cd "$(dirname "$0")"

VERSION="$(node -p "require('./manifest.json').version")"
OUT="${1:-/tmp/fuse-shalom-bridge-${VERSION}.zip}"

FILES=(
  manifest.json
  background.js
  shared.js
  content.js
  popup.html
  popup.js
  options.html
  options.js
  icon.svg
  icon16.png
  icon48.png
  icon128.png
  README.md
)

for f in "${FILES[@]}"; do
  if [ ! -f "$f" ]; then
    echo "Falta $f: no se puede empaquetar." >&2
    exit 1
  fi
done

rm -f "$OUT"
# Los archivos van en la RAÍZ del zip (así lo exige la Chrome Web Store y
# también lo que espera «Cargar descomprimida» tras descomprimir).
zip -q "$OUT" "${FILES[@]}"

echo "Paquete: $OUT"
unzip -l "$OUT" | tail -n 3
