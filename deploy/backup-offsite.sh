#!/usr/bin/env bash
# Copia offsite de los respaldos de FUSE Control (R2.34).
#
# El respaldo diario (backup.sh) escribe en /var/backups/fuse-control, EN EL
# MISMO VPS que la base: si se pierde el disco, desaparecen los dos juntos.
# Este script se ejecuta DESPUÉS de backup.sh (a mano o por cron) y sincroniza
# los *.dump hacia un destino fuera del servidor, con verificación por sha256.
#
# NO lleva credenciales: el destino se define en OFFSITE_TARGET y el acceso se
# resuelve con lo que ya esté configurado en la máquina (clave SSH para
# rsync/ssh, o `rclone config` para un remote de rclone). Nada de contraseñas
# en el script ni en la línea de cron.
#
# Uso:
#   OFFSITE_TARGET='b2:fuse-control-backups' ./backup-offsite.sh           # rclone
#   OFFSITE_TARGET='respaldos@backup-host:/fuse-control' ./backup-offsite.sh  # ssh
#
# Variables (todas opcionales salvo OFFSITE_TARGET):
#   OFFSITE_TARGET  requerido. Destino:
#                     · rclone : <remote>:<ruta>   (ej. b2:fuse-control-backups)
#                     · ssh    : <usuario>@<host>:<ruta>  (rsync por SSH)
#   OFFSITE_MODE    auto | rclone | rsync   (default: auto — ver abajo)
#   BACKUP_DIR      origen de los dumps (default: /var/backups/fuse-control)
#
# Modo auto: si el destino tiene forma usuario@host:ruta se usa rsync+ssh;
# si no, rclone. Se puede forzar con OFFSITE_MODE.
#
# Verificación: genera el manifiesto sha256 de los dumps locales, copia y luego
# recomputa el hash de CADA archivo en el destino; cualquier diferencia aborta
# con código 1 y el log dice cuál falló.
#
# Instalación + cron (una vez, como root) — corre 15 min después del respaldo
# diario de las 02:15:
#   install -m 750 backup-offsite.sh /opt/fuse-control/backup-offsite.sh
#   cat > /etc/cron.d/fuse-control-backup-offsite <<'EOF'
#   30 2 * * * root OFFSITE_TARGET='b2:fuse-control-backups' /opt/fuse-control/backup-offsite.sh >> /var/log/fuse-control-backup-offsite.log 2>&1
#   EOF
# El remote de rclone o la clave SSH se configuran UNA vez a mano
# (`rclone config` / clave en ~/.ssh); el cron no lleva secretos.
set -euo pipefail

SRC="${BACKUP_DIR:-/var/backups/fuse-control}"
TARGET="${OFFSITE_TARGET:-}"
MODE="${OFFSITE_MODE:-auto}"

while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help)
      sed -n '2,39p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "FALLO: opción desconocida: $1" >&2
      exit 2
      ;;
  esac
done

if [ -z "$TARGET" ]; then
  echo "FALLO: OFFSITE_TARGET no está definido." >&2
  echo "       Ejemplos: OFFSITE_TARGET='b2:fuse-control-backups'" >&2
  echo "                 OFFSITE_TARGET='respaldos@backup-host:/fuse-control'" >&2
  echo "       Sin destino offsite no hay copia fuera del VPS: no se ejecuta nada." >&2
  exit 2
fi

case "$MODE" in
  auto|rclone|rsync) ;;
  *)
    echo "FALLO: OFFSITE_MODE inválido: $MODE (use auto, rclone o rsync)" >&2
    exit 2
    ;;
esac

if [ ! -d "$SRC" ]; then
  echo "FALLO: no existe el directorio de respaldos: $SRC" >&2
  exit 1
fi

