# Contrato de emisión BSale — FUSE Control App

> Fuente de verdad: los scripts de referencia que **ya crearon documentos reales
> una vez**, leídos en solo-usuario bajo autorización explícita. Este documento
> registra el contrato extraído, las divergencias que teníamos, qué cambió y
> qué parte es **descubrimiento dinámico** vs **configurada por entorno**
> (directiva del usuario: *"el sistema debe ser capaz de leer los productos y
> variantes de donde esté configurado"*).

## 1. Fuentes (solo lectura)

| Archivo | Qué aporta |
| --- | --- |
| `…/API BSALE/mcp-bsale-fuse/src/bsale_fuse/shopify_sale.py` | **Contrato canónico**: payload de `POST /documents.json`, `line_amounts()` (matemática), settings(), cliente, variantes, duplicados. |
| `…/API BSALE/mcp-bsale-fuse/src/bsale_fuse/web_sale_attributes.py` | `dynamicAttributes` obligatorias por tipo 49/50 (106/107/108 y 92–99). |
| `…/API BSALE/mcp-bsale-fuse/src/bsale_fuse/client_create.py` | Resolución de cliente: lookup exacto por código; la **alta es solo UI**, nunca API. |
| `…/API BSALE/mcp-bsale-fuse/src/bsale_fuse/fuse_config.json` | Ids de producción FUSE: doc 49/50 · oficina 3 · vendedor 8 · lista 4 · pago 14. |
| `…/API BSALE/shopify-bsale-map.json` | Lógica de mapeo variante↔SKU: `status: "MATCH CONFIRMADO"`, `shopifyVariantId`, `bsaleVariantId`, `bsaleSku`, `size`. |
| `…/API BSALE/fuse-sync-preparation-20261018/persistent_service.py` | Orquestación: un máximo de un POST por pedido, conciliación por `salesId`, nunca repetir. |
| `…/API BSALE/stock-sync-preparation-20261019/stock_sync.py` | Stock por oficina 3 con aprobación explícita (sin relación con la emisión). |
| `FUSE-Farid-Shopify-BSale-Sandbox/LEEME-FARID.txt` + `verification.json` | Sandbox CPN 18618 «DEMO BSALE API PE», endpoints de catálogo oficiales (`/document_types.json`, `/offices.json`, `/products.json`, `/variants.json`…). |
| `fuse_app_web/scripts/run-sandbox-verification.ts` | **Único script nuestro que creó un documento real** (DEMO): doc 88 · oficina 1 · lista 22 · pago 1 · `declareSii: 0` · sin `sellerId`. |

Evidencia dura de una creación exitosa previa: documento **65773** (`#1721`,
`SHOPIFY-19007617106020`, folio `B128-329`, total S/ 236.30) con
`document_type 88`, `office 1`, `priceList 22`, `urlPdf
https://app2.bsale.com.pe/view/18618/1dab2d91f96d.pdf?sfd=99` (instancia 18618).

## 2. Contrato del payload (`POST /v1/documents.json`)

Shape exacto de `shopify_sale.py` (`SaleService.prepare` → `_send_prepared_sale_once`):

```jsonc
{
  "documentTypeId": 49 | 50,       // 49 = VENTA WEB RT LN (recojo), 50 = VENTA WEB ENVIO
  "officeId": 3,                   // LIMA NORTE (validado por nombre en settings())
  "sellerId": 8,                   // VENDEDOR WEB WEB (validado firstName+lastName)
  "priceListId": 4,                // validado: coin == 1 (PEN)
  "emissionDate": <unix s>,        // medianoche UTC de paid_at convertido a Lima (UTC-5)
  "clientId": <id>,                // lookup exacto por DNI/RUC, state 0 y no bloqueado
  "dispatch": 0,                   // invariante: venta web sin despacho
  "salesId": "SHOPIFY-<order_id>", // /^\SHOPIFY-[1-9]\d{0,19}$/ — llave de idempotencia
  "details": [
    { "variantId": <int>, "quantity": <int>,
      "netUnitValue": <float>,     // round(price / 1.18, 12) HALF_UP
      "discount": <float>,         // % = round(descuento / (precio*cantidad) * 100, 12)
      "taxId": "[1]" }             // STRING "[1]" — nunca número
  ],
  "payments": [
    { "paymentTypeId": 14,         // WEB POS
      "amount": <float total_paid>,// total cobrado por Shopify, IGV incluido
      "recordDate": <unix s> }     // paid_at real (payment_timestamp), nunca "ahora"
  ],
  "dynamicAttributes": [ … ]       // §7.8: SOLO datos reales (ver fila 8 de §7)
}
```

- El script sandbox agrega `"declareSii": 0` (probado en DEMO); `shopify_sale.py`
  lo omite. **Lo conservamos** (ambos son scripts de referencia y 0 es el
  invariante no-tributario).
- `sellerId` se **omite** cuando la instancia no expone un vendedor por nombre
  (comportamiento del script sandbox; en producción el descubrimiento lo resuelve
  como `VENDEDOR WEB WEB` → 8).
- **No hay reintentos**: un solo POST por pedido, redirects apagados, ante
  timeout se concilia por `salesId` y jamás se repite el POST.

### 2.1 Matemática de línea (`line_amounts`, RES-003)

```
gross   = price * quantity                      (debe ser > 0)
net     = round(price / 1.18,  12 dec)          HALF_UP   → netUnitValue (float)
percent = round(discount/gross*100, 12 dec)     HALF_UP   → discount     (float %)
invariantes (al centavo, con los floats ya transmitidos):
  cents(net*qty*1.18)                 == cents(gross)
  cents(net*qty*1.18 * percent/100)   == cents(discount)
  cents(net*qty*(1-percent/100)*1.18) == cents(gross - discount)
si algún invariante falla → ROUNDING_UNREPRESENTABLE: no crear ni compensar.
```

Nuestro `TaxAndRoundingCalculator` implementa **exactamente** esta regla (ya
estaba alineado; se conserva sin cambios). El total del documento debe ser
`Σ líneas (+ flete)` == total cobrado por Shopify, centavo a centavo.

### 2.2 Flete (solo tipo 50)

- El script agrega **una línea de servicio** con el monto de la shipping line:
  `variantId` 453 = «ENVIO LIMA»/«LIMA Y CALLAO», 454 = «ENVIO PROVINCIA»,
  `quantity 1`, `discount 0`, validando `stockControl == 0` y el nombre del
  producto.
- Nosotros calculamos `flete = totalShopify − Σ líneas` (las líneas del journal
  no traen flete) y emitimos la misma línea. **El id ahora se DESCUBRE por
  nombre de producto en la instancia** (`ENVIO LIMA` / `ENVIO PROVINCIA`); si
  la instancia no lo tiene unívoco, se cae al id configurado en el pedido
  (453/454) y si no hay ninguno → `SHIPPING_VARIANT_MISSING` sin POST.

## 3. Ids: qué usa cada instancia (descubrimiento, no constantes)

| Campo | Criterio por defecto (nombre, normalizado sin acentos) | Fallback 1: env | Fallback 2 | Si nada → |
| --- | --- | --- | --- | --- |
| `documentTypeId` (49/50) | `VENTA WEB RT LN` / `VENTA WEB ENVIO`, luego `BOLETA BSALE PRUEBA` | `BSALE_DOC_TYPE_RECOJO_NAME` / `_ENVIO_NAME`, `BSALE_DOC_TYPE_RECOJO/ENVIO` (id) | único tipo de documento activo | `BSALE_CONFIG_UNRESOLVED` (aborta corrida, sin tocar estados) |
| `officeId` | `LIMA NORTE` | `BSALE_OFFICE_NAME`, `BSALE_OFFICE_ID` | única oficina activa | error |
| `paymentTypeId` | `WEB POS`, luego `EFECTIVO` | `BSALE_PAYMENT_TYPE_NAME`, `BSALE_PAYMENT_TYPE_ID` | único pago activo | error |
| `priceListId` | `LISTA BASE` | `BSALE_PRICE_LIST_NAME`, `BSALE_PRICE_LIST_ID` | única lista activa | error |
| `taxId` | IGV `percentage==18 && code=="1000"` → `"[id]"` | `BSALE_TAX_ID` | `"[1]"` si la colección no existe (default validado por el script) | error |
| `sellerId` | `VENDEDOR WEB WEB` (firstName+lastName) | `BSALE_SELLER_NAME`, `BSALE_SELLER_ID` | se **omite** (script sandbox) | — |

- Colecciones leídas paginadas de la instancia: `/document_types.json`,
  `/offices.json`, `/payment_types.json`, `/price_lists.json`, `/taxes.json`,
  `/users.json` (mismo patrón de base/auth que `/products.json` y
  `/variants.json` del LEEME). Si una colección no existe (404/405) se cae al
  fallback de entorno; si el fallo es de red/auth/5xx la **fase 0** aborta la
  corrida sin modificar órdenes.
- **Ningún id vive como default en el código.** Los valores históricos solo
  quedan documentados: producción FUSE = 49/50·3·8·4·14 (`fuse_config.json`),
  DEMO CPN 18618 = 88·1·22·1 (`run-sandbox-verification.ts`).
- El mismo código emite en DEMO o producción apuntando `BSALE_ACCESS_TOKEN` a
  cada instancia.

## 4. Resolución de cliente

Script (`shopify_sale.py customer()`):

1. DNI/RUC = `company` de direcciones, exactamente 8 (DNI) o 11 (RUC) dígitos,
   único valor no ambiguo.
2. `GET /clients.json?code=<dni>` → filtrar igualdad exacta de `code`,
   `≤ 1` coincidencia, `state == 0` y `commerciallyBlocked == 0`.
3. Si no existe → **no crea vía API**: el alta de clientes es solo por UI
   oficial (`client_create.py`, con journal at-most-once).

Nosotros (divergencia deliberada, probada por `run-sandbox-verification.ts`
TAREA 2): lookup con la misma semántica (código exacto, estado y bloqueo) y
**alta por `POST /clients.json`** cuando falta — el pipeline no tiene UI. Un
fallo de lookup/alta va a bandeja (`CLIENT_*`), nunca inventa identidades.

## 5. Resolución de variantes (dinámica, por SKU)

Script (mapa + validación viva):

- `shopify-bsale-map.json`: `status == "MATCH CONFIRMADO"` y
  `shopifyVariantId` exacto → `bsaleVariantId`; prohibido mapear a 453/454.
- Validación viva por variante: `GET /variants/{id}.json` (estado activo),
  producto activo, `code == bsaleSku`, `description == size`,
  `product_taxes == [1]`, stock de la oficina antes de emitir.

Nosotros (directiva: **sin listados estáticos**):

- `BsaleCatalogDiscoveryService` lee `/products.json` y `/variants.json`
  **paginados de la instancia configurada** en fase 0 y persiste en
  `variant_mappings` (la capa existente de `catalog-mapping`):
  - SKU (`bsaleSku` ↔ `code`) presente → actualiza `bsaleVariantId` /
    `bsaleProductId` si el id de la instancia cambió (corrige ids obsoletos).
  - SKU ausente con catálogo completo → `matchStatus = REVIEW_REQUIRED`
    (la capa de mapeo ya no lo resuelve; **nunca se inventa un id**).
- La emisión resuelve cada línea por la capa de mapeo
  (`variant_mappings`, solo `MATCH_CONFIRMADO`/`AUTO_SKU` — mismo criterio de
  usabilidad que el mapa). Si falta algo → **un** refresco de catálogo +
  reintento único → si sigue faltando → `REVIEW_REQUIRED` honesto sin POST.
- No copiamos `shopify-bsale-map.json` al repo: sus ids pertenecen a otra
  instancia; su **lógica** (estado confirmado + equivalencia por SKU + talla)
  vive en `SkuEquivalenceResolver` y en este flujo.

## 6. Comentario/espejo de observaciones (hallazgo importante)

**Los scripts de referencia NO usan ningún endpoint de comentarios.** El
transporte de `client.py` es GET-only con lista cerrada: `/documents/{id}.json`
(GET), `details|attributes|sellers|references` (GET); no existe
`comments.json` ni PATCH/PUT de documentos en ningún script. Lo que sí usan:

1. `salesId` = `SHOPIFY-<order_id>` (referencia externa en el propio documento).
2. `dynamicAttributes` **OBSERVACIONES** escritas **al crear**: id 108 (tipo 49
   recojo) e id 95 (tipo 50 envío) — `web_sale_attributes.py`.
3. `manual_followups`: texto «VENTA WEB … N° folio» en Shopify y «SHOPIFY
   #pedido» en BSale, **ingresado manualmente por una persona** — no es API.

Nuestro espejo (HU-004/RES-CLI-002) es una **extensión propia**, no paridad:
`PUT /v1/documents/{id}.json` con el cuerpo fusionado + `comment` (y respaldo
`POST /documents/{id}/attributes.json` con atributo `OBSERVACION_FUSE`),
auditado como `OBSERVATION_MIRROR_FAILED` si falla. **Nunca revierte una
emisión confirmada.** Se verifica empíricamente en la corrida de emisión (§8).
> **T24**: para OBSERVACIONES este camino de documento quedó **reemplazado**
> (los documentos emitidos no son editables, ver abajo); la cadena de documento
> se conserva solo para el reflejo de envíos HU-011 (`bsale-reflection.ts`).

**Contrato verificado en vivo (instancia 18618, 23/11/2026):**

- El PUT **no está documentado** en `docs.bsale.dev/PE/documentos` (GET/POST/
  DELETE únicamente) pero la ruta existe y su compuerta de identidad exige
  **`documentToken` + `number`** en el body (sin ellos → `400 {"code":400,
  "errors":"In data there is no document token or number"}`); después valida
  `priceListId` (si falta → `404 {"code":404,"errors":"No price list found"}`).
- Respaldo: `POST /documents/{id}/attributes.json` **no existe** en la
  instancia (`404 {"error":"The requested resource is not available"}`), igual
  que `comments.json`, `observations.json`, `notes.json`… Solo existe
  `GET /documents/{id}/attributes.json` (y la instancia 18618 no tiene
  atributos dinámicos definidos para el tipo 88: `count 0`).
- Estado real hoy: con la cadena completa, el documento 65930 responde
  `400 {"code":400,"errors":"The requested document is not editable"}` →
  `COMMENT_MIRROR_FAILED` auditado y **guardado local intacto**. El campo
  observable (`GET /v1/documents/65930.json` → `"attributes":[]`, sin
  `comment`/`observation`) queda **sin escribir**. Evidencia:
  `pruebas/demo-flujo-venta/RESULTADOS.md` §espejo + `/tmp/t23-espejo-bsale.png`.

**Estado final T24 (23/11/2026) — las DOS vías reales implementadas y probadas:**

1. **Comment AL MOMENTO de la creación** (`POST /v1/documents.json`): el
   campo `comment` viaja **dentro de `details`** — en la PRIMERA línea del
   documento — es el único comentario que BSale acepta en la creación (docs
   oficiales PE: *«comment, Descripción breve de la variante / glosa de la
   línea»*; la raíz del payload NO se toca: la paridad con `shopify_sale.py`
   exige el mismo conjunto de claves). Lo arma `emit-pending-orders` leyendo
   `listObservations` (texto + autor + fecha): **`OBSERVACIONES: <texto> —
   <autor> <dd/mm/yyyy> · …`**, acotado a **255**; sin observaciones la clave
   **no viaja**. La lectura es mejor-esfuerzo: si falla se emite sin comment
   (jamás tumba la emisión). Se retiró el espejo post-POST por documento
   (Fase 5): era imposible en BSale y habría auditado falsos fallos.
2. **Nota del CLIENTE para observaciones post-emisión** (pedido con documento
   ya emitido): `addClientNote(dniRuc, texto)` → lookup por **código exacto**
   → `GET /v1/clients/{id}.json` → **fetch-merge** del `note` con entrada
   **`[FUSE dd/mm/yyyy] <texto>`** (conserva lo previo; acote **2000**) →
   `PUT /v1/clients/{id}.json` con campos escalar-escalar del ejemplo oficial
   (`state` no se reenvía). Éxito → **`OBSERVATION_MIRRORED_CLIENT`** con el
   `note` resultante verbatim; fallo → **`OBSERVATION_MIRROR_FAILED`** con el
   error `COMMENT_MIRROR_FAILED: …`. El guardado local nunca se afecta.
3. Superficie de LECTURA (solo lectura) para verificar desde la app:
   **`GET /api/sales/clients/:code`** → cliente verbatim de BSale.

**Prueba en vivo T24**: cliente `40996` (DNI `72188944`, pedido `#1725` /
documento `65930`): `note:null` → POST de observación →
`note:"[FUSE 23/11/2026] Observación de prueba T24 — espejo al cliente BSale"`
(HTTP 200 verbatim) + auditoría `OBSERVATION_MIRRORED_CLIENT` → DELETE de la
observación de prueba (`HTTP 200`, audit `OBSERVATION_DELETED`). Captura:
`/tmp/t24-espejo-cliente.png` · suite `@fuse/api` **41 suites / 338 tests**
(base 41/326). Detalle completo: `pruebas/demo-flujo-venta/RESULTADOS.md`
§Espejo T24.

## 7. Divergencias detectadas → alineación

| # | Divergencia (antes) | Contrato de los scripts | Estado |
| --- | --- | --- | --- |
| 1 | Sin `emissionDate`; `recordDate = ahora` | `emissionDate` = medianoche UTC de paid_at en Lima; `recordDate` = paid_at | ✅ corregido (`emissionTimestampFromPaidAt`) |
| 2 | Ids del perfil: constantes DEMO en código (88/1/22/1) + overrides de entorno sin validar | Ids resueltos **en la instancia** por criterio de nombre, env como último recurso | ✅ `BsaleInstanceMetadataService` |
| 3 | Variantes: solo `variant_mappings`, sin validar contra la instancia (ids obsoletos → `invalid variant doc_006`) | Equivalencia por SKU + validación viva en la instancia | ✅ `BsaleCatalogDiscoveryService` (refresco + reintento único) |
| 4 | Flete: id fijo 453/454 del pedido | Identidad validada por nombre de producto (`ENVIO LIMA`/`ENVIO PROVINCIA`) | ✅ descubrimiento con fallback al id del pedido |
| 5 | Mapeos `REVIEW_REQUIRED` eran emitibles | Solo `MATCH CONFIRMADO` emitable | ✅ filtro en `resolveBsaleVariantIds` |
| 6 | `resolveOrCreateClient` tomaba `items[0]` sin igualdad exacta ni ambigüedad | Igualdad exacta de código, `≤1`, state 0, no bloqueado | ⚠️ parcial: alta por API mantenida (§4, divergencia deliberada) |
| 7 | Comentario: `POST /documents/{id}/comments.json` y `PATCH` probados a ciegas | **No existe** mecanismo de comentario en los scripts | ✅ **T24 resuelto dentro de las reglas de BSale**: comment en la **creación** (`details[0].comment`, RES-CLI-002) + `note` del **cliente** (`PUT /clients/{id}.json`) para observaciones posteriores; el `PUT` de documento sigue respondiendo «not editable» y solo queda para el reflejo HU-011 |
| 8 | Sin `dynamicAttributes` | Obligatorias en 49/50 (106/107/108 · 92–99) | ✅ **resuelto** — ver §7.8 |

### 7.8 `dynamicAttributes` (resuelto 24/11/2026)

El journal ya guarda el contacto REAL y el payload las emite con la forma
canónica `{ dynamicAttributeId, description }` (orden ascendente de id),
tanto en la ruta DEMO como en producción (49/50): la clave de FUSE (49
recojo / 50 envío) decide los códigos, igual que `web_sale_attributes.py`.

| Pieza | Cómo quedó |
| --- | --- |
| Columnas | `ADD COLUMN IF NOT EXISTS` vía SQL plano: `customer_phone` · `customer_address` · `customer_district` (TEXT, NULL = sin dato). **Nunca** `prisma db push/migrate`. |
| Poblado | Al emitir, desde la MISMA fuente batch que usa el listado (`emission-details.provider` → `getDestinations`, GraphQL de Shopify: `shippingAddress { city province phone address1 address2 }`). Persistencia con `COALESCE` por campo (solo se rellena lo vacío); fuente caída o sin datos → sigue NULL. |
| 49 (recojo) | `106` celular · `107` DNI/RUC validado · `108` observaciones locales. |
| 50 (envío) | `95` observaciones · `96` celular · `97` dirección (`address1` + `address2`) · `99` distrito (`shippingAddress.city`; genéricos LIMA/CALLAO se omiten: no determinan distrito). |
| Omitidos a propósito | `92` AGENCIA · `93` CANAL DE VENTA · `94` USUARIO DE REDES: FUSE no tiene esos datos reales del pedido (campos operativos de `operational_fields`/`source_name` que no se ingieren) → **sin dato no viajan**; jamás un valor derivado. |
| Honestidad | Atributo sin dato real → **ausente** (no viaja vacío ni inventado). Sin NINGÚN atributo real la clave no viaja → la paridad dorada (`bsale-emission-parity.spec.ts`) sigue campo por campo. |
| Tests | `bsale-dynamic-attributes.spec.ts` (7 casos de flujo + casos límite) · `prisma-order-journal.repository.spec.ts` (fusión y COALESCE). |
| Riesgo conocido | La instancia DEMO (doc 88, CPN 18618) **no** define estos atributos dinámicos: si allí se emite un pedido con contacto real, BSale podría rechazarlos. En producción (49/50) son los códigos exigidos por el contrato. |
| 9 | `declareSii: 0` presente | `shopify_sale.py` lo omite; el script sandbox lo envía | ✅ conservado (probado en DEMO) |
| 10 | Matemática de línea | `line_amounts` RES-003 | ✅ ya idéntica (`TaxAndRoundingCalculator`) — verificado campo a campo por el test dorado |
| 11 | Un POST por orden con reconciliación | Idem (journal at-most-once, conciliación por `salesId`) | ✅ mismo invariante |

## 8. Paridad verificada (test dorado)

`apps/api/src/shared/adapters/bsale/bsale-emission-parity.spec.ts` construye
el payload de un pedido fixture y lo compara **campo por campo** con el payload
esperado derivado de la lógica del script (`line_amounts` replicado, fechas de
`paid_at`, ids del perfil descubierto, `taxId "[1]"`, `dispatch 0`, shape
exacto de claves). RED observado (faltaba `emissionDate`, `recordDate` venía
de «ahora» y los ids no provenían del resolvedor) → alineación → GREEN.

## 9. Descubierto vs configurado (resumen)

| Aspecto | Mecanismo |
| --- | --- |
| Tipos de documento / oficina / pago / lista / impuesto / vendedor | **Descubrimiento** por criterio de nombre en la instancia + fallback env validado |
| Catálogo producto/variante y ids de `variant_mappings` | **Descubrimiento** paginado (`/products.json`, `/variants.json`), persistencia por SKU |
| Flete (servicio de envío) | **Descubrimiento** por nombre de producto; fallback = id configurado en el pedido (env de ingesta) |
| Token/base de API, criterios de nombre, overrides puntuales | **Configurado por entorno** (`BSALE_*`); el entorno es SIEMPRE el último recurso, nunca una fuente que se salte la validación viva |
| `salesId`, `dispatch=0`, `declareSii=0`, matemática, un-POST-por-pedido | **Contrato fijo** (invariantes de los scripts) |

## 10. Verificación en vivo contra la cuenta de PRODUCCIÓN (30/11/2026)

Los ids de `fuse_config.json` se **verificaron contra la cuenta real** con su
token de producción (huella `sha256[:10]=6bc6d5c9be`; 5 oficinas, sin exponer
el token). Las colecciones de la API de BSale usan **guion bajo**, no el nombre
compacto: `/sellers.json`, `/pricelists.json` y `/paymenttypes.json` dan
`404` y hacen *creer* que no hay metadatos; los reales son
`/users.json`, `/price_lists.json` y `/payment_types.json`.

| Id | Valor | Endpoint | Evidencia |
| --- | --- | --- | --- |
| `officeId` | **3** = LIMA NORTE | `GET /offices/3.json` | `defaultPriceList: 4`; las otras oficinas de la cuenta son 1 SAN BORJA, 2 Local Comercial, 4 PRE VENTA, 5 WEB |
| `sellerId` | **8** = "VENDEDOR WEB WEB" | `GET /users.json` | `firstName "VENDEDOR WEB"` + `lastName "WEB"`, `state 0`; coincide con el criterio de nombre del §3 |
| `priceListId` | **4** = "Lista de Precios Base" | `GET /price_lists.json` | default de LIMA NORTE, PRE VENTA, SAN BORJA y WEB; **los 50 documentos reales** de la cuenta lo usan |
| `paymentTypeId` | **14** = "WEB POS" | `GET /payment_types.json` | único tipo con el nombre del §3; los demás son EFECTIVO, YAPE, TRANSFERENCIA, POS IZIPAY, CREDITO… |
| flete LIMA | **453** | `GET /variants.json` | variante del producto **141 "ENVIO LIMA"** |
| flete PROVINCIA | **454** | `GET /variants.json` | variante del producto **142 "ENVIO PROVINCIA"** |
| `documentTypeId` | **49** = "VENTA WEB RT LN" · **50** = "VENTA WEB ENVIO" | `GET /document_types.json` | `state 0`; la cuenta ya tiene documentos reales de esos tipos con oficina 3 (docs 821 y 753) |
| `taxId` | **1** = IGV | `GET /taxes.json` | el único 18 % (los otros: EXONERADO, PARA EXPORTACION) |

- `dispatch = 0` **no es un id de cuenta**: es el invariante "venta web sin
  despacho" del §2.
- La cuenta de **DEMO** (CPN 18618) tiene ids distintos (88·1·22·1): por eso
  el mismo código resuelve por nombre en la instancia y usa el entorno solo
  como último recurso (§3).
- La lista de precios y el tipo de pago **no se pueden leer del documento**
  (`GET /documents/{id}.json` responde solo `{"id": …}`): se leen de sus
  colecciones y, como red de seguridad, del `priceList` que sí trae el
  listado de documentos.
