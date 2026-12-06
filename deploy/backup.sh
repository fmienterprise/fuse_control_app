#!/usr/bin/env bash
# Respaldo diario de la base de PostgreSQL de FUSE Control.
#
# - Formato custom (-Fc): comprimido y restaurable de forma selectiva.
# - Verifica cada respaldo con `pg_restore --list` antes de darlo por bueno.
# - Retención: 14 días.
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
KEEP_DAYS=14

STAMP="$(date +%F_%H%M)"
OUT="$DEST/fuse-control-$STAMP.dump"
TMP="$OUT.part"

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

find "$DEST" -name 'fuse-control-*.dump' -type f -mtime +"$KEEP_DAYS" -print -delete
echo "[$(date -Is)] retención aplicada: se conservan $KEEP_DAYS días"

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