shopt -s nullglob
DUMPS=("$SRC"/*.dump)
shopt -u nullglob
if [ "${#DUMPS[@]}" -eq 0 ]; then
  echo "FALLO: no hay *.dump en $SRC. Corra primero backup.sh." >&2
  exit 1
fi

# Resuelve el modo cuando es 'auto'.
if [ "$MODE" = auto ]; then
  if [[ "$TARGET" =~ ^[A-Za-z0-9._-]+@[^:/]+:.+ ]]; then
    MODE=rsync
  elif command -v rclone >/dev/null 2>&1; then
    MODE=rclone
  else
    echo "FALLO: modo auto no resuelto. Instale rclone o defina OFFSITE_MODE=rsync" >&2
    echo "       (destino con forma usuario@host:ruta) para usar rsync por SSH." >&2
    exit 2
  fi
fi

# Verifica que la herramienta del modo elegido exista ANTES de copiar nada.
if [ "$MODE" = rclone ]; then
  command -v rclone >/dev/null 2>&1 || {
    echo "FALLO: OFFSITE_MODE=rclone pero rclone no está instalado." >&2
    exit 2
  }
else
  command -v rsync >/dev/null 2>&1 || {
    echo "FALLO: OFFSITE_MODE=rsync pero rsync no está instalado." >&2
    exit 2
  }
  command -v ssh >/dev/null 2>&1 || {
    echo "FALLO: OFFSITE_MODE=rsync necesita ssh." >&2
    exit 2
  }
  SSH_HOST="${TARGET%%:*}"
  SSH_PATH="${TARGET#*:}"
  if [ -z "$SSH_HOST" ] || [ -z "$SSH_PATH" ] || [ "$SSH_PATH" = "$TARGET" ]; then
    echo "FALLO: destino rsync inválido (se espera usuario@host:ruta): $TARGET" >&2
    exit 2
  fi
fi

# Manifiesto sha256 de los dumps locales (nombres relativos, sin ruta).
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
MANIFEST="$WORK/SHA256SUMS"
(
  cd "$SRC"
  sha256sum -- *.dump
) > "$MANIFEST"

N="${#DUMPS[@]}"
echo "[$(date -Is)] offsite: sincronizando $N dump(s) $SRC -> $TARGET (modo $MODE)"

if [ "$MODE" = rclone ]; then
  # --checksum: decide por hash, no por mtime/tamaño.
  rclone copy --checksum "$SRC" "$TARGET" --include "*.dump"
else
  # Copia solo los dumps (nunca evidencias ni nada más) al directorio remoto.
  # La ruta remota debe existir; el script le agrega la '/' final para que
  # rsync copie adentro del directorio.
  rsync -a --checksum "${DUMPS[@]}" "$TARGET/"
  rsync -a --checksum "$MANIFEST" "$TARGET/SHA256SUMS"
fi

# Verificación: relee CADA archivo desde el destino y lo compara con el
# manifiesto local. Un respaldo que no se pudo leer/comparar no sirve.
echo "[$(date -Is)] offsite: verificando sha256 de $N archivo(s) en el destino"
FALLOS=0
while read -r HASH FILE; do
  [ -n "${FILE:-}" ] || continue
  if [ "$MODE" = rclone ]; then
    REMOTE_HASH="$(rclone cat "$TARGET/$FILE" | sha256sum | awk '{print $1}')" || REMOTE_HASH=""
  else
    REMOTE_HASH="$(ssh -o BatchMode=yes "$SSH_HOST" "cat -- '$SSH_PATH/$FILE'" | sha256sum | awk '{print $1}')" || REMOTE_HASH=""
  fi
  if [ "$REMOTE_HASH" = "$HASH" ]; then
    echo "[$(date -Is)] OK $FILE"
  else
    echo "[$(date -Is)] FALLO $FILE: local=$HASH remoto=${REMOTE_HASH:-<ilegible>}" >&2
    FALLOS=$((FALLOS + 1))
  fi
done < "$MANIFEST"

if [ "$FALLOS" -ne 0 ]; then
  echo "FALLO: $FALLOS archivo(s) no verificados en $TARGET. Reintente; revise credenciales/red." >&2
  exit 1
fi

echo "[$(date -Is)] OK offsite: $N dump(s) copiados y verificados en $TARGET"
