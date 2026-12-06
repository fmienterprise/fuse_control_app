# FUSE Control App — Runbook de Despliegue y Cutover Supervisado
### Protocolo de Traspaso Seguro: Laptop ASUS (Windows) → Servidor VPS 24/7 (Linux)

> **Guía completa de paso a producción:** [`DEPLOYMENT_PRODUCTION.md`](DEPLOYMENT_PRODUCTION.md)
> (qué accesos conseguir, cómo preparar el droplet de DigitalOcean, tabla de
> variables, despliegue en solo lectura, corte, verificación y operación 24/7).
> Este runbook es el protocolo del corte; la guía es el recorrido completo.

| Metadato | Valor |
|---|---|
| Responsable de Ejecución | Farid (FMI Enterprise) |
| Aprobador de Negocio | Samir (Dirección FUSE) |
| Ventana de Corte (Cutover) | 15 minutos (Horario recomendado: 08:00 AM o 22:00 PM de bajo tráfico) |
| Regla Innegociable | **UN SOLO ESCRITOR ACTIVO.** Prohibido encender el servidor en modo `live` mientras la laptop ASUS siga corriendo. |

---

## 1. Requisitos Previos en el Servidor VPS

1. **Infraestructura:** Servidor Linux (Ubuntu 22.04 LTS o 24.04 LTS) con Docker y Docker Compose instalados.
2. **DNS y SSL:** Subdominio propio de FUSE (ej. `sync.fuseapprl.com` o `api.fuseapprl.com`) apuntando a la IP pública del VPS con Nginx o Caddy gestionando el certificado SSL (Let's Encrypt).
3. **Credenciales en Servidor:** Copiar los valores del archivo de plantilla de entorno y fijar:
   - `SHOPIFY_ADMIN_TOKEN` y `SHOPIFY_WEBHOOK_SECRET`
   - `BSALE_ACCESS_TOKEN`
   - `FUSE_SENDER_NAME="FUSE APPAREL S.A.C."`, `FUSE_SENDER_DOCUMENT="20611213388"` (RUC) y `FUSE_SENDER_PHONE="920593947"` — **bloqueante**: sin ellos no se emite ninguna guía (`FUSE_SENDER_CONFIG_MISSING`) y no se rellenan con datos inventados
   - `EXECUTION_MODE="shadow"` (inicialmente en modo lectura)
   - `NODE_ENV="production"` (obligatorio: sin esta variable el webhook exige firma en todos los entornos, por seguridad)

> El inventario completo de variables con valor por defecto en el código
> (y cuáles deben quedar explícitas en el servidor) está en
> [`apps/api/docs/valores-por-defecto.md`](apps/api/docs/valores-por-defecto.md).
> No hay que deducirlo leyendo el código: está todo revisado y clasificado ahí.

---

## 2. Paso 1 — Despliegue en Modo Shadow (Pre-Cutover)

Antes de tocar la laptop ASUS, el servidor se levanta en **Modo SHADOW (Solo Lectura)** para auditar la conexión con BSale y Shopify sin emitir ventas ni tocar stock:

```bash
# 1. Clonar el repositorio y levantar servicios
cd /opt/fuse_app_web
docker compose -f docker-compose.prod.yml up -d

# 2. Crear el esquema y sembrar las 214 equivalencias
docker compose -f docker-compose.prod.yml --profile tools run --rm migrate

# 3. Correr el diagnóstico en modo Shadow (opcional, informativo)
docker compose -f docker-compose.prod.yml --profile tools run --rm migrate \
  pnpm --filter @fuse/api exec ts-node --compiler-options '{"module":"CommonJS"}' \
  ../../scripts/run-shadow-verification.ts
```

**Criterio de salida del Paso 1 (esto sí se mide):**

1. Los dos frenos están puestos y se verifican en la configuración del servidor:
   `EXECUTION_MODE=shadow` y `SHOPIFY_INVENTORY_WRITES_ENABLED=false`.
2. Después de un ciclo completo del cron (cada 5 minutos), el log del backend
   dice **"0 deltas enviados"**:
   ```bash
   docker compose -f docker-compose.prod.yml logs api | grep -i "deltas enviados"
   ```
   Ese número lo escribe el propio cron con el conteo real. Si aparece
   cualquier cantidad distinta de cero, se detiene el despliegue y se revisa.
3. Las cantidades publicadas en la tienda **no cambian** entre el antes y el
   después (se comparan por lectura).
4. `EMISSION_CRON` sigue apagado: el backend no emite documentos y los envíos
   no se registran en Olva ni Shalom.

> El diagnóstico del paso 3 **solo calcula**: usa el último snapshot guardado
> en la base de datos, no lee Shopify ni BSale en vivo y no escribe nada. No es
> la prueba de que no hubo escrituras, y por eso no se exige que "coincida al
> 100 % con las existencias esperadas": las variantes sin snapshot se omiten y
> se cuentan, en vez de rellenarse con cifras inventadas.

---

## 3. Paso 2 — Ventana de Corte (Cutover de 15 Minutos)

Una vez aprobado el Paso 1, se procede al corte definitivo:

### 2.1 Pausar la Laptop ASUS
En la laptop ASUS de Samir, abrir PowerShell como Administrador dentro de `Documents/ChatGPT/API BSALE/fuse-sync-preparation-20261018`:
```powershell
.\Pause-FUSE-Sync.ps1
```
*Verificar que el estado en consola declare `WRITES_PAUSED` y que el proceso en segundo plano se detenga.*

### 2.2 Exportar y Migrar el Journal Histórico a PostgreSQL
Copiar el archivo de órdenes procesadas de la laptop ASUS (`shopify-bsale-orders.json` o volcado de `shopify-sales.sqlite3`) hacia el servidor VPS en `/tmp/asus-orders-cutover.json`.

En el servidor VPS, ejecutar el script de migración atómica:
```bash
docker compose -f docker-compose.prod.yml --profile tools run --rm \
  -v /tmp/asus-orders-cutover.json:/tmp/asus-orders-cutover.json:ro \
  migrate pnpm --filter @fuse/api exec ts-node --compiler-options '{"module":"CommonJS"}' \
  ../../scripts/import-asus-journal.ts /tmp/asus-orders-cutover.json
```
*El archivo de exportación se monta en solo lectura dentro del contenedor de la herramienta; el servicio `api` no se usa para esto porque su imagen no lleva TypeScript ni scripts.*
*Verificar que la consola reporte: `X órdenes históricas migradas exitosamente a PostgreSQL en estado COMPLETED`.*

### 2.3 Activar Modo LIVE en Servidor 24/7
En el servidor VPS, cambiar la variable de entorno a modo productivo:
```bash
# En el archivo de configuración de entorno del servidor:
EXECUTION_MODE="live"

# Reiniciar el contenedor API
docker compose -f docker-compose.prod.yml restart api
```

---

## 4. Paso 3 — Verificación Post-Cutover en Vivo

1. **Ingresar a FUSE Control App:**
   - Abrir en el navegador: `https://sync.fuseapprl.com/sign-in`
   - Iniciar sesión como Samir (`samir@fuseapprl.com`) o Farid (`farid@fmienterprise.com`).
2. **Verificar Monitor de Ventas (`/sales`):**
   - Confirmar que las ventas históricas de la ASUS aparecen en estado `COMPLETED`.
   - Realizar una compra de prueba en la web de FUSE (S/ 1.00) y comprobar que:
   - Si es recojo en tienda, el pedido se clasifica como FUSE **49 (recojo Lima Norte)**; si es envío, como **50 (envío)**, con la variante de flete `453` (Lima y Callao) o `454` (provincias). El tipo de comprobante que sale en BSale es el que declara la instancia configurada (el sistema lo descubre; en el código de referencia de producción son 49 y 50).
3. **Verificar Monitor de Stock (`/inventory`):**
   - Confirmar que corre cada 300 segundos, que descuenta la venta pagada con `dispatch=0` y que publica con tope de 3 unidades en Shopify Location `86252781668`.
4. **Verificar una guía de Olva (modalidad `STORE`):**
   - En el panel, abrir un pedido en estado `QUOTE_CONFIRMED` y pulsar **«Emitir guía con Olva»**.
   - La guía debe quedar registrada **desde FUSE** contra la API de Olva, con el remitente de `FUSE_SENDER_*` (`FUSE APPAREL S.A.C.` · RUC `20611213388`) y con la modalidad **`STORE`**: el flete se paga en la sede de Olva al recoger.
   - Si la respuesta es `FUSE_SENDER_CONFIG_MISSING`, faltan las variables del remitente en el `.env` del servidor: no se emite guía y no se inventan datos.
   - Este control **registra un envío real en Olva**: se hace una sola vez, sobre un pedido de prueba.
   - Si el pedido **ya tiene guía**, la API responde `400 GUIDE_ALREADY_EMITTED` y **no** llama a la courier: una segunda guía serían dos envíos facturables para el mismo pedido. En ese caso la guía se anula en la courier o se registra a mano.

---

## 4.1 Dejar los couriers operativos tras el cutover

### Olva (obligatorio antes de emitir la primera guia)

1. `FUSE_SENDER_NAME`, `FUSE_SENDER_DOCUMENT` (RUC) y `FUSE_SENDER_PHONE`
   en el archivo de entorno del servidor: son el remitente real de cada envio.
   Sin ellos el backend responde `FUSE_SENDER_CONFIG_MISSING` y no emite nada.
2. `OLVA_REGISTRY_CLIENT_ID` / `OLVA_REGISTRY_CLIENT_SECRET` son **opcionales**:
   FUSE no tiene credenciales de convenio. Si no se configuran, la sesion del
   portal de Olva se obtiene con la identidad publica del propio portal (la
   del navegador) y el backend lo avisa por log. El remitente real sigue
   viajando en cada envio.
3. Levantar el backend de nuevo y comprobar en el log que el aviso de la
   identidad publica aparece como informativo (no es un error).

### Shalom (sesion capturada con Playwright)

1. `SHALOM_EMAIL` y `SHALOM_PASSWORD` del portal en el archivo de entorno del
   servidor: las usa la captura por Playwright (solo si llegara a pasar el
   reCAPTCHA; ver el paso 2).
2. **La captura automatica la rechaza el reCAPTCHA de Shalom**: desde el VPS
   (IP de datacenter) y tambien en headless local el portal responde
   «Verificacion de seguridad fallida». El endpoint
   `POST /api/shipping/couriers/shalom-session/capture` existe y el codigo
   queda en la imagen (Chromium incluido), pero **no se espera que funcione**;
   cuando falla, la respuesta dice que vias si funcionan. Para intentarlo:
   el compose declara `SHALOM_CAPTURE_SCRIPT=/app/scripts/shalom-session-capture.mjs`
   y `SHALOM_CAPTURE_NO_SANDBOX=1` (Chromium no levanta su sandbox en el
   contenedor).
3. **Via que si funciona — la extension `shalom-bridge` (1 clic)**: la instala
   el **equipo tecnico una vez por maquina** (`extensions/shalom-bridge/build-package.sh`
   → descomprimir → `chrome://extensions` → «Cargar descomprimida»). Con el
   operador logged en `pro.shalom.pe`, la extension envia la sesion al FUSE y
   detecta sola en que FUSE esta el usuario (cookie `fuse_session`), asi que en
   el VPS no hay que configurar la URL. El API acepta el origin de la extension
   mediante `FUSE_EXTENSION_ORIGINS` (vacio = cualquier extension; la barrera
   real es el JWT del operador). **La sesion queda en el servidor**: despues de
   compartirla, el operador que emite guias no necesita instalar nada; solo
   renovar cuando expire.
4. **Via alternativa — captura con ventana en el equipo del operador y
   subida al FUSE**: `HEADED=1 node apps/web/scripts/shalom-session-capture.mjs`
   desde `apps/web`, con `SHALOM_EMAIL` / `SHALOM_PASSWORD` y
   `SHALOM_SHARE_URL=https://fusecontrolapp.fuseops.app` (mas
   `SHALOM_SHARE_TOKEN` con el JWT del operador si el FUSE lo pide). La
   sesion se sube sola y no sale por la salida del proceso.
5. Diagnostico del estado: `GET /api/shipping/couriers/session`. Para
   renovar una sesion vencida, repetir la extension o la captura.
6. Importar una cookie capturada a mano al panel:
   `POST /api/shipping/couriers/shalom-session` (sesion de FUSE). La sesion
   queda persistida y se reaplica en cada arranque.
7. Respaldo if Shalom no esta disponible: alta manual de la guia
   (`register-guide`).

## 5. Plan de Rollback de Emergencia

Si ocurriera cualquier anomalía insalvable durante los primeros 30 minutos:

1. **Detener el servidor VPS de inmediato:**
   ```bash
   docker compose -f docker-compose.prod.yml stop api
   ```
2. **Reactivar la laptop ASUS:**
   En la ASUS, ejecutar:
   ```powershell
   .\Activate-FUSE-Sync-Supervised.ps1
   ```
3. La operación de ventas vuelve al estado anterior en la laptop sin pérdida de transacciones.
