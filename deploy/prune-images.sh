#!/usr/bin/env bash
# Limpia imágenes de FUSE Control en el VPS dejando SOLO lo necesario.
#
#   ./prune-images.sh              # borra (muestra antes de borrar)
#   ./prune-images.sh --dry-run    # solo muestra qué borraría
#   ./prune-images.sh --no-keep-tools  # además borra la imagen tools del tag actual
#
# Regla de retención (por diseño):
#   - Se conserva api+web del tag de .current-tag  -> producción real.
#   - Se conserva api+web del tag de .previous-tag -> red de seguridad: es a
#     donde vuelve deploy.sh si un despliegue falla. Sin esto no hay rollback.
#   - Se conserva tools del tag de .current-tag     -> única forma de reconstruir
#     el esquema (db push) si la base se pierde. Se puede borrar con --no-keep-tools.
#   - TODO lo demás de fuse-control-{api,web,tools} se borra: generaciones viejas.
#   - "docker image prune -f" quita capas sueltas (imágenes sin etiqueta).
#
# Límite de alcance: SOLO toca fuse-control-api, fuse-control-web y
# fuse-control-tools. No toca las imágenes de otros stacks (p. ej. los
# contenedores demo de Samir) ni el stack de la base de datos.
#
# NO usa "docker system prune": ese comando puede borrar volúmenes con datos.
set -euo pipefail
cd "$(dirname "$0")"

DRY_RUN=0
KEEP_TOOLS=1
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --no-keep-tools) KEEP_TOOLS=0 ;;
    *) echo "opción desconocida: $arg" >&2; exit 2 ;;
  esac
done

CURRENT="$(cat .current-tag 2>/dev/null || true)"
PREVIOUS="$(cat .previous-tag 2>/dev/null || true)"

[[ -n "$CURRENT" ]] || { echo "FALLO: falta .current-tag en $(pwd)" >&2; exit 1; }

echo "== producción:      $CURRENT"
echo "== rollback:        ${PREVIOUS:-<ninguno>}"

keep_tag() {
  local tag="$1" repo="$2"
  [[ "$repo" != "fuse-control-tools" && "$tag" == "$CURRENT" ]] && return 0
  [[ "$repo" != "fuse-control-tools" && "$tag" == "$PREVIOUS" ]] && return 0
  [[ "$repo" == "fuse-control-tools" && "$tag" == "$CURRENT" && "$KEEP_TOOLS" -eq 1 ]] && return 0
  return 1
}

# Sólo los tres repos de la app; los demás stacks quedan intactos por diseño.
mapfile -t CANDIDATES < <(
  docker images --format '{{.Repository}}:{{.Tag}}' \
    | grep -E '^fuse-control-(api|web|tools):' \
    | while IFS= read -r ref; do
        repo="${ref%%:*}"
        tag="${ref##*:}"
        keep_tag "$tag" "$repo" || echo "$ref"
      done
)

if [[ ${#CANDIDATES[@]} -eq 0 ]]; then
  echo "== no hay imágenes sobrantes"
else
  echo "== a borrar (${#CANDIDATES[@]}):"
  for ref in "${CANDIDATES[@]}"; do
    size="$(docker image inspect -f '{{.Size}}' "$ref" 2>/dev/null | awk '{printf "%.0f MB", $1/1048576}')"
    echo "   $ref  ($size)"
  done

  if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "== DRY RUN: no se borra nada"
  else
    for ref in "${CANDIDATES[@]}"; do
      if docker image rm "$ref" >/dev/null 2>&1; then
        echo "   borrada $ref"
      else
        echo "   NO se pudo borrar $ref (en uso por un contenedor)"
      fi
    done
  fi
fi

echo "== capas sueltas (sin etiqueta)"
if [[ "$DRY_RUN" -eq 1 ]]; then
  docker images --filter dangling=true --format '   (dry-run) {{.ID}} {{.Size}}' || true
else
  docker image prune -f
fi

echo
echo "== estado del disco de Docker"
docker system df
