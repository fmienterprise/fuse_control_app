#!/usr/bin/env bash
# Construye las imágenes EN TU PC y las envía al servidor. NO se ejecuta allí.
#
#   ./build-and-ship.sh                 # api + web (lo normal)
#   ./build-and-ship.sh --with-tools    # + herramientas de BD (solo si cambió el esquema)
#
# La etiqueta es el SHA corto del commit. El servidor solo recibe imágenes ya
# construidas: no compila nada (2 vCPU / ~2.5 GB libres sin swap).
#
# Requisitos: docker con buildx en tu PC, y el alias SSH `fuse-prod` funcionando.
set -euo pipefail

cd "$(dirname "$0")/.."
REPO="$(pwd)"

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "FALLO: ejecuta este script desde el repositorio (no en el servidor)." >&2
  exit 1
fi

REMOTE="${REMOTE:-fuse-prod}"
SHA="$(git rev-parse --short=12 HEAD)"
WITH_TOOLS=0
[[ "${1:-}" == "--with-tools" ]] && WITH_TOOLS=1

echo "repo:   $REPO"
echo "commit: $SHA"

if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
  echo
  echo "AVISO: hay cambios sin commitear. La imagen NO va a corresponder al SHA $SHA,"
  echo "       y el rollback por SHA quedaría mintiendo."
  read -r -p "Escribe SI para continuar igual: " ok
  [[ "$ok" == "SI" ]] || { echo "cancelado"; exit 1; }
fi

echo
echo "== construyendo api"
docker build --platform linux/amd64 -f Dockerfile.api -t "fuse-control-api:$SHA" .

echo "== construyendo web"
docker build --platform linux/amd64 --build-arg INTERNAL_API_URL=http://fuse-control-api:3001 -f Dockerfile.web -t "fuse-control-web:$SHA" .

IMAGES=("fuse-control-api:$SHA" "fuse-control-web:$SHA")

if [[ "$WITH_TOOLS" -eq 1 ]]; then
  echo "== construyendo tools (etapa builder; pesa ~1 GB, solo cuando cambia el esquema)"
  docker build --platform linux/amd64 -f Dockerfile.api --target builder -t "fuse-control-tools:$SHA" .
  IMAGES+=("fuse-control-tools:$SHA")
fi

echo
echo "== enviando a $REMOTE ($(docker image inspect -f '{{.Size}}' "${IMAGES[@]}" 2>/dev/null | awk '{s+=$1} END {printf "%.0f MB", s/1048576}') sin comprimir)"
docker save "${IMAGES[@]}" | gzip -1 | ssh "$REMOTE" 'gunzip | sudo docker load'

echo
echo "== limpiando imágenes locales antiguas de fuse-control (conservando $SHA)"
for repo in fuse-control-api fuse-control-web fuse-control-tools; do
  docker images "$repo" --format '{{.Repository}}:{{.Tag}}' \
    | grep -v -E ":($SHA|<none>)$" \
    | xargs -r docker rmi >/dev/null 2>&1 || true
done
docker image prune -f >/dev/null 2>&1 || true
docker builder prune -f --filter "until=24h" >/dev/null 2>&1 || true

echo
echo "== listo. En el servidor:"
echo "   cd /opt/fuse-control && ./deploy.sh $SHA $([[ "$WITH_TOOLS" -eq 1 ]] && echo --with-tools)"
