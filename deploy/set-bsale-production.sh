#!/usr/bin/env bash
# Pasa el entorno de la API a la instancia de BSale de PRODUCCIÓN.
#
#   BSALE_PROD_TOKEN=... BSALE_PROD_INSTANCE_NAME="..." \
#     ./deploy/set-bsale-production.sh --env-file=RUTA --apply
#
# Por defecto hace un DRY-RUN: dice qué claves cambiaría, sin tocar nada y sin
# imprimir el token. El token se pasa por variable de entorno (nunca por argv:
# un argumento queda en el historial del shell) y nunca se versiona: vive en el
# archivo de entorno del servidor o del DEV, con permisos 600.
#
# Variables de entrada:
#   BSALE_PROD_TOKEN           (obligatorio con --apply) token de producción
#   BSALE_PROD_INSTANCE_NAME   (obligatorio con --apply) nombre de la instancia
#   BSALE_PROD_CPN             (opcional) código postal de la oficina real
set -euo pipefail

TARGET=""
APPLY=0
for arg in "$@"; do
  case "$arg" in
    --env-file=*) TARGET="${arg#*=}" ;;
    --apply) APPLY=1 ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) echo "uso: $0 --env-file=RUTA [--apply]" >&2; exit 2 ;;
  esac
done

[ -n "$TARGET" ] || { echo "Falta --env-file=RUTA" >&2; exit 2; }
[ -f "$TARGET" ] || { echo "No existe el archivo: $TARGET" >&2; exit 2; }

if [ "$APPLY" -eq 1 ]; then
  [ -n "${BSALE_PROD_TOKEN:-}" ] || {
    echo "Falta BSALE_PROD_TOKEN (pásalo por variable de entorno, no por argv)." >&2; exit 2; }
  [ -n "${BSALE_PROD_INSTANCE_NAME:-}" ] || {
    echo "Falta BSALE_PROD_INSTANCE_NAME (nombre exacto de la instancia real)." >&2; exit 2; }
fi

export BSALE_PROD_TOKEN BSALE_PROD_INSTANCE_NAME BSALE_PROD_CPN
python3 - "$TARGET" "$APPLY" <<'PY'
import os, shutil, stat, sys, time

target, apply_mode = sys.argv[1], sys.argv[2] == "1"
token = os.environ.get("BSALE_PROD_TOKEN", "")
instance = os.environ.get("BSALE_PROD_INSTANCE_NAME", "")
cpn = os.environ.get("BSALE_PROD_CPN", "")

# Valores de producción. Los IDs no son secretos; el token sí, y nunca se imprime.
CAMBIOS = {
    "BSALE_ACCESS_TOKEN": token,
    "BSALE_OFFICE_ID": "3",
    "BSALE_CREDENTIAL_STATUS": "CONNECTED_PRODUCTION",
    "BSALE_EXPECTED_INSTANCE_NAME": instance,
    "BSALE_EXPECTED_CPN": cpn,
    "BSALE_COUNTRY": "PE",
}
SECRETAS = {"BSALE_ACCESS_TOKEN"}
# Se pueden quedar vacías a propósito: el backend las resuelve por nombre.
PERMITIDAS_VACIAS = {"BSALE_DOC_TYPE_RECOJO", "BSALE_DOC_TYPE_ENVIO", "BSALE_TAX_ID"}

with open(target, encoding="utf-8") as fh:
    lineas = fh.read().split("\n")

vistas = set()
salida = []
for linea in lineas:
    clave = linea.split("=", 1)[0] if "=" in linea and not linea.startswith("#") else None
    if clave in CAMBIOS:
        valor = CAMBIOS[clave]
        if clave in SECRETAS:
            if valor:
                # El valor real se escribe SOLO dentro del archivo (permisos
                # 600, fuera de git). Nunca se imprime en la consola.
                salida.append(f"{clave}={valor}")
            else:
                salida.append(linea)  # dry-run sin token: no se toca
        else:
            if valor:
                salida.append(f"{clave}={valor}")
            else:
                salida.append(linea)  # sin dato opcional: se deja como estaba
        vistas.add(clave)
    else:
        salida.append(linea)

faltantes = [c for c in CAMBIOS if c not in vistas and CAMBIOS[c]]
if faltantes and apply_mode:
    salida.append("")
    salida.append("# --- BSale (agregado por set-bsale-production.sh) ---")
    for clave in faltantes:
        salida.append(f"{clave}={CAMBIOS[clave]}")
        vistas.add(clave)
    print("Claves agregadas:", ", ".join(faltantes))
elif faltantes:
    print("AVISO: el archivo no las declara (se agregarían al aplicar):", ", ".join(faltantes))

if not apply_mode:
    print("DRY-RUN: se cambiarían estas claves en", target)
    for clave in CAMBIOS:
        if clave in SECRETAS:
            print(f"  {clave}: <secreto: {len(token)} chars>")
        elif clave in vistas:
            print(f"  {clave}: {CAMBIOS[clave] or '(sin cambio)'}")
        else:
            print(f"  {clave}: (se agregaría)")
    print("No se escribió nada. Repite con --apply para aplicarlo.")
    sys.exit(0)

# Aplicar: copia de respaldo + escritura + permisos 600.
respaldo = f"{target}.bak-{time.strftime('%Y%m%d-%H%M%S')}"
shutil.copy2(target, respaldo)
with open(target, "w", encoding="utf-8") as fh:
    fh.write("\n".join(salida))
os.chmod(target, stat.S_IRUSR | stat.S_IWUSR)

# Validación: ninguna clave BSALE queda en CAMBIAR salvo las permitidas.
problemas = []
for linea in salida:
    if "=" not in linea or linea.startswith("#"):
        continue
    clave, _, valor = linea.partition("=")
    if not clave.startswith("BSALE_"):
        continue
    if clave in PERMITIDAS_VACIAS:
        continue
    if valor.strip() in ("", "CAMBIAR"):
        problemas.append(clave)

print("Aplicado en", target)
print("Respaldo:", respaldo)
print("Permisos: 600")
if problemas:
    print("REVISAR: siguen sin valor:", ", ".join(problemas))
    sys.exit(1)
print("Todas las variables BSale quedan con valor (salvo las que se resuelven por nombre).")
PY
