#!/usr/bin/env bash
# Despliegue completo desde tu PC: compila, verifica, sube, despliega, limpia y prueba.
#
#   ./deploy/release.sh                 # api + web (cambio normal)
#   ./deploy/release.sh --web-only      # solo web (~100 MB; re-etiqueta api/tools actuales en el VPS)
#   ./deploy/release.sh --with-tools    # api + web + tools (cuando cambió prisma/schema.prisma)
#   ./deploy/release.sh --allow-live    # pasa --allow-live a deploy.sh (solo fuera de fase shadow)
#
# Requisitos: docker en tu PC y alias SSH `fuse-prod` funcionando.
set -euo pipefail

cd "$(dirname "$0")/.."
REPO="$(pwd)"

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "FALLO: ejecuta este script desde el repositorio (no en el servidor)." >&2
  exit 1
fi

REMOTE="${REMOTE:-fuse-prod}"
WEB_ONLY=0
WITH_TOOLS=0
ALLOW_LIVE=0

for arg in "$@"; do
  case "$arg" in
    --web-only)   WEB_ONLY=1 ;;
    --with-tools) WITH_TOOLS=1 ;;
    --allow-live) ALLOW_LIVE=1 ;;
    -h|--help)
      sed -n '2,9p' "$0" | sed 's/^# \?//'
      exit 0
      ;;
    *) echo "opción desconocida: $arg" >&2; exit 2 ;;
  esac
done

if [[ "$WEB_ONLY" -eq 1 && "$WITH_TOOLS" -eq 1 ]]; then
  echo "FALLO: --web-only no se puede combinar con --with-tools." >&2
  exit 2
fi

SHA="$(git rev-parse --short=12 HEAD)"
echo "repo:   $REPO"
echo "commit: $SHA"
echo "modo:   $([[ "$WEB_ONLY" -eq 1 ]] && echo web-only || echo full)$([[ "$WITH_TOOLS" -eq 1 ]] && echo ' + tools' || true)"

if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
  echo
  echo "AVISO: hay cambios sin commitear. La imagen NO corresponderá al SHA $SHA."
  read -r -p "Escribe SI para continuar igual: " ok
  [[ "$ok" == "SI" ]] || { echo "cancelado"; exit 1; }
fi

# --- 1. Verificar conectividad y estado actual del VPS -----------------------
echo
echo "== 1/6 verificando acceso SSH a $REMOTE"
REMOTE_CUR="$(ssh "$REMOTE" 'cat /opt/fuse-control/.current-tag 2>/dev/null || true')"
echo "   tag actual en VPS: ${REMOTE_CUR:-<ninguno>}"

if [[ "$WEB_ONLY" -eq 1 ]]; then
  [[ -n "$REMOTE_CUR" ]] || { echo "FALLO: no hay .current-tag en el VPS para reutilizar api." >&2; exit 1; }
  ssh "$REMOTE" "sudo docker image inspect 'fuse-control-api:$REMOTE_CUR' >/dev/null 2>&1" \
    || { echo "FALLO: no existe fuse-control-api:$REMOTE_CUR en el VPS." >&2; exit 1; }
fi

# --- 0. Backup pre-deploy (obligatorio: sin respaldo no se despliega) --------
echo
echo "== 0/6 backup pre-deploy de la BD en $REMOTE"
scp deploy/backup.sh "$REMOTE:/tmp/backup.sh" \
  || { echo "FALLO: no se pudo enviar backup.sh al VPS. Deploy ABORTADO." >&2; exit 1; }
ssh "$REMOTE" 'sudo install -m 750 /tmp/backup.sh /opt/fuse-control/backup.sh && rm -f /tmp/backup.sh' \
  || { echo "FALLO: no se pudo instalar backup.sh en el VPS. Deploy ABORTADO." >&2; exit 1; }
if ! ssh "$REMOTE" "sudo /opt/fuse-control/backup.sh --label $SHA"; then
  echo "FALLO: el respaldo pre-deploy NO se completó. Deploy ABORTADO (no se subió nada)." >&2
  exit 1
fi
echo "   -> respaldo pre-deploy-$SHA listo (serie pre-deploy-*, se conservan las 3 más recientes)"

# --- 2. Construir imágenes en tu PC ------------------------------------------
echo
echo "== 2/6 construyendo imágenes ($SHA)"
IMAGES=()

if [[ "$WEB_ONLY" -eq 0 ]]; then
  echo "   -> fuse-control-api:$SHA"
  docker build --platform linux/amd64 -f Dockerfile.api -t "fuse-control-api:$SHA" .
  IMAGES+=("fuse-control-api:$SHA")
fi

