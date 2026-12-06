# FUSE Control App — Guía de paso a producción

Guía única para dejar el sistema operando 24/7 en el servidor de **DigitalOcean**,
con datos reales de Shopify, BSale, Olva y Shalom.

| Metadato | Valor |
|---|---|
| Responsable de ejecución | Farid (FMI Enterprise) |
| Aprobador de negocio | Samir (Dirección FUSE) |
| Ventana de corte | 15 minutos, en franja de bajo tráfico |
| Dominio en producción | `https://fusecontrolapp.fuseops.app` |
| Documentos relacionados | `DEPLOYMENT_RUNBOOK.md` (protocolo de corte), `apps/api/docs/valores-por-defecto.md` (inventario de variables), `apps/api/docs/config-remitente-fuse.md` (datos del remitente) |
| Servidor destino | Droplet **compartido** `fuse-ops-prod-01` → la guía vigente es `deploy/README.md`. Droplet **dedicado** de DigitalOcean → este documento. |

---

## 1. Qué significa "pasar a producción"

Hoy el sistema vive en la laptop de desarrollo. Pasarlo a producción significa
que queda:

1. **Siempre encendido**, en un servidor propio (droplet de DigitalOcean), con
   el dominio propio y HTTPS.
2. **Conectado a los sistemas reales**: la tienda de Shopify, BSale, y las
   cuentas de Olva y Shalom.
3. **Con la base de datos propia** en el servidor, con el histórico migrado.
4. **Publicando el stock** en Shopify cada 5 minutos, con el tope acordado.
5. **Emitiendo ventas y guías** sin intervención manual: pedido pagado en la web
   → documento en BSale → guía en la courier → estado y observaciones de vuelta.

No es "subir el código": es poner en producción el circuito completo de ventas
y envíos que ya está probado contra datos reales.

> **Dos destinos, dos guías — no las mezcles.**
>
> - **Droplet compartido `fuse-ops-prod-01`** (donde ya conviven 13 contenedores
>   de otras áreas, Caddy compartido, 2 vCPU y sin swap): la fuente de verdad es
>   **`deploy/README.md`**, con sus rutas `/opt/fuse-control/`, base de datos
>   separada (`fuse-control-db`) y despliegue por imágenes etiquetadas con el
>   SHA (`deploy/compose.yml`, `deploy/deploy.sh`, `deploy/env.example`).
> - **Droplet dedicado de DigitalOcean**: este documento y
>   `DEPLOYMENT_RUNBOOK.md`, con la ruta `/opt/fuse_app_web/` y
>   `docker-compose.prod.yml`.
>
> Las variables de entorno son las mismas en ambos casos (Anexo A), pero las
> rutas, los nombres de contenedor y el procedimiento de publicación no lo son.

---

## 2. Reglas innegociables

1. **Un solo escritor activo.** While el servidor está en modo `live`, la
   laptop de desarrollo tiene que estar **apagada**. Si los dos escriben a la
   vez, el stock y las ventas se duplican.
2. **Primero lectura, después escritura.** Se despliega en modo `shadow`
   (solo lee) hasta que los datos cuadran 100%. Recién ahí se activa `live`.
3. **Cero datos inventados.** Si falta un dato (remitente, credencial, catálogo),
   el sistema **se detiene y lo dice**, no rellena con datos de ejemplo ni con
   la información de la cuenta equivocada.

---

## 3. Antes de empezar: qué necesitamos tener

Esta es la lista de accesos que hay que conseguir. Los marcados como
**bloqueante** impiden levantar el sistema.

### 3.1 Servidor (DigitalOcean) — bloqueante

| Qué necesitamos | Detalle |
|---|---|
| Acceso al droplet | IP pública, usuario root o una cuenta con permisos de administrador |
| Nombre del droplet y de la cuenta | Para ubicarlo en el panel |
| Tamaño del droplet | 2 vCPU / 4 GB de RAM como mínimo (la web corre en Docker) |
| SSH | Clave pública ya cargada en el droplet, o acceso por consola del panel |
| DNS | El dominio `fusecontrolapp.fuseops.app` apuntando a la IP del droplet (registro A) |
| SSL | Nginx o Caddy con Let's Encrypt (el proxy termina TLS y reenvía al puerto 3000) |

En el panel de DigitalOcean, además: correo del titular de la cuenta con 2FA
activado, y una **instantánea (snapshot)** creada antes de cada cambio grande.

### 3.2 Couriers — bloqueante

