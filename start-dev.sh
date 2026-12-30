#!/usr/bin/env bash
# Arranque de desarrollo: PostgreSQL (docker) + API (3010) + Web (3020).
#
# R2.33: antes usaba `fuser -k` en los puertos (mataba procesos AJENOS que
# tuvieran 3010/3020) y escribía los logs en /tmp con permisos 644, con PII de
# clientes a la vista de cualquier usuario del equipo. Ahora:
#   · set -euo pipefail (antes solo set -e);
#   · solo se detienen los PID que ESTE script arrancó (guardados en .dev-pids),
#     nunca quien tenga el puerto;
#   · los logs se crean con chmod 600.
# El resto del flujo es idéntico.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"

PID_DIR="$DIR/.dev-pids"
PID_API="$PID_DIR/api.pid"
PID_WEB="$PID_DIR/web.pid"
LOG_API="/tmp/fuse_api.log"
LOG_WEB="/tmp/fuse_web.log"

# Detiene SOLO el proceso que este script arrancó y que sigue registrado en su
# pidfile («pid starttime»). El starttime (campo 22 de /proc/<pid>/stat) es la
# identidad de la INSTANCIA: si el PID fue reciclado por un proceso ajeno, el
# starttime ya no coincide y NO se toca.
detener_previo() {
  local pidfile="$1" nombre="$2"
  [ -f "$pidfile" ] || return 0
  local pid guardado actual
  read -r pid guardado < "$pidfile" || true
  pid="${pid:-}"
  guardado="${guardado:-}"
  if [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
    actual="$(proc_starttime "$pid" || true)"
    if [[ "$guardado" =~ ^[0-9]+$ ]] && [ -n "$actual" ] && [ "$actual" = "$guardado" ]; then
      echo "[FUSE Control App] Deteniendo $nombre previo (PID $pid)..."
      # El proceso se lanza con setsid, así que es líder de su grupo: se
      # mata el grupo completo para no dejar huérfanos (pnpm -> next).
      # Si el grupo no existe, se mata solo el PID.
      kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
      local _
      # ¿Siguen vivos el PID o alguien de su grupo (pnpm -> next)?
      for _ in 1 2 3 4 5 6 7 8 9 10; do
        { kill -0 "$pid" 2>/dev/null || kill -0 -- "-$pid" 2>/dev/null; } || break
        sleep 0.5
      done
      if kill -0 "$pid" 2>/dev/null || kill -0 -- "-$pid" 2>/dev/null; then
        kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true
      fi
    else
      echo "[FUSE Control App] AVISO: $pidfile apunta a un proceso distinto ($pid); no se toca."
    fi
  fi
  rm -f "$pidfile"
}

# starttime del proceso: tokens desde el estado (campo 3) tras el último ') ',
# de modo que el nombre entre paréntesis (que puede contener espacios) no
# desalinea el conteo. starttime es el token 20 = campo 22 de /proc/<pid>/stat.
proc_starttime() {
  [ -r "/proc/$1/stat" ] || return 1
  sed 's/.*) //' "/proc/$1/stat" | awk '{print $20}'
}

# Registra pid + starttime de un proceso recién arrancado.
guardar_pid() {
  local pidfile="$1" pid="$2" st
  st="$(proc_starttime "$pid" || true)"
  printf '%s %s\n' "$pid" "${st:-0}" > "$pidfile"
}

# Log con permisos 600 desde su creación: contiene PII de clientes (R2.33).
# Si el archivo ya existe con otros permisos, se corrigen antes de reescribir.
preparar_log() {
  : > "$1"
  chmod 600 "$1"
}

echo "[FUSE Control App] Verificando PostgreSQL en puerto 5439..."
docker compose up -d postgres

echo "[FUSE Control App] Deteniendo procesos previos de este script (si los hay)..."
mkdir -p "$PID_DIR"
chmod 700 "$PID_DIR"
detener_previo "$PID_API" "Backend API"
detener_previo "$PID_WEB" "Frontend Web"
sleep 1

preparar_log "$LOG_API"
preparar_log "$LOG_WEB"

echo "[FUSE Control App] Iniciando Backend API (NestJS) en puerto 3010..."
setsid nohup node --env-file=.env apps/api/dist/main.js > "$LOG_API" 2>&1 &
API_PID=$!
disown $API_PID 2>/dev/null || true
guardar_pid "$PID_API" "$API_PID"

echo "[FUSE Control App] Iniciando Frontend Web (Next.js 15) en puerto 3020..."
PORT=3020 \
INTERNAL_API_URL="http://localhost:3010" \
setsid nohup pnpm --filter @fuse/web exec next start -p 3020 > "$LOG_WEB" 2>&1 &
WEB_PID=$!
disown $WEB_PID 2>/dev/null || true
guardar_pid "$PID_WEB" "$WEB_PID"

sleep 3
echo "================================================================="
echo "  FUSE Control App LEVANTADO CON ÉXITO"
echo "================================================================="
echo "  Web:        http://localhost:3020/sign-in"
echo "  API:        http://localhost:3010/api"
echo "  PostgreSQL: localhost:5439 (DB: fuse_control_db)"
echo "  Logs API:   tail -f /tmp/fuse_api.log"
echo "  Logs Web:   tail -f /tmp/fuse_web.log"
echo "================================================================="
