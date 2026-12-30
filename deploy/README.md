# Despliegue en el servidor compartido `fuse-ops-prod-01`

Este directorio es la fuente de verdad del despliegue de **FUSE Control App** en
el droplet compartido. No reemplaza a `docker-compose.prod.yml` (que describe un
droplet dedicado y vacío); describe la realidad de este servidor, donde 13
contenedores de otras áreas comparten Caddy, CPU y memoria.

## Por qué no se compila en el servidor

`fuse-ops-prod-01` tiene 2 vCPU, 3.9 GB de RAM, ~1.4 GB ya usados y **cero
swap**. Un build de este monorepo (pnpm install + Nest + Next) puede activar el
OOM killer y matar Caddy u otro servicio. Las imágenes se construyen en la
laptop y se envían ya etiquetadas con el SHA del commit.

## Por qué la base de datos está separada

Será la base principal y absorberá lo que hoy corre en los otros VPS. Si viviera
dentro del compose de la app, un `down` de la app se la llevaría. Vive en su
propio proyecto compose (`fuse-control-db`), con volumen con nombre y red
propia, y la app se conecta por `fuse-control-db-net`.

## Estructura

```
/opt/fuse-control/
├── compose.yml              # app: api + web (+ tools a mano)
├── db.compose.yml           # base: postgres 17, volumen propio
├── .env                     # TÚ lo creas desde .env.example (nunca en git)
├── .env.example             # plantilla
├── db-up.sh                 # levanta/reconcilia la base
├── backup.sh                # pg_dump + verificación + retención 14 días
├── backup-offsite.sh        # copia los *.dump a un destino externo (rclone/rsync+ssh) + verificación sha256
├── deploy.sh                # despliegue con rollback automático
├── prune-images.sh          # limpieza segura de imágenes viejas de fuse-control
├── release.sh               # (en la laptop) build + verificación + envío + deploy + prune + smoke test
├── build-and-ship.sh        # (se ejecuta en la laptop, no aquí)
├── Caddyfile.fuse-control   # bloque de Caddy, NO aplicado
├── .current-tag             # SHA desplegado
└── .previous-tag            # SHA al que se revierte
```

## Redes

| Red | Quién | Para qué |
|---|---|---|
| `fuse-control-db-net` | postgres + api + tools | única vía a la base |
| `fuse-control_internal` | api + web | el panel llama a la API |
| `fuse-ops_proxy` (externa) | web + Caddy | único punto de entrada |

**Ningún puerto se publica.** La API no es alcanzable desde internet ni desde el
host. El alias en `fuse-ops_proxy` es `fuse-control-web`, nunca `web`: ese
nombre ya existe en esa red y repetirlo haría que Caddy reparta tráfico entre el
sitio actual y el nuevo.

## Fase 0 — preparación (sin tocar nada encendido)

```bash
# En la laptop, desde la raíz del repo:
./deploy/build-and-ship.sh          # construye y envía api + web

# En el servidor:
cd /opt/fuse-control
cp .env.example .env && chmod 600 .env
$EDITOR .env                        # completar los [BLOQUEANTE]
```

## Fase 1 — base de datos

```bash
cd /opt/fuse-control && ./db-up.sh
```

Instalar el respaldo diario (una vez, como root):

```bash
sudo install -m 750 /opt/fuse-control/backup.sh /opt/fuse-control/backup.sh
sudo tee /etc/cron.d/fuse-control-backup >/dev/null <<'EOF'
15 2 * * * root /opt/fuse-control/backup.sh >> /var/log/fuse-control-backup.log 2>&1
EOF
sudo /opt/fuse-control/backup.sh      # probarlo en el momento, no esperar a mañana
```

Un respaldo que no se ha restaurado no es un respaldo. La prueba está en el
encabezado de `backup.sh`.

### Respaldo offsite (fuera del VPS) — R2.34

`backup.sh` escribe en `/var/backups/fuse-control`, **en el mismo VPS que la
base**: un fallo de disco se llevaría la base y los respaldos juntos.
`backup-offsite.sh` corre DESPUÉS de `backup.sh` y sincroniza los `*.dump` a un
destino externo, verificando cada archivo por sha256 antes de darlo por bueno.

```bash
# En el servidor, después de cada backup.sh:
OFFSITE_TARGET='b2:fuse-control-backups' ./backup-offsite.sh              # rclone
OFFSITE_TARGET='respaldos@backup-host:/fuse-control' ./backup-offsite.sh  # rsync por SSH
```

- `OFFSITE_TARGET` es **obligatorio**: sin él el script se niega a correr
  (exit 2) y no copia nada.
- **No lleva credenciales**: el acceso se configura UNA vez a mano —
  `rclone config` para el remote, o una clave SSH para rsync/ssh. Nunca pegue
  contraseñas en `OFFSITE_TARGET` ni en la línea de cron.
