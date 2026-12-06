#!/usr/bin/env bash
echo "[FUSE Control App] Deteniendo servidores en puertos 3010 y 3020..."
fuser -k 3010/tcp 2>/dev/null || true
fuser -k 3020/tcp 2>/dev/null || true
echo "Servidores detenidos. (PostgreSQL en Docker en puerto 5439 sigue disponible)."
