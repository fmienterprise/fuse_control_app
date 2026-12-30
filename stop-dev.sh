#!/usr/bin/env bash
# Detención de los servidores de desarrollo: API (3010) + Web (3020).
#
# R2.33 (espejo de start-dev.sh, que sí quedó corregido): antes este script
# usaba `fuser -k` en los puertos y mataba cualquier proceso AJENO que
# tuviera 3010/3020. Ahora:
#   · set -euo pipefail (antes no había ninguno);
#   · solo se detienen los PID que start-dev.sh arrancó y registró en
#     .dev-pids, verificados por «pid starttime»: si el PID fue reciclado por
#     un proceso ajeno, el starttime ya no coincide y NO se toca;
#   · jamás se mata por puerto: quien tenga 3010/3020 sin ser nuestro queda
#     intacto.
# El propósito y los mensajes del script son los mismos de siempre.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"

PID_DIR="$DIR/.dev-pids"
PID_API="$PID_DIR/api.pid"
PID_WEB="$PID_DIR/web.pid"

# starttime del proceso: tokens desde el estado (campo 3) tras el último ') ',
# de modo que el nombre entre paréntesis (que puede contener espacios) no
# desalinea el conteo. starttime es el token 20 = campo 22 de /proc/<pid>/stat.
proc_starttime() {
  [ -r "/proc/$1/stat" ] || return 1
  sed 's/.*) //' "/proc/$1/stat" | awk '{print $20}'
}

# Detiene SOLO el proceso que start-dev.sh arrancó y que sigue registrado en su
# pidfile («pid starttime»). El starttime es la identidad de la INSTANCIA: si el
# PID fue reciclado por un proceso ajeno, el starttime ya no coincide y NO se
# toca. Es la MISMA función (forma, mensajes y semántica) de start-dev.sh.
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

echo "[FUSE Control App] Deteniendo servidores en puertos 3010 y 3020..."
detener_previo "$PID_API" "Backend API"
detener_previo "$PID_WEB" "Frontend Web"
echo "Servidores detenidos. (PostgreSQL en Docker en puerto 5439 sigue disponible)."