- El modo se deduce del destino (`usuario@host:ruta` → rsync+ssh; cualquier
  otra forma → rclone) o se fuerza con `OFFSITE_MODE=rclone|rsync`.
- **Verificación**: recomputa el sha256 de cada archivo ya copiado; si uno no
  coincide sale con código 1 y el log dice cuál falló.
- La ruta rsync remota debe existir (el script agrega la `/` final); los dumps
  locales los retiene `backup.sh`, este script no borra nada local.

Instalación + cron (una vez, como root), 15 minutos después del respaldo
diario de las 02:15:

```bash
sudo install -m 750 backup-offsite.sh /opt/fuse-control/backup-offsite.sh
sudo tee /etc/cron.d/fuse-control-backup-offsite >/dev/null <<'EOF'
30 2 * * * root OFFSITE_TARGET='b2:fuse-control-backups' /opt/fuse-control/backup-offsite.sh >> /var/log/fuse-control-backup-offsite.log 2>&1
EOF
# Probarlo en el momento, no esperar a mañana:
sudo OFFSITE_TARGET='b2:fuse-control-backups' /opt/fuse-control/backup-offsite.sh
```

El remote de rclone o la clave SSH se dejan listos a mano; el cron solo lleva
la ruta del destino, nunca secretos. La prueba de restauración sigue siendo
obligatoria: restaure desde el destino **offsite**, no solo desde el local.

## Fase 2 — aplicación en modo ingesta

```bash
cd /opt/fuse-control
./deploy.sh <sha> --with-tools      # primera vez: crea esquema y siembra catálogo
./deploy.sh <sha>                   # siguientes: solo api + web
```

`deploy.sh` se niega a desplegar si `EXECUTION_MODE` no es `shadow`, si
`EMISSION_CRON=on` o si `SHOPIFY_INVENTORY_WRITES_ENABLED=true`. Esos son los
frenos de la fase de ingesta; saltarlos exige `--allow-live` a propósito.

Cada ciclo del cron de stock (cada 5 minutos) deja su rastro en
`inventory_snapshots`, **también en shadow**: ahí queda qué se evaluó y cuánto
había publicado Shopify antes de decidir. La línea base del delta se lee de
Shopify en cada ciclo, no de esa tabla; si esa lectura falla, el ciclo aborta
sin escribir nada en lugar de asumir cero.

Shopify identifica una variante (`ProductVariant`) con un id **distinto** del
artículo de inventario (`InventoryItem`); el stock se lee y se escribe por el
segundo. Por eso `VariantMapping.shopifyInventoryItemId` es obligatorio para
sincronizar: si falta en algún mapeo, el ciclo falla con
`MAPPING_WITHOUT_INVENTORY_ITEM_ID` en vez de medir contra cero. Los mapeos
existentes se completan una sola vez, en el contenedor api (el contenedor
`tools` no tiene salida a internet):

```bash
ssh fuse-prod 'sudo docker exec -i -e DRY_RUN=1 fuse-control-api node -' \
  < deploy/backfill-inventory-item-ids.js   # ver qué haría
ssh fuse-prod 'sudo docker exec -i fuse-control-api node -' \
  < deploy/backfill-inventory-item-ids.js   # aplicar
```

```bash
sudo docker exec fuse-control-db psql -U fuse_control -d fuse_control_db \
  -c 'select count(*), max("lastSyncedAt") from inventory_snapshots;'
sudo docker exec fuse-control-db psql -U fuse_control -d fuse_control_db \
  -c 'select count(*) filter (where "shopifyInventoryItemId" is null) as sin_item, count(*) from variant_mappings;'
```

Comprobación sin exponer nada:

```bash
sudo docker exec fuse-control-api node -e \
  "fetch('http://127.0.0.1:3001/api/health').then(async r=>console.log(r.status, await r.text()))"
```

## Fase 3 — publicar (requiere tu acción en Cloudflare)

1. En Cloudflare, registro A de `fusecontrolapp.fuseops.app` →
   `<VPS_IP>`, **DNS only** (nube gris). Hoy apunta a otro origen y
   devuelve 502.
2. Insertar `Caddyfile.fuse-control` en `/opt/fuse-ops/Caddyfile`.
3. `caddy validate` y **solo si pasa**, `caddy reload`.
4. `curl -I https://fusecontrolapp.fuseops.app`.

## Credenciales de BSale — DEV vs producción

| | DEV (instancia DEMO) | Servidor (producción) |
|---|---|---|
| `BSALE_OFFICE_ID` | 1 | 3 |
| Instancia | `DEMO BSALE API PE` | `FUSE APPAREL S.A.C.` |
| `BSALE_EXPECTED_CPN` | 18618 | 101018 |
| `BSALE_ACCESS_TOKEN` | token DEMO | token de producción (ya emitido) |

