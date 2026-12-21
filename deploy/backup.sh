#!/usr/bin/env bash
# Respaldo de la base de PostgreSQL de FUSE Control.
#
# - Formato custom (-Fc): comprimido y restaurable de forma selectiva.
# - Verifica cada respaldo con `pg_restore --list` antes de darlo por bueno.
# - Dos series con retenciones distintas:
#     · diaria  (cron 02:15)        → fuse-control-<fecha>.dump      · 7 días
#     · pre-deploy (--label <x>)    → pre-deploy-<x>-<fecha>.dump    · últimas 3
#
# Uso:
#   /opt/fuse-control/backup.sh                      # respaldo diario (cron)
#   /opt/fuse-control/backup.sh --label <tag>        # antes de un deploy
#                                                    # → pre-deploy-<tag>-<fecha>.dump
#
# Instalación (una vez, como root):
#   install -m 750 backup.sh /opt/fuse-control/backup.sh
#   cat > /etc/cron.d/fuse-control-backup <<'EOF'
#   15 2 * * * root /opt/fuse-control/backup.sh >> /var/log/fuse-control-backup.log 2>&1
#   EOF
#
# Prueba de restauración (obligatoria antes de confiar en el respaldo):
#   docker run --rm -it --network fuse-control-db-net -e PGPASSWORD=... \
#     -v /var/backups/fuse-control:/b postgres:17-alpine \
#     sh -c 'createdb -h fuse-control-db -U fuse_control prueba_restore && \
#            pg_restore -h fuse-control-db -U fuse_control -d prueba_restore /b/<archivo>.dump && \
#            psql -h fuse-control-db -U fuse_control -d prueba_restore -c "\dt"'
set -euo pipefail

DEST=/var/backups/fuse-control
CONTAINER=fuse-control-db
KEEP_DAYS="${KEEP_DAYS:-7}"          # serie diaria: días
KEEP_PREDEPLOY="${KEEP_PREDEPLOY:-3}" # serie pre-deploy: cuántos archivos

LABEL=""
while [ $# -gt 0 ]; do
  case "$1" in
    --label)
      LABEL="${2:-}"
      shift 2
      ;;
    -h|--help)
      sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "FALLO: opción desconocida: $1" >&2
      exit 2
      ;;
  esac
done

if [ -n "$LABEL" ] && ! [[ "$LABEL" =~ ^[A-Za-z0-9._-]+$ ]]; then
  echo "FALLO: etiqueta inválida (solo letras, números, punto, guion): $LABEL" >&2
  exit 2
fi

STAMP="$(date +%F_%H%M)"
if [ -n "$LABEL" ]; then
  OUT="$DEST/pre-deploy-$LABEL-$STAMP.dump"
else
  OUT="$DEST/fuse-control-$STAMP.dump"
fi
TMP="$OUT.part"

# Borra los archivos más antiguos de un patrón dejando los N más recientes.
prune_by_count() {
  local pattern="$1" keep="$2" n=0 f
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    n=$((n + 1))
    if [ "$n" -gt "$keep" ]; then
      rm -f "$f"
      echo "[$(date -Is)] retención: borrado $f"
    fi
  done < <(ls -1t "$DEST"/$pattern 2>/dev/null || true)
}

mkdir -p "$DEST"

if ! docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null | grep -q true; then
  echo "FALLO: $CONTAINER no está corriendo. No hay nada que respaldar." >&2
  exit 1
fi

echo "[$(date -Is)] respaldando $CONTAINER -> $OUT"

# -Fc lee la base dentro del contenedor y escribe el dump por stdout.
docker exec "$CONTAINER" sh -ec \
  'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --no-owner --no-privileges' \
  > "$TMP"

# Un dump que no se puede listar no es un respaldo.
if ! docker run --rm -i postgres:17-alpine pg_restore --list < "$TMP" > /dev/null; then
  rm -f "$TMP"
  echo "FALLO: el respaldo no pasa la verificación (pg_restore --list)." >&2
  exit 1
fi

mv "$TMP" "$OUT"
SIZE="$(du -h "$OUT" | cut -f1)"
echo "[$(date -Is)] OK $OUT ($SIZE)"

# Serie diaria: por antigüedad (KEEP_DAYS). Solo toca fuse-control-*.dump.
find "$DEST" -name 'fuse-control-*.dump' -type f -mtime +"$KEEP_DAYS" -print -delete
echo "[$(date -Is)] retención diaria: se conservan $KEEP_DAYS días"

# Serie pre-deploy: por conteo (KEEP_PREDEPLOY más recientes). Solo toca
# pre-deploy-*.dump, así que nunca borra los respaldos diarios.
prune_by_count 'pre-deploy-*.dump' "$KEEP_PREDEPLOY"

# Respaldo del volumen local de evidencias de entrega (T8)
EVIDENCE_VOL="${EVIDENCE_VOLUME:-$(docker volume ls -q --filter name=fuse_evidence_prod | head -n1 || true)}"
EVIDENCE_DEST="$DEST/evidence"
if [ -n "$EVIDENCE_VOL" ]; then
  EVIDENCE_MOUNT="$(docker volume inspect -f '{{.Mountpoint}}' "$EVIDENCE_VOL" 2>/dev/null || true)"
  if [ -n "$EVIDENCE_MOUNT" ] && [ -d "$EVIDENCE_MOUNT" ]; then
    mkdir -p "$EVIDENCE_DEST"
    if command -v rsync >/dev/null 2>&1; then
      rsync -a --delete "$EVIDENCE_MOUNT/" "$EVIDENCE_DEST/"
    else
      tar -C "$EVIDENCE_MOUNT" -cf - . | tar -C "$EVIDENCE_DEST" -xf -
    fi
    echo "[$(date -Is)] OK evidencias respaldadas desde $EVIDENCE_VOL -> $EVIDENCE_DEST"
  else
    echo "[$(date -Is)] AVISO: no se encontró punto de montaje para volumen $EVIDENCE_VOL" >&2
  fi
else
  echo "[$(date -Is)] AVISO: volumen fuse_evidence_prod no presente aún; se omite respaldo de evidencias"
fi