| Courier | Qué necesitamos | Notas |
|---|---|---|
| **Olva** | Razón social, RUC y teléfono del remitente (`FUSE_SENDER_NAME` / `FUSE_SENDER_DOCUMENT` / `FUSE_SENDER_PHONE`) | **Bloqueantes**: sin ellos el backend falla cerrado y no emite ninguna guía. El remitente viaja en cada envío y el portal lo valida por RUC |
| **Olva** | (Opcional) credenciales propias del registro de envíos | FUSE no tiene credenciales de convenio: la sesión se obtiene con la identidad pública del portal (la del navegador) y el backend lo avisa por log |
| **Olva** | Usuario y contraseña de la cuenta FUSE en la extranet de Olva | Para cotizar y dar seguimiento a las guías ya registradas |
| **Shalom** | Correo y contraseña de la cuenta Shalom Pro | Solo las usa la **captura de sesión con Playwright**: el login directo por API exige reCAPTCHA y está cerrado por decisión (2026-11-24), sin solver |
| **Shalom** | Una sesión capturada (Playwright) o importada a mano | Queda persistida y se reaplica en cada arranque. Diagnóstico: `GET /api/shipping/couriers/session` |

No se contrata solver de reCAPTCHA: `CAPTCHA_SOLVER_API_KEY` se declara vacío.

La imagen del backend ya incluye Chromium + Playwright, así que la captura de
sesión puede ejecutarse **en el servidor** con
`POST /api/shipping/couriers/shalom-session/capture` (la alternativa es
capturarla en la laptop e importarla a mano).

### 3.3 BSale — bloqueante

| Qué necesitamos | Detalle |
|---|---|
| Token de acceso a BSale | El de la instancia con la que se va a trabajar |
| URL de la API (`BSALE_API_BASE`) | La misma que ya funciona hoy en el `.env` local; no cambiarla sin verificar contra la instancia |
| Oficina (`BSALE_OFFICE_ID`) | **3 = LIMA NORTE**, verificado en vivo contra la cuenta de producción con su token (las otras oficinas de esa cuenta son `1` SAN BORJA, `2` Local Comercial, `4` PRE VENTA y `5` WEB). Es el valor con el que ya viene la plantilla de producción |
| Vendedor (`BSALE_SELLER_ID`) | **8** = "VENDEDOR WEB WEB", **verificado en vivo** contra la cuenta de producción (`GET /users.json`, 30/11/2026) |
| Lista de precios (`BSALE_PRICE_LIST_ID`) | **4** = "Lista de Precios Base", **verificado en vivo** (`GET /price_lists.json`); además es el `defaultPriceList` de LIMA NORTE y el que usan todos los documentos reales de la cuenta |
| Tipo de comprobante de venta (`BSALE_PAYMENT_TYPE_ID`) | **14** = "WEB POS", **verificado en vivo** (`GET /payment_types.json`) |
| Variantes de envío (`BSALE_SHIPPING_VARIANT_LIMA` / `BSALE_SHIPPING_VARIANT_PROV`) | **453** = variante del producto "ENVIO LIMA" y **454** = "ENVIO PROVINCIA", **verificados en vivo** (`GET /variants.json` → productos 141 y 142) |
| Tipo de comprobante interno (`BSALE_DOC_TYPE_*`) | Confirmar el nombre exacto del documento interno (p. ej. "Nota de Venta"). Se emite **sin declararlo a SUNAT** para no alterar el trabajo del área contable |

> El sistema resuelve vendedor, oficina, lista de precios y tipo de documento
> **por nombre** en runtime, y falla con un error explícito si no los encuentra.
> Por eso los valores deben estar **confirmados por Samir**, no deducidos.

### 3.4 Remitente (para las guías) — bloqueante

Los datos reales del remitente que viajan en la etiqueta de Olva y en el
registro de Shalom. Sin ellos, **no se emite ninguna guía** (error
`FUSE_SENDER_CONFIG_MISSING`), y no se rellenan con datos inventados.

| Variable | Qué es | Obligatoria |
|---|---|---|
| `FUSE_SENDER_NAME` | Nombre o razón social del remitente | Sí |
| `FUSE_SENDER_DOCUMENT` | RUC o DNI (8 dígitos → DNI; si no → RUC) | Sí |
| `FUSE_SENDER_PHONE` | Teléfono de contacto | Sí |
| `FUSE_SENDER_LAST_NAME` | Apellido paterno | No |
| `FUSE_SENDER_MIDDLE_NAME` | Apellido materno | No |

Detalle y antecedentes: `apps/api/docs/config-remitente-fuse.md`.