La identidad se verifica en vivo, no con etiquetas (el backend no las lee):
`https://credential.bsale.io/v1/instances/basic/<token>.json`.

El **access token de producción ya existe**; por eso `env.example` lleva los
IDs reales (oficina 3, vendedor 8, lista de precios 4, tipo de pago 14) y no
`CAMBIAR`. El token en sí nunca se versiona: va en `/opt/fuse-control/.env`
(chmod 600) y `deploy.sh` lo valida antes de levantar nada.

**Pendiente de contraste:** el entorno del DEV (el `.env` de la API en la
laptop) sigue apuntando a la instancia DEMO. Para emitir contra producción hay
que reemplazar ahí `BSALE_ACCESS_TOKEN` por el de producción, poner
`BSALE_OFFICE_ID=3` y `BSALE_EXPECTED_INSTANCE_NAME` con el nombre exacto de
la instancia real. En BSale solo quedan en `CAMBIAR` el token, los tipos de
documento (se resuelven por nombre) y el tax id.

## Generar el entorno de produccion (`.env.prod`)

```bash
# Genera el archivo de entorno de produccion heredando los secretos que ya tienes
node deploy/prepare-env-prod.mjs --out=.env.prod --from-env=.env

# Valida el archivo generado (solo nombres de clave, nunca valores)
node deploy/prepare-env-prod.mjs --check=.env.prod
```

- El archivo generado queda con permisos `600` y **no se versiona** (esta en `.gitignore`).
- Lo que no se puede completar queda como `CAMBIAR_<CLAVE>` y el generador lo lista.
- El generador nunca imprime valores: solo claves, conteos y reglas de validacion.
- En el servidor, ese archivo se copia como `/opt/fuse-control/.env` (el compose lee el
  `.env` de su propio directorio).
- Valores ya verificados contra la API real: `BSALE_API_BASE=https://api.bsale.io/v1`,
  `BSALE_OFFICE_ID=3` (LIMA NORTE), `FUSE_SENDER_*` con la razon social, el RUC y el
  telefono de contacto, `FRONTEND_URL=https://fusecontrolapp.fuseops.app`.

## Couriers en produccion (Olva y Shalom)

Cada courier tiene su via propia, ya decidida. No hay rutas provisionales ni
atajos por logica de codigo.

### Olva — el envío usa el remitente real (razon social, RUC y telefono)

- El remitente de cada envío sale SIEMPRE de `FUSE_SENDER_NAME`,
  `FUSE_SENDER_DOCUMENT` (RUC) y `FUSE_SENDER_PHONE`. Sin esas tres el
  backend falla cerrado (`FUSE_SENDER_CONFIG_MISSING`) y no llama a la
  courier: no se inventa ni un nombre ni un RUC de relleno. El portal valida el
  RUC del remitente en cada registro (`GET /v1/person/ruc/{ruc}?role=sender`).
- `OLVA_REGISTRY_CLIENT_ID` / `OLVA_REGISTRY_CLIENT_SECRET` son **opcionales**:
  FUSE no tiene credenciales de convenio. Si no se configuran, la sesión del
  portal de Olva se obtiene con la identidad publica del propio portal (la
  misma que usa el navegador) y el backend lo avisa por log. Si algun dia
  llegaran credenciales propias, se usan en su lugar.

### Shalom — la sesion se captura con Playwright

- El login directo contra `pro.shalom.pe` exige reCAPTCHA y **no se usa**
  (decision 2026-11-24: no se contrata solver). El backend tiene esa via
  fuera de servicio: al detectar el 422 de reCAPTCHA deja de golpear el
  portal, lo explica en el log y no reintenta en cada llamada.
- Via soportada: la sesion se **captura con Playwright** sobre un Chromium real
  de `pro.shalom.pe` (el site key del reCAPTCHA v3 no acepta otros dominios),
  hace el login con `SHALOM_EMAIL` / `SHALOM_PASSWORD` y devuelve las
  cookies. La sesion queda persistida y se reaplica sola en cada arranque.
- **La captura automatica (sin ventana) la rechaza el reCAPTCHA de
  Shalom**: el script `apps/web/scripts/shalom-session-capture.mjs` viaja en la
  imagen del backend (Chromium y Playwright incluidos:
  `node:22-bookworm-slim` + `npx playwright install --with-deps chromium`) y
  el compose declara `SHALOM_CAPTURE_SCRIPT=/app/scripts/shalom-session-capture.mjs`
  y `SHALOM_CAPTURE_NO_SANDBOX=1` (Chromium no levanta su sandbox en el
  contenedor), pero el portal responde **«Verificacion de seguridad fallida»**
  tanto desde el VPS (IP de datacenter) como desde el headless local: el
  reCAPTCHA v3 evalua la sesion del navegador, no solo la IP. El codigo
  se conserva y el endpoint `POST /api/shipping/couriers/shalom-session/capture`
  existe, pero **no se espera que funcione**: cuando falla, la respuesta
  explica las dos vias que si funcionan.
