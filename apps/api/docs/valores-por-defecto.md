# Valores por defecto deliberados (inventario)

Inventario de **todas** las variables de entorno que el backend lee con un valor
por defecto en código. Existe para que ninguna revisión futura vuelva a
descubrir un default en el momento del pase a producción: lo que está aquí se
revisó y se clasificó a mano.

Regla que se aplica al catálogo completo:

> Un valor por defecto ausente **nunca** habilita escrituras en sistemas
> externos ni omite validaciones de seguridad. Ante la duda, el default es el
> estado inofensivo y el sistema avisa por log.

## 1. Defaults que cambió la fase de limpieza (fail-safe)

| Variable | Default anterior | Default actual | Por qué |
|---|---|---|---|
| `EXECUTION_MODE` | `'live'` | `'shadow'` | Si faltaba, el cron escribía stock en Shopify. Ahora la escritura exige `EXECUTION_MODE=live` explícito y, si falta, el cron avisa por log. `stock-cron.scheduler.ts` |
| `NODE_ENV` (webhook) | `''` (se omitía la firma) | se verifica siempre | El webhook solo aceptaba pedidos sin firma si `NODE_ENV` no era exactamente `production`. Ahora la firma se omite únicamente en `development` o `test`. `sales/infrastructure/webhooks.controller.ts` |

## 2. Defaults públicos (URLs de terceros, no secretos)

| Variable | Default | Nota |
|---|---|---|
| `OLVA_REGISTRY_BASE_URL` | `https://service-registro-envios-prod.olvacourier.com` | Servicio público de Olva |
| `OLVA_QUOTE_URL` | `https://www.olvacourier.com/wp-admin/admin-ajax.php` | Cotizador público de Olva |
| `SHALOM_BASE_URL` | `https://pro.shalom.pe/api/v1` | Backend público de Shalom Pro |

`OLVA_REGISTRY_CLIENT_ID` / `OLVA_REGISTRY_CLIENT_SECRET` tenían `app_web_id` /
`123456` escritos en línea. Son la **identidad pública de la web de Olva** (la
misma que usa el navegador), no credenciales de FUSE. Ahora viven en constantes
con nombre explícito (`OLVA_REGISTRY_PUBLIC_CLIENT_ID` / `..._SECRET`) y el
cliente **avisa por log** cuando las usa. FUSE no tiene credenciales de
convenio y no las necesita para registrar guías: el remitente real (razón
social, RUC y teléfono) viaja en cada envío desde `FUSE_SENDER_*`. Si algún
día Olva entregara credenciales propias, el cliente las usaría en su lugar sin
cambiar nada más.

## 3. Datos reales del negocio (valor por defecto = el dato verdadero)

| Variable | Default | Dónde se confirmó |
|---|---|---|
| `SHOPIFY_SHOP_DOMAIN` | `nwfbnx-x4.myshopify.com` | Tienda real de FUSE |
| `SHOPIFY_LOCATION_ID` | `gid://shopify/Location/86252781668` | Ubicación "Oficina 3 Lima Norte" |
| `BSALE_OFFICE_ID` | `3` | Verificado en vivo contra la cuenta de producción con su token: `3` = **LIMA NORTE**. Las otras 4 oficinas de esa cuenta son `1` SAN BORJA, `2` Local Comercial, `4` PRE VENTA y `5` WEB |
| `BSALE_SELLER_ID` / `BSALE_PRICE_LIST_ID` / `BSALE_PAYMENT_TYPE_ID` / `BSALE_SHIPPING_VARIANT_LIMA` / `BSALE_SHIPPING_VARIANT_PROV` | `8` / `4` / `14` / `453` / `454` | **Verificados en vivo contra la cuenta de producción** (30/11/2026, con su token): `8` = "VENDEDOR WEB WEB" (`/users.json`), `4` = "Lista de Precios Base" (`/price_lists.json`; además es el `defaultPriceList` de LIMA NORTE y el que usan todos sus documentos), `14` = "WEB POS" (`/payment_types.json`), `453`/`454` = variantes de los productos "ENVIO LIMA"/"ENVIO PROVINCIA" (`/variants.json`). Evidencia completa en `apps/api/docs/bsale-emission-contract.md` §10 |
| `BSALE_DISPATCH_DEFAULT` | `0` | No es un ID de BSale: es el valor por defecto del campo `dispatch` al crear el documento (0 = pendiente de despacho) |

## 4. Defaults vacíos = "no configurado" (fallan honestamente)

| Variable | Comportamiento si falta |
|---|---|
| `BSALE_ACCESS_TOKEN` | El cliente BSale no autentica y la operación falla con error explícito |
| `SHALOM_EMAIL` / `SHALOM_PASSWORD` | El cliente Shalom no abre sesión; no hay modo simulado |
| `SHALOM_API_KEY` | Opcional: solo se envía si existe |
| `CAPTCHA_SOLVER_API_KEY` | Opcional: sin ella no se resuelve el captcha de forma automática |
| `FRONTEND_URL` | Sin origen CORS configurado |

## 5. Defaults estándar (no son datos de negocio)

| Variable | Default | Nota |
|---|---|---|
| `PORT` | `3010` | Puerto local del backend |
| `NODE_ENV` (`main.ts`) | `''` | Solo lectura en despliegues locales |

## Variables que deben configurarse sí o sí en producción

Las que aparecen en el punto 3 y 4 deben quedar **explícitas** en el `.env` del
servidor, aunque el default sea correcto, para que el estado real del
despliegue sea auditable sin leer código:

`SHOPIFY_SHOP_DOMAIN`, `SHOPIFY_LOCATION_ID`, `BSALE_OFFICE_ID`,
`BSALE_ACCESS_TOKEN`, `SHALOM_EMAIL`, `SHALOM_PASSWORD`, `OLVA_USER`,
`OLVA_PASSWORD`, `EXECUTION_MODE`, `NODE_ENV=production`,
`SHOPIFY_WEBHOOK_SECRET`, `JWT_SECRET`.

## Estado en el despliegue de producción

`docker-compose.prod.yml` **no aplica ningún default** a credenciales ni a datos
de negocio: todas esas variables se declaran con `${VAR:?mensaje}`, así que si
falta alguna el contenedor **no arranca y nombra la variable que falta**. Dos
controles de seguridad quedan fijados en el compose:

- `EXECUTION_MODE` se declara siempre (sin default): el despliegue decide
  explícitamente si escribe o solo lee.
- `SHOPIFY_INVENTORY_WRITES_ENABLED` arranca en `false`: la publicación de
  stock en Shopify exige activarlo a mano.

Recorrido completo: [`DEPLOYMENT_PRODUCTION.md`](../../DEPLOYMENT_PRODUCTION.md).