**Valores confirmados** por Samir — los mismos con los que FUSE se registra
como persona jurídica en el portal de Olva
(<https://registrodeenvios.olvacourier.com/>):

| Variable | Valor confirmado | Nota |
|---|---|---|
| `FUSE_SENDER_NAME` | `FUSE APPAREL S.A.C.` | Razón social |
| `FUSE_SENDER_DOCUMENT` | `20611213388` | RUC (persona jurídica) |
| `FUSE_SENDER_PHONE` | `920593947` | 9 dígitos, sin espacios |

`FUSE_SENDER_LAST_NAME` y `FUSE_SENDER_MIDDLE_NAME` se dejan vacías: una
razón social no tiene apellidos. Estos tres valores **no son secretos**, pero
se escriben en el `.env` del servidor (permisos `600`) y no en el repositorio.

> Los datos de Olva que viajan en la guía son los del **remitente**, los de
> FUSE. Los del receptor (nombre, documento y teléfono) los envía el backend en
> cada guía y **nunca se escriben en los logs**.

### 3.4.1 Modalidad de envío a Olva en producción

En `master` la **única modalidad habilitada es `STORE`**: el flete se paga **en
la sede de Olva** al recoger y la guía se **registra desde FUSE Control App**
contra la API de Olva. La modalidad `DESTINATION` está prohibida por regla
interna (21/11/2026).

> En los logs del backend esa modalidad aparece etiquetada como
> `PREPAGADA (STORE)`: es el rótulo interno del código, no un pago en línea.
> Para leer logs, el dato fiable es `STORE`.

**El checkout online de Olva (Niubiz) no forma parte de producción.** Vive
únicamente en su rama (`feature/olva-pago-online-niubiz`) y no se despliega
hasta que Olva lo autorice por escrito. Razón: usa el *merchant* y el retorno de
3DS de un checkout embebido que Olva no contempló para este comercio, y ese
retorno no está dado de alta. Esto **no depende de credenciales de convenio**:
FUSE no tiene (ni necesita) `OLVA_REGISTRY_CLIENT_ID` /
`OLVA_REGISTRY_CLIENT_SECRET` para registrar guías; el remitente real viaja en
cada envío y la sesión del portal se obtiene con la identidad pública del
propio portal de Olva.

### 3.5 Shopify — lo copia el equipo técnico

La tienda ya está conectada y funcionando en desarrollo. El equipo técnico
copia al servidor las credenciales que ya existen (`SHOPIFY_ADMIN_TOKEN`,
`SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET`, `SHOPIFY_WEBHOOK_SECRET`) y el
dominio y la ubicación de la tienda. **No hace falta pedírselo a Samir.**

Además hay que **redirigir el webhook** de la tienda a la URL de producción
(`https://fusecontrolapp.fuseops.app/api/webhooks/shopify/orders-paid`),
para que los pedidos de la web lleguen al servidor y no a la laptop.

### 3.6 Equipo y roles — bloqueante para el alta de usuarios

Cuántas personas usarán el sistema y con qué función. Los roles disponibles:

| Rol | Para qué sirve |
|---|---|
| **Administración** (`SUPER_ADMIN`) | Todo, incluida la configuración, la auditoría y la gestión de usuarios |
| **Dirección** (`OWNER`) | Operación y consulta de todo: ventas, stock, envíos, analítica |
| **Almacén y ventas** (`OPERATOR`) | Ventas, stock, envíos y guías |
| **Catálogo** (`CATALOG`) | Productos, homologación y campañas |

De cada persona: nombre, correo y rol. Y hay que definir **quién queda como
administrador técnico** (la cuenta que puede dar de alta usuarios y cambiar la
configuración).

---

## 4. Paso 1 — Preparar el droplet en DigitalOcean

1. Crear el droplet con la imagen **Ubuntu 22.04 o 24.04 LTS**.
2. Asignarle una **clave SSH** desde el panel (o usar la consola del droplet
   como respaldo).
3. Revisar el **firewall** del droplet: permitir entrada por **22** (SSH),
   **80** (HTTP, para el certificado) y **443** (HTTPS). No abrir otros puertos.
4. Crear una **instantánea (snapshot)** del droplet recién creado, para poder
   volver atrás si el despliegue sale mal.
5. En el panel, activar **2FA** en la cuenta y verificar que el correo del
   titular esté confirmado.
6. Crear el registro **A** del dominio `fusecontrolapp.fuseops.app` con
   la IP del droplet. Propagation puede tardar unos minutos.

## 5. Paso 2 — Preparar el servidor

```bash
# 5.1 Entrar al droplet
ssh root@<IP_DEL_DROPLET>

# 5.2 Usuario de servicio (no se trabaja como root)
adduser fuse
usermod -aG sudo fuse

# 5.3 Docker + Compose (método oficial de Docker para Ubuntu)
curl -fsSL https://get.docker.com | sh
usermod -aG docker fuse
su - fuse

# 5.4 Código
sudo mkdir -p /opt/fuse_app_web && sudo chown fuse:fuse /opt/fuse_app_web
git clone <URL_DEL_REPOSITORIO> /opt/fuse_app_web
cd /opt/fuse_app_web
git checkout <COMMIT_O_TAG_FIJO>     # fijar versión: no desplegar "lo último"
```

### 5.5 Archivo de configuración del servidor

Crear `/opt/fuse_app_web/.env` con los valores de la sección 3 y del Anexo A.
Reglas:

- **Nunca** en un chat abierto: usar un gestor de contraseñas y copiar los
  valores al `.env` en el servidor.
- Permisos restrictivos: `chmod 600 .env`.
- **Todo explícito**: el `docker-compose.prod.yml` no tiene valores por defecto
  para datos de negocio ni credenciales. Si falta algo, el servidor **no
  arranca** y lo dice por el nombre de la variable. Es intencional: es
  preferible no arrancar a apuntar a la oficina equivocada.
- Dos interruptores que se deciden explícitamente y que controlan escrituras:
  `EXECUTION_MODE` (stock) y `EMISSION_CRON=on` (emisión automática de ventas
  en BSale). Con `EMISSION_CRON` sin declarar, el sistema **registra** las
  ventas pero **no emite** documentos: es el comportamiento por defecto.

### 5.6 Validar antes de levantar nada

```bash
docker compose -f docker-compose.prod.yml config > /tmp/compose-resuelto.yml
```

Si este comando falla, **lee el error**: va a nombrar la variable que falta.
No sigas hasta que resuelva sin errores.

### 5.7 Comprobaciones de la imagen

```bash
# El backend trae el catálogo real de agencias Shalom (si no, no resuelve agencias)
docker compose -f docker-compose.prod.yml run --rm --no-deps api \
  ls -l /app/src/lib/shipping/data/shalom-agencies.json

# El panel escucha en todas las interfaces (si no, el proxy no llega)
docker compose -f docker-compose.prod.yml run --rm --no-deps web \
  printenv HOSTNAME
```

Dos detalles que ya están resueltos en los Dockerfiles y conviene conocer para
diagnosticar: el servidor standalone de Next.js hace *bind* a `HOSTNAME`, y
dentro de Docker esa variable viene con el ID del contenedor, así que la imagen
del panel fija `HOSTNAME=0.0.0.0`; y el catálogo de agencias Shalom vive en el
web pero lo necesita el backend, por eso `Dockerfile.api` lo copia dentro de la
imagen del API.

---

## 6. Paso 3 — Levantar en modo lectura (shadow)

```bash
cd /opt/fuse_app_web

# 6.1 Construir y levantar (Postgres + API + web)
docker compose -f docker-compose.prod.yml up -d --build

# 6.2 Estado de los contenedores (los tres deben estar "Up")
docker compose -f docker-compose.prod.yml ps

# 6.3 Logs de arranque de la API
docker compose -f docker-compose.prod.yml logs -f api
```

En los logs de la API debe aparecer `Nest application successfully started`, y
**no** debe aparecer ningún error de credenciales.

### 6.4 Base de datos: esquema y catálogo

El repositorio **no tiene migraciones versionadas** de Prisma (`prisma/migrations/`
no existe): el esquema se genera desde `prisma/schema.prisma`. En el primer
despliegue, sobre una base vacía:

```bash
# 6.4.1 Crear el esquema y cargar el catálogo de equivalencias
docker compose -f docker-compose.prod.yml --profile tools run --rm migrate
```

El servicio `migrate` hace las dos cosas: crea el esquema (`db:init`) y carga
las equivalencias de catálogo (`db:seed`, las 214 homologadas al 100 %). Para
recargar solo el catálogo:

```bash
docker compose -f docker-compose.prod.yml --profile tools run --rm migrate pnpm db:seed
```

> **De dónde salen las 214 equivalencias:** del archivo
> `prisma/data/shopify-bsale-map.json`, que va **versionado en el repositorio**
> (no en una carpeta personal de ninguna máquina). Si hace falta usar otro
> archivo, se indica con `SEED_VARIANT_MAP_PATH`. Si el archivo no está, el
> seed **falla con error** en vez de dejar la base sin catálogo: una base sin
> equivalencias es un despliegue inválido y no puede pasar en silencio.

> **Por qué un servicio aparte y no `exec api`:** la imagen que corre el API
> lleva solo `dist` y las dependencias de producción, **no** trae `pnpm` ni el
> CLI de Prisma; además la base de datos no publica puerto fuera de la red
> interna. Por eso el servicio `migrate` usa la etapa de compilación (que sí
> trae esas herramientas) y corre dentro de la misma red.
>
> `pnpm db:migrate` **no** se usa en producción: es `prisma migrate dev`, que
> es interactivo y además no tiene migraciones que aplicar. El script
> `pnpm db:deploy` (equivalente a `prisma migrate deploy`) queda listo para
> cuando el esquema empiece a versionarse con migraciones; mientras tanto, el
> procedimiento es `migrate` (que internamente usa `db:init` + `db:seed`).
>
> `db:init` solo debe usarse sobre una base **vacía**: sobre una base con
> datos puede solicitar confirmación de pérdida de datos. Si el comando lo
> pide, se cancela y se restaura desde el respaldo.

### 6.5 Verificación en solo lectura

**Diagnóstico informativo (opcional):**

```bash
docker compose -f docker-compose.prod.yml --profile tools run --rm migrate \
  pnpm --filter @fuse/api exec ts-node --compiler-options '{"module":"CommonJS"}' \
  ../../scripts/run-shadow-verification.ts
```

> Este script **solo calcula**: usa el último snapshot guardado en la base de
> datos, no lee Shopify ni BSale en vivo y no escribe nada en ningún sistema.
> No es la prueba de que no hubo escrituras. Las variantes sin snapshot se
> omiten y se cuentan al final, en vez de rellenarse con cifras inventadas.

**Criterio de salida del modo lectura (esto sí se mide):**

1. Los dos frenos están puestos y se verifican en la configuración:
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
4. No hay ninguna otra escritura: el backend no emite documentos mientras
   `EMISSION_CRON` no esté en `on`, y los envíos no se registran en Olva ni
   Shalom porque la emisión está apagada.

---

## 7. Paso 4 — Verificación de datos reales

Todo esto se comprueba **con el sistema todavía en solo lectura**:

### 7.1 Endpoints

| Comprobación | Resultado esperado |
|---|---|
| `GET /api/health` | 200 |
| `GET /api/analytics/summary` | 200, con las cifras reales del período |
| `GET /api/promotions/campaigns` | 200, lista vacía `[]` (módulo en pausa) |
| `GET /api/shipping/*` (endpoints de envíos) | 200 |
| `https://fusecontrolapp.fuseops.app/sign-in` | La pantalla de acceso con HTTPS válido |
| Login con un usuario real de cada rol | Entra al panel sin errores |

### 7.2 Cifras que deben cuadrar

| Dato | Valor esperado |
|---|---|
| Variantes sincronizadas | 360 |
| Variantes homologadas al 100 % | 214 |
| Variantes sin código en la web | 146 |
| Homologaciones automáticas | 0 |
| Variantes huérfanas | 0 |
| Campañas ficticias ("CYBER WOW" y similares) | 0 |

### 7.3 Reglas de negocio que se verifican antes de escribir

- **El flete es prepagado.** El cliente paga el envío en la web. Está
  **prohibido** registrar el envío como "pago en destino".
- **Recojo en tienda** → documento tipo **49** (`VENTA WEB RT LN`).
- **Envío a Lima** → documento tipo **50** con servicio `453`.
- **Las observaciones** que escribe el equipo en el panel quedan reflejadas en
  la hoja de la venta en BSale.
- **`/shipping`** no aparece en el menú lateral y su ruta explica que el flujo
  real está en `/sales`.
- **`/campaigns`** muestra que el módulo está en pausa, sin prometer campañas
  que no existen.
- **`/overview`** no muestra ningún número inventado.

---

## 8. Paso 5 — Corte (15 minutos)

> Recordatorio: **un solo escritor**. Antes de encender el servidor en modo
> escritura, la laptop de desarrollo se apaga.

### 8.1 Pausar la laptop de desarrollo

Detener el proceso que sincroniza stock y ventas en la laptop y confirmar que
queda en `WRITES_PAUSED`.

### 8.2 Migrar el histórico de órdenes

Copiar la exportación de órdenes ya procesadas al servidor y cargarlas, para
que el sistema no vuelva a emitir documentos históricos:

```bash
# En el servidor
docker compose -f docker-compose.prod.yml --profile tools run --rm \
  -v /tmp/asus-orders-cutover.json:/tmp/asus-orders-cutover.json:ro \
  migrate pnpm --filter @fuse/api exec ts-node --compiler-options '{"module":"CommonJS"}' \
  ../../scripts/import-asus-journal.ts /tmp/asus-orders-cutover.json
```

Debe reportar las órdenes migradas en estado `COMPLETED`.

### 8.3 Activar escritura

```bash
# 1) Cambiar en /opt/fuse_app_web/.env
#    EXECUTION_MODE=live
# 2) Recrear el contenedor con la nueva variable
docker compose -f docker-compose.prod.yml up -d --force-recreate api

# 3) Confirmar el modo en los logs
docker compose -f docker-compose.prod.yml logs api | grep -i "modo"
```

### 8.4 Publicación de stock

La publicación del stock en Shopify exige **además** este interruptor:

```bash
# En /opt/fuse_app_web/.env
SHOPIFY_INVENTORY_WRITES_ENABLED=true
```

Mientras esté en `false`, el sistema **calcula** las existencias pero **no
publica** nada en la tienda: es el freno de seguridad para el primer día.

---

## 9. Paso 6 — Verificación después del corte

En menos de 15 minutos, con un pedido real de la web:

| # | Qué comprobar | Resultado esperado |
|---|---|---|
| 1 | Login en `https://fusecontrolapp.fuseops.app/sign-in` | Entra y la sesión se mantiene |
| 2 | Compra de prueba de S/ 1.00 en la tienda | El pedido aparece en `/sales` en pocos minutos |
| 3 | Documento emitido | El pedido queda `COMPLETED` con su número de documento en BSale |
| 4 | Stock en la tienda | La ubicación de la tienda refleja el stock con el tope de 3 unidades |
| 5 | Guía de courier | El envío tiene número de guía real (Olva o Shalom, según el destino) |
| 6 | Observación espejo | La observación escrita en el panel aparece en la hoja de BSale |
| 7 | Estados | `/shipping` y `/campaigns` siguen mostrando su estado honesto |
| 8 | Logs | `docker compose -f docker-compose.prod.yml logs --tail=100 api` sin errores |

El cron de stock debe verse en los logs cada 5 minutos, con el modo correcto y
el resumen de evaluadas / omitidas / enviadas.

---

## 10. Paso 7 — Operación 24/7

### 10.1 Rutina diaria

| Qué | Cada cuánto | Quién |
|---|---|---|
| Revisar logs de la API | a diario | Equipo técnico |
| Instantánea del droplet (snapshot) | semanal | Equipo técnico |
| Respaldo de la base de datos (`pg_dump`) | diario, antes de las 2 a. m. | Equipo técnico |
| Revisar ventas pendientes de emitir | a diario | Dirección |
| Revisar envíos retenidos o sin guía | a diario | Almacén y ventas |

### 10.2 Copias de seguridad

```bash
# Instantánea del droplet desde el panel de DigitalOcean
# Respaldo de la base de datos
docker compose -f docker-compose.prod.yml exec -T postgres \
  pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB" | gzip > /var/backups/fuse-$(date +%F).sql.gz
```

Una copia que no se ha restaurado una vez no es una copia: probar la restauración
en un droplet de prueba antes del corte.

### 10.3 Seguridad

- **2FA** obligatorio en la cuenta de DigitalOcean y en las cuentas de Shopify,
  BSale, Olva y Shalom.
- **Rotación de claves** al terminar la puesta en marcha: token de BSale, claves
  de Shopify, contraseñas de las couriers y `JWT_SECRET`. La rotación de
  `JWT_SECRET` invalida las sesiones abiertas (se pide volver a entrar).
- Nadie comparte el acceso root: cada persona entra con su usuario.
- Los `.env` nunca se suben a un repositorio ni se mandan por chat.

### 10.4 Escalamiento

Definir antes del corte un canal único (correo o teléfono) y un responsable de
guardia. Durante los primeros días conviene un contacto reachable en la
franja de mayor venta.

---

## 11. Plan de rollback

Si algo sale mal después del corte:

```bash
# 1. Detener el servidor de inmediato (deja de escribir)
docker compose -f docker-compose.prod.yml stop api

# 2. Volver a dejar la laptop de desarrollo como escritor (si se Savior)
#    y reactivarla con su procedimiento habitual
```

El rollback **no** borra datos: el histórico queda en PostgreSQL y la tienda y
BSale conservan lo emitido. Si además hay que volver atrás en el código, se
despliega el commit anterior y se recrean los contenedores.

---

## Anexo A — Variables de entorno del servidor

Origen de cada valor. Las marcadas **bloqueante** impiden el arranque.

| Variable | Para qué | Origen | Nota |
|---|---|---|---|
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | Base de datos | Equipo técnico | Bloqueante. Password nunca con el valor por defecto |
| `JWT_SECRET` | Sesiones de la app | Equipo técnico (nuevo en el servidor) | Bloqueante. Clave larga y aleatoria |
| `SHOPIFY_SHOP_DOMAIN` | Tienda | Equipo técnico | `nwfbnx-x4.myshopify.com` |
| `SHOPIFY_ADMIN_TOKEN` | Acceso a la tienda | Equipo técnico (copia del `.env` local) | Bloqueante |
| `SHOPIFY_CLIENT_ID` / `SHOPIFY_CLIENT_SECRET` | Renovación del acceso | Equipo técnico | Bloqueante |
| `SHOPIFY_LOCATION_ID` | Ubicación de stock | Equipo técnico | `gid://shopify/Location/86252781668` |
| `SHOPIFY_WEBHOOK_SECRET` | Firma de los webhooks | Equipo técnico | Bloqueante |
| `SHOPIFY_INVENTORY_WRITES_ENABLED` | Freno de publicación de stock | `false` al inicio | Solo `true` habilita escrituras |
| `BSALE_API_BASE` | URL de la API de BSale | Equipo técnico | La misma que ya funciona hoy |
| `BSALE_ACCESS_TOKEN` | Acceso a BSale | **Samir** | Bloqueante |
| `BSALE_OFFICE_ID` | Oficina de stock | Confirmado | `3` = LIMA NORTE, verificado en vivo contra la cuenta de producción |
| `BSALE_SELLER_ID` | Vendedor de las ventas web | Confirmado | `8` = "VENDEDOR WEB WEB", verificado en vivo contra la cuenta de producción (30/11/2026) |
| `BSALE_PRICE_LIST_ID` | Lista de precios de la web | Confirmado | `4` = "Lista de Precios Base", verificado en vivo contra la cuenta de producción |
| `BSALE_PAYMENT_TYPE_ID` | Tipo de comprobante de venta | Confirmado | `14` = "WEB POS", verificado en vivo contra la cuenta de producción |
| `BSALE_DOC_TYPE_*` | Comprobante interno | **Samir** (confirmar nombre) | Se emite sin declararlo a SUNAT |
| `BSALE_TAX_ID` | IGV de la emisión | **Samir** | Vacío = el backend lo resuelve por nombre |
| `EXECUTION_MODE` | `shadow` o `live` | Equipo técnico | **Sin default**: se decide explícitamente |
| `EMISSION_CRON` | `on` emite las ventas automáticamente en BSale | Equipo técnico | **Sin default**: si no se declara, las ventas se registran pero **no se emiten** |
| `EMISSION_AUTO_RETRY` | Reintento automático de emisiones | Equipo técnico | `off` por defecto (reintenta a mano desde el panel) |
| `OLVA_USER` / `OLVA_PASSWORD` | Extranet de Olva | **Samir** | Bloqueante |
| `OLVA_REGISTRY_CLIENT_ID` / `OLVA_REGISTRY_CLIENT_SECRET` | Credencial de convenio (opcional) | Olva, si la entrega | Vacío = credencial pública del portal, con aviso en log |
| `SHALOM_EMAIL` / `SHALOM_PASSWORD` | Shalom Pro | **Samir** | Bloqueante. Primer ingreso con alguien presente |
| `SHALOM_API_KEY` | Opcional | Shalom, si la entrega | Vacío = no se envía |
| `SHALOM_ORIGIN_AGENCY_ID` | Agencia de origen de Shalom | Confirmado | `175` (Los Olivos · PRO) |
| `SHALOM_PRODUCT_ID` | Producto/servicio de Shalom | Opcional | Vacío = el backend lo deduce del paquete |
| `CAPTCHA_SOLVER_API_KEY` / `CAPTCHA_V3_ENTERPRISE` | Resolvedor de captcha (opcional) | Servicio externo, si se contrata | Vacío = el ingreso de Shalom se hace con una persona presente |
| `SEED_VARIANT_MAP_PATH` | Ruta alterna del archivo de equivalencias (opcional) | Equipo técnico | Vacío = se usa el archivo versionado en `prisma/data/` |
| `FUSE_SENDER_NAME` / `FUSE_SENDER_DOCUMENT` / `FUSE_SENDER_PHONE` | Remitente en las guías | **Samir** (confirmado) | Bloqueante. `FUSE APPAREL S.A.C.` · `20611213388` (RUC) · `920593947` |
| `FUSE_SENDER_LAST_NAME` / `FUSE_SENDER_MIDDLE_NAME` | Remitente (opcionales) | **Samir** | Se pueden dejar vacías |
| `FRONTEND_URL` | Origen permitido para el panel | Equipo técnico | `https://fusecontrolapp.fuseops.app` |

Inventario completo (qué se lee y por qué): `apps/api/docs/valores-por-defecto.md`.

---

## Anexo B — Checklist de verificación antes de producción

**Accesos**
- [ ] Acceso root al droplet de DigitalOcean
- [ ] DNS del dominio apuntando a la IP del droplet
- [ ] Firewall: 22, 80 y 443 abiertos
- [ ] Token de BSale recibido
- [ ] Oficina, vendedor, lista de precios y tipo de comprobante confirmados
- [ ] Usuario y contraseña de Olva recibidos
- [ ] Correo y contraseña de Shalom Pro recibidos
- [ ] Datos del remitente escritos en el `.env` **del servidor**: `FUSE APPAREL S.A.C.` · RUC `20611213388` · `920593947` (ya confirmados por Samir; en local están en `fuse_app_web/apps/api/.env`)
- [ ] Lista de personas con rol, y administrador técnico definido

**Servidor**
- [ ] `.env` completo en `/opt/fuse_app_web/.env`, con permisos `600`
- [ ] `docker compose config` resuelve sin errores
- [ ] Instancia del droplet con 2FA y correo confirmado

**Datos (todavía en solo lectura)**
- [ ] Migraciones y seed aplicados
- [ ] El log del cron dice **0 deltas enviados** y las cantidades publicadas en la tienda no cambian
- [ ] Cifras: 360 sincronizadas / 214 homologadas / 146 sin código / 0 huérfanas
- [ ] `GET /api/health` 200 y el panel abre con HTTPS válido
- [ ] Prueba de los cuatro roles

**Corte**
- [ ] Laptop de desarrollo pausada y apagada
- [ ] Histórico de órdenes migrado
- [ ] `EXECUTION_MODE=live` aplicado
- [ ] `SHOPIFY_INVENTORY_WRITES_ENABLED=true` solo cuando el stock cuadra
- [ ] Verificación post-corte completa (sección 9)

**Después**
- [ ] Snapshot del droplet
- [ ] Respaldo de base de datos probado
- [ ] Rotación de claves planificada
- [ ] Canal de guardia y responsable definidos

---

## Anexo C — Pendientes conocidos antes del corte

| Pendiente | Impacto | Quién |
|---|---|---|
| Sesión de Shalom: el primer ingreso pide verificación humana | Sin ese ingreso no hay guías de Shalom | Samir (presente) |
| Confirmar los nombres exactos de vendedor, lista de precios y tipos de comprobante | Sin eso, BSale no resuelve los metadatos y no emite | Samir |
| Definir cuántas personas usan el sistema y con qué rol | Sin eso no se pueden dar de alta los usuarios | Samir |
| Decidir si el cron de stock publica en la tienda desde el primer día o después de una semana de observación | Afecta el riesgo de sobreventa | Samir / Farid |
| Redirigir el webhook de Shopify a la URL de producción | Sin esto, los pedidos no llegan al servidor | Equipo técnico |
| Plantillas de entorno sin el valor real de `POSTGRES_PASSWORD` (y de lo que cada equipo deba completar) | El backend no arranca si falta `POSTGRES_PASSWORD` (fail-closed) y el generador lista los pendientes con su nombre | Equipo técnico (a mano) |
| No hay migraciones versionadas de Prisma | Cada entorno nuevo se crea con `db:init` sobre base vacía | Equipo técnico (a futuro: versionar migraciones) |
| Autorización de Olva para el checkout online embebido (Niubiz) | El checkout online **no se despliega**: en producción solo la modalidad `STORE` (pago en la sede, guía registrada desde FUSE). No depende de credenciales de convenio: el registro de guías usa el remitente real (`FUSE_SENDER_*`) y la sesión del portal | Olva (acuerdo comercial) |