- **Via 1 (recomendada) — la extension `shalom-bridge`, un clic**: el
  operador ya esta logged en `pro.shalom.pe` en su navegador; la extension
  lee esa sesion y la envia al FUSE (local o VPS) por
  `POST /api/shipping/couriers/shalom-session`. La extension **detecta sola
  en que FUSE** esta el usuario (por la cookie `fuse_session` del panel), asi
  que en el VPS no hay nada que configurar. Para que el API acepte el origin
  de la extension, el compose declara `FUSE_EXTENSION_ORIGINS` (vacio =
  cualquier extension; la barrera real es el JWT del operador).
- **Via 2 — captura con ventana en tu equipo y subida al FUSE**:
  `HEADED=1 node apps/web/scripts/shalom-session-capture.mjs` desde
  `apps/web` (con `SHALOM_EMAIL` / `SHALOM_PASSWORD` en el entorno) abre el
  portal y una persona completa el login; con `SHALOM_SHARE_URL` (y
  opcionalmente `SHALOM_SHARE_TOKEN`) la sesion se **sube sola** al FUSE
  indicado y no sale por la salida del proceso. Es la via para un VPS
  cuando no se quiere instalar la extension.
- Respaldo: alta manual de la guia (`register-guide`).
- `CAPTCHA_SOLVER_API_KEY` se declara **vacia** a proposito: nadie lo va a
  contratar. `SHALOM_API_KEY` (ruta corporativa `POST /instances`) queda
  vacia por la misma decision.

## Validación oficial de DNI (RENIEC vía APIsPERU)

Un pedido cuyo cliente **todavía no existe en BSale** no se emite a ciegas: el
API valida el DNI contra el registro oficial y solo crea el cliente y el
comprobante si el DNI existe ahí.

- `DNI_LOOKUP_API_URL`: plantilla de URL con `{dni}` y, opcionalmente,
  `{token}`. **Vacía = validación apagada**: todo cliente nuevo cae en
  `REVIEW_REQUIRED` (comportamiento anterior).
- `DNI_LOOKUP_API_TOKEN`: token del proveedor. APIsPERU lo exige en el query
  string, por eso la URL debe llevar `?token={token}`; el adapter lo envía
  además como `Authorization: Bearer`.

Ejemplo (APISPERU: 1000 consultas/mes en el plan gratuito):

```
DNI_LOOKUP_API_URL=https://dniruc.apisperu.com/api/v1/dni/{dni}?token={token}
DNI_LOOKUP_API_TOKEN=tu-token-apisperu
```

Comportamiento:

| Resultado del registro | Qué hace el API |
| --- | --- |
| El DNI existe | Crea el cliente en BSale con el nombre oficial y emite el comprobante. |
| El DNI no existe (404/400/422) | El pedido queda en `REVIEW_REQUIRED` (menor de edad o DNI inexistente). |
| Error del proveedor (5xx, token inválido) | No emite y **no** cachea: se puede reintentar. |

El veredicto se cachea por DNI en la tabla `dni_validation_cache` (DDL de
arranque, add-only), así que un DNI ya consultado no vuelve a gastar cuota
mientras el pedido no cambie de documento. Si el dato se corrige a mano en
FUSE Control (`POST /api/v1/sales/orders/:id/update-customer-and-emit`), la
emisión ignora el verificador y registra la validación manual.

## Rollback

Automático, dentro de `deploy.sh`: si el healthcheck falla, vuelve al
`.current-tag` anterior. Manual:

```bash
cd /opt/fuse-control
./deploy.sh "$(cat .previous-tag)"
```

La base de datos nunca entra en el rollback: no se borra ni se recrea.

## Pendientes conocidos

- `SHOPIFY_ADMIN_TOKEN` no está en el `.env` local. Hay que obtenerlo del panel
  de la app de Shopify. Sin él, el compose no arranca (a propósito).
- El catálogo Shalom exige un primer ingreso con verificación humana
  (`SHALOM_EMAIL` / `SHALOM_PASSWORD`).
- La app **no** puede correr en `live` mientras la laptop ASUS siga
  sincronizando: un solo escritor activo.
- Caddy tiene conectadas a mano cuatro redes `*_edge` que no están declaradas
  en `/opt/fuse-ops/compose.yaml`. Si algún día se recrea el contenedor de
  Caddy, esos sitios quedan sin ruta. No se toca en este despliegue; queda
  anotado.