echo "   -> fuse-control-web:$SHA"
docker build --platform linux/amd64 \
  --build-arg INTERNAL_API_URL=http://fuse-control-api:3001 \
  -f Dockerfile.web -t "fuse-control-web:$SHA" .
IMAGES+=("fuse-control-web:$SHA")

if [[ "$WITH_TOOLS" -eq 1 ]]; then
  echo "   -> fuse-control-tools:$SHA"
  docker build --platform linux/amd64 -f Dockerfile.api --target builder -t "fuse-control-tools:$SHA" .
  IMAGES+=("fuse-control-tools:$SHA")
fi

# Freno de seguridad: comprobar antes de subir que el proxy /api de Next.js apunta a fuse-control-api:3001
echo "   -> verificando routes-manifest.json en fuse-control-web:$SHA"
docker run --rm --entrypoint node "fuse-control-web:$SHA" -e '
  const m = require("./apps/web/.next/routes-manifest.json");
  const all = [...(m.rewrites?.beforeFiles || []), ...(m.rewrites?.afterFiles || []), ...(m.rewrites?.fallback || [])];
  const api = all.find((r) => r.source === "/api/:path*");
  if (!api || !String(api.destination).startsWith("http://fuse-control-api:3001")) {
    console.error("FALLO: rewrite /api apunta a:", api?.destination || "<ausente>");
    process.exit(1);
  }
  console.log("   OK rewrite:", api.source, "->", api.destination);
'

# --- 3. Subir imágenes al VPS ------------------------------------------------
SIZE_MB="$(docker image inspect -f '{{.Size}}' "${IMAGES[@]}" 2>/dev/null | awk '{s+=$1} END {printf "%.0f MB", s/1048576}')"
echo
echo "== 3/6 enviando a $REMOTE ($SIZE_MB sin comprimir)"
docker save "${IMAGES[@]}" | gzip -1 | ssh "$REMOTE" 'gunzip | sudo docker load'

if [[ "$WEB_ONLY" -eq 1 && "$REMOTE_CUR" != "$SHA" ]]; then
  echo "   -> re-etiquetando api (y tools si existe) de $REMOTE_CUR -> $SHA en el VPS"
  ssh "$REMOTE" "sudo docker tag 'fuse-control-api:$REMOTE_CUR' 'fuse-control-api:$SHA' && (sudo docker image inspect 'fuse-control-tools:$REMOTE_CUR' >/dev/null 2>&1 && sudo docker tag 'fuse-control-tools:$REMOTE_CUR' 'fuse-control-tools:$SHA' || true)"
fi

# --- 4. Desplegar en el VPS (con rollback automático) ------------------------
DEPLOY_FLAGS=""
[[ "$WITH_TOOLS" -eq 1 ]] && DEPLOY_FLAGS+=" --with-tools"
[[ "$ALLOW_LIVE" -eq 1 ]] && DEPLOY_FLAGS+=" --allow-live"

echo
echo "== 4/6 desplegando $SHA en el VPS"
ssh "$REMOTE" "cd /opt/fuse-control && sudo ./deploy.sh '$SHA'$DEPLOY_FLAGS"

# --- 5. Limpiar imágenes viejas de fuse-control ------------------------------
echo
echo "== 5/6 limpiando imágenes viejas en el VPS"
if ! ssh "$REMOTE" 'test -x /opt/fuse-control/prune-images.sh'; then
  scp deploy/prune-images.sh "$REMOTE:/tmp/prune-images.sh"
  ssh "$REMOTE" 'sudo install -m 755 /tmp/prune-images.sh /opt/fuse-control/prune-images.sh && rm -f /tmp/prune-images.sh'
fi
ssh "$REMOTE" 'cd /opt/fuse-control && sudo ./prune-images.sh'

# --- 6. Smoke test end-to-end en el VPS --------------------------------------
echo
echo "== 6/6 smoke test end-to-end en el VPS"
ssh "$REMOTE" <<'EOF'
set -euo pipefail
sudo docker exec fuse-control-web node -e '
(async () => {
  const checks = [
    ["/sign-in", [200]],
    ["/overview", [200]],
    ["/api/health", [200]],
    ["/api/auth/me", [401]],
  ];
  let failed = 0;
  for (const [path, ok] of checks) {
    const res = await fetch("http://127.0.0.1:3000" + path, { redirect: "manual" });
    const pass = ok.includes(res.status);
    console.log((pass ? "  OK  " : "  ERR "), res.status, path);
    if (!pass) failed++;
  }
  if (failed > 0) process.exit(1);
})();
'
echo "  Imágenes fuse-control en el VPS:"
sudo docker images --format '    {{.Repository}}:{{.Tag}}' | grep fuse-control | sort
EOF

echo
echo "== RELEASE $SHA COMPLETADO Y VERIFICADO"
