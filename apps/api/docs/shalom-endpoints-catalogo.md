# Catálogo de endpoints Shalom Pro — tabla de estado

> Fuente: `apps/api/docs/shalom-endpoints-catalogo.har.sanitized.json` (captura T18d)
> + **sondeo en vivo** del 2026-11-24 con la sesión manual vigente (importada por
> el operador; la cookie NUNCA sale del servidor).
> Toda fila marcada **vivo** fue ejecutada hoy contra `https://pro.shalom.pe/api/v1`
> desde FUSE y refleja el resultado observado (sin datos inventados).

## Endpoints

| # | Método | Ruta | Estado | Evidencia / observación (vivo 2026-11-24) |
|---|--------|------|--------|-------------------------------------------|
| 1 | GET | `/auth/me` | **vivo · 200** | Sondeo de sesión (`GET /api/shipping/couriers/session` → `shalom.ok=true`, sesión manual `valid=true`). |
| 2 | POST | `/auth/login` | **vivo · 422** | Sin `CAPTCHA_SOLVER_API_KEY` el portal responde «Token reCAPTCHA faltante»: por eso FUSE usa la **importación manual** de la cookie. |
| 3 | POST | `/envia_ya/products` | **vivo · 200** | 7 categorías, medidas en **METROS** (`{width:0.42,height:0.3,length:0.23,weight:10}` = Caja Paquete L = 42×30×23 cm / 10 kg). «Otra Medida» viene con medidas en cero y **se excluye** de la selección. |
| 4 | GET | `/envia_ya/service_order/restricciones-categorias` | **vivo · 200** | **Regla real de categorías.** Envoltorio `{valor, msn, data}` (NO `{success,data}`) → `data` = mapa por id de agencia (571 agencias). Cada entrada: `{nombre_terminal, envia, recibe, dimensiones, paquetes:{envia:[ids], recibe:[ids]}}`. |
| 5 | POST | `/envia_ya/tariff/calculate` | **vivo · 200** | Cotización con el bulto en metros y peso según la **tier cotizada** (emisión real #1732 con Caja M → 0.20 / 0.25 / 0.15 m · 0.8 kg → costo **S/ 13.00**). |
| 6 | POST | `/envia_ya/service_order/save` | **vivo · 200 · guía real** | **2026-11-24 (post-T26): la ruta 175→8 (Ica) SÍ emite cuando el bulto pertenece a una categoría que el destino admite.** Emisión ÚNICA de #1732 con la tier cotizada **Caja M** (bulto 20 × 25 × 15 cm / 0.8 kg → categoría **Caja Paquete M, tipo 1093**) → `guía 105143111 · PIN PC3K · ose_id 108614515 · costo S/ 13`. Con el bulto viejo (25 × 8 × 30 cm) la ruta sigue respondiendo «Supera las dimensiones de la categoría de la agencia» y FUSE **no** llega aquí: 400 `SHALOM_CATEGORY_NOT_ALLOWED` antes de emitir. |
| 7 | POST | `/service-orders/recipients/search` · `/save` | **vivo · 200** | Forma real envuelta en DOBLE capa `{success,data:{success,data:{uuid}}}`. |
| 8 | GET | `/service-orders/shipments/tracking` | **vivo · 200 · items=0** | `{items:[], meta, summary:{en_origen,en_transito,en_reparto,en_destino}}` — la cuenta **no** tiene envíos en tránsito. |
| 9 | GET | `/service-orders/shipments/history` | **vivo · 200 · items=0** | El portal filtra por `from_date`/`to_date` (YYYY-MM-DD); con ventana de 180 días sigue en 0 → la guía 105008301 no aparece en el historial de la cuenta. |
| 10 | POST | `/tracking-shipment` | **vivo · 200 · data=0** | Histórico «legacy» del portal (filtros `{page, from_date, to_date, …}`) — también vacío. |
| 11 | POST | `/voucher` | **vivo · 200 · 0 registros** | `{valor:false/true, Message, data:[], total:0}` con `date_start`/`date_end` de 180 días. |
| 12 | GET | `/account/orders` | **vivo · sin datos** | `success=false` en esta sesión (la lista no está disponible). |
| 13 | POST | `/rotulo/token` | **vivo · 200** | **2026-11-24 (post-T26): probado en vivo** con la sesión del servidor: `{ose_id:108614515}` → token fresco → `GET /api/v1/rotulo/pdf/108614515?token=…` → **200 · `application/pdf` · 536 269 bytes** (rótulo de la guía 105143111, servido por `GET /api/shipping/shipments/:orderNumber/courier-document`). **SIN sesión/token desde fuera** el portal rehúsa honestamente: `GET /rotulo/pdf/{ose}` → **302** (a login) y `POST /rotulo/token` → **419** (Page Expired). El token firmado jamás sale del servidor ni se registra. |
| 14 | GET | `/service_order/pdf/{ose_id}` | documentado en bundle | Alternativa sin token que abre el portal con la sesión (misma dependencia del OSE id). |
| 15 | GET | `/agencies` · POST `/envia_ya/terminals` | **capturados** | 556 agencias (`apps/web/src/lib/shipping/data/shalom-agencies.json`) y 569 terminales (`shalom-terminals-official.json`) en el repo. |
| 16 | POST | `/envia_ya/service_order/validar-servicio-cobranza` · `/count` | documentados | No usados por FUSE hoy (régimen prepagado: `servicio_cobranza=false`). |

## Endpoints NUEVOS de FUSE (superficie de diagnóstico)

| Ruta | Para | Notas |
|------|------|-------|
| `GET /api/shipping/couriers/shalom-products?origin=&destiny=&bulto=&show=` | Catálogo + selección para el bulto del envío | El bulto sale de la **tier cotizada** (`?bulto=caja_m` / `?bulto=Caja M`); sin tier → la constante actual (25 × 8 × 30 cm / 0.8 kg). Devuelve `package`, `packageTier`, **`boxFit`** (categoría máxima de la ruta + veredicto), `route` (ids permitidos por agencia + entradas de agencia), `products[]` con `limitsCmKg` / `containsPackage` / `allowedByRoute` / `agencyVerdict` y `selection` (candidato elegido o error honesto). Solo datos de catálogo de agencias: **cero datos personales**. |
| `GET /api/shipping/shipments` | Listado que ve el equipo | Cada ficha Shalom lleva `packageTier` (tier cotizada) + **`boxFit`** con la caja resuelta, la categoría máxima que la ruta admite y el veredicto si NO es enviabile (catálogo/restricciones con caché de 60 s; Olva → `boxFit:null`). |
| `GET /api/shipping/shipments/:orderNumber/tracking` | Tarjeta «Seguimiento del envío» | Shalom: tracking → historial (fechas reales); Olva: cadena pública. `diagnostics` solo describe CLAVES/TIPOS de la respuesta del portal. |
| `GET /api/shipping/shipments/:orderNumber/courier-document` | Botón «Descargar documento de la courier (PDF)» | Ver sección final. |

## Regla real de selección de categoría (T21)

La validación vive en el bundle del portal (`assets/FormEnvio-*.js`) y es:

1. `x = typeProduct.id` («Otra Medida» → 4).
2. `Y = agencia.origen.paquetes.envia` · `B = agencia.destino.paquetes.recibe`
   (con los respaldos del portal cuando una lista está vacía) → `F = Y ∩ B`.
3. **`F.includes(x)`** → si no: `«Supera las dimensiones de la categoría de la agencia»`.
   El mensaje habla de *dimensiones*, pero la compara­ción real es **el id de la
   categoría contra las listas de las DOS agencias**.
4. Después valida por sucursal (`Me`): dimensiones `alto/largo/ancho`, rango
   `desde/hasta kg` y `desde/hasta m3` (usa las medidas de la CATEGORÍA, no las
   del paquete).

Regla FUSE resultante (implementada en `shalom-shipping.adapter.ts`):

- la categoría DEBE **contener** el paquete real (25×8×30 cm / 0.8 kg), con el
  bulto **girado** a los ejes de la categoría cuando hace falta (el portal
  valida por eje: `largo 0.30 > 0.23` rechazaba la L);
- Y DEBE estar en `F` (agencias de la ruta) y pasar las restricciones de
  sucursal;
- la más pequeña de las que cumplen (por volumen), **sin id fijo**;
  `SHALOM_PRODUCT_ID` sigue como override explícito (solo si existe en el
  catálogo y la ruta lo admite);
- si no hay candidato → **400 honesto** `SHALOM_PACKAGE_EXCEEDS_CATALOG` /
  `SHALOM_CATEGORY_NOT_ALLOWED` con el paquete vs. los límites del catálogo y
  los ids que la ruta sí admite.

### Evidencia de la ruta 175 (Los Olivos) → 8 (Ica San Joaquín) — vivo

| Categoría | Límites | ¿Contiene 25×8×30 cm? | ¿La ruta la admite? |
|-----------|---------|----------------------|--------------------|
| Sobre (3) | 15×10×10 cm / 0.25 kg | no | sí |
| XXS (1096) | 15×10×10 cm / 0.25 kg | no | sí |
| XS (1090) | 15×20×20 cm / 0.5 kg | no | sí |
| S (5) | 20×30×12 cm / 2 kg | no | sí |
| M (1093) | 24×30×20 cm / 5 kg | no (24 < 25) | sí |
| **L (2)** | **42×30×23 cm / 10 kg** | **sí** | **no** (destino solo admite hasta «HASTA PAQUETE M», 5 kg) |
| Otra Medida | medidas en cero | no utilizable | — |

- Origen 175: `paquetes.envia = [3,1096,1090,5,1093,2,1105,4,1,6]` (sí admite la L).
- Destino 8: `paquetes.recibe = [3,1096,1090,5,1093]` (**no** admite la L).
- **Intersección: `[3,1096,1090,5,1093]`** → ninguna contiene el paquete → 400 honesto.
- Mismas ciudades, otras sucursales que **sí** reciben la L (mismo distrito ICA):
  agencia **405** «ICA AV. JJ ELIAS» (`recibe=[2,1093,5,1090,1096,3,1105,1,4]`, 25 kg / 0.12 m³).
  La agencia 417 (ICA URB. MANZANILLA) igual que la 8 (solo hasta M).

## Bulto por envío + advertencia al equipo (T26)

**El bulto que se emite sale de la tier COTIZADA del pedido**
(`orders_journal.quote_bulto`), no de una constante global. Sin tier (sobre,
recojo, valor desconocido o vacío) → la constante actual `SHALOM_PACKAGE`
(25 × 8 × 30 cm / 0.8 kg), sin cambio de comportamiento. `SHALOM_PRODUCT_ID`
sigue siendo el override explícito.

| Tier cotizada | Caja que se emite (cm / kg) | Contenida en su categoría… | …y NO en ninguna menor |
|---------------|-----------------------------|----------------------------|-------------------------|
| Caja XS | 14 × 16 × 18 / 0.4 | XS 15×20×20 / 0.5 | no cabe en Sobre/XXS (18 > 15) ni en S (14 > 12) |
| Caja S | 20 × 25 × 12 / 1.5 | S 20×30×12 / 2 | no cabe en XS (25 > 20) |
| Caja M | 20 × 25 × 15 / 0.8 | M 24×30×20 / 5 | no cabe en S (15 > 12) → `selectShalomProduct` la clasifica en **M** |
| Caja L | 35 × 28 × 22 / 6 | L 42×30×23 / 10 | no cabe en M (35 > 30; ni por peso 6 > 5) |

Implementación: `apps/api/src/shared/adapters/shalom/shalom-package-tiers.ts`
(tier → caja) · `emit-guide.flow-action.ts` la pasa como `input.package` ·
`shalom-shipping.adapter.ts` la usa para selección, tarifa y payload (`peso`,
`ancho/alto/largo` en metros, girada a la categoría cuando hace falta).

**Advertencia ANTES de emitir** (`boxFit` en la cotización y en el listado):

- `maxCategoryOnRoute` + `message` → **«La ruta admite hasta Caja M (24×30×20 cm / 5 kg)»**;
- `sendable:false` + `verdict` → **«Tu bulto de 25 × 8 × 30 cm no cabe en ninguna
  categoría que admita esta ruta: decide con tu equipo — otra sucursal, otra
  courier o registra la guía manualmente»**;
- `sendable:null` + `reason` (`sin_catalogo` / `sin_destino_resuelto` /
  `sin_datos_de_ruta`) → sin datos reales no se juzga;
- FUSE **jamás** propone ni aplica otra agencia ni otra courier: esa decisión
  es del equipo. El guard de emisión (400 `SHALOM_CATEGORY_NOT_ALLOWED` /
  `SHALOM_PACKAGE_EXCEEDS_CATALOG`) sigue intacto como última línea.

### Evidencia en vivo 2026-11-24 — #1732 (ruta 175 → 8, Ica San Joaquín)

| Señal | Valor observado |
|-------|-----------------|
| Tier persistida | `quote_bulto = 'Caja M'` (el flete acordado `quote_tariff_pen` NO se tocó) |
| `boxFit` antes (bulto actual 25 × 8 × 30) | `sendable:false` · `La ruta admite hasta Caja M (24×30×20 cm / 5 kg)` · veredicto de arriba |
| `boxFit` con la tier Caja M | `sendable:true` · caja 20 × 25 × 15 / 0.8 → `selectedCategory: Caja Paquete M (1093)` |
| Emisión **ÚNICA** `POST /shipping/shipments/%231732/emit-guide {"carrier":"shalom"}` | **201** · `{"success":true,"guideNumber":"105143111","securityCode":"PC3K","costPen":13,"emissionSource":"courier_api","persisted":true}` |
| Payload real del portal (log del servidor) | `[SHALOM] Bulto del envío: 20 × 25 × 15 cm / 0.8 kg → categoría «Caja Paquete M» (tipo 1093)` |
| BD | guía `105143111` · PIN `PC3K` · `shipping_ose_id = '108614515'` (**TEXT**) · `shipping_document_url = /api/shipping/shipments/#1732/courier-document` |
| Documento | `GET …/courier-document` → **200 · `application/pdf` · 536 269 bytes** (`shalom-105143111.pdf`, `%PDF-`, servidor → rótulo del portal) |
| Portal sin sesión/token (probe externo) | `GET /rotulo/pdf/108614515` → **302** a login · `POST /rotulo/token` → **419** (Page Expired): el token solo vive en el servidor |
| Sesión Shalom | expiró (401) y se **restauró automáticamente** con `POST /shipping/couriers/shalom-session/capture` → `ok:true` (`/shipping/couriers/session` → `shalom.ok=true`) |

## Seguimiento (T19/T25)

| Courier | Fuente | Estado vivo 2026-11-24 |
|---------|--------|------------------------|
| Shalom | `GET /service-orders/shipments/tracking` → si no, `GET /service-orders/shipments/history` (con ventana de fechas) | Ambas con `items: []` → `available:false` + `diagnostics.sourcesTried` (lista real, cero eventos inventados). |
| Olva | `GET tracking.olvacourier.com/v1/tracking` → `wp-admin/admin-ajax.php?action=olva_get_tracking` | `/v1/tracking` → **404** (HTML); `admin-ajax` → `{"success":false,"data":{"msg":"No se encontró información para el criterio proporcionado."}}` para `46003610-26` y variantes (`46003610`, `26-46003610`, `46003610-2026`). El portal `?q=46003610-26` devuelve `trackingData:null`. → `available:false`. |
| Olva (registro/extranet) | `service-registro-envios-prod.olvacourier.com` · `wap.olvacourier.com/OlvaERP-Extranet` | Registro **sin** ruta de tracking (404 en `/v1/tracking`, `/v1/shipment/tracking`, swagger) y sin tracking en los bundles del portal. Extranet JSF tras login (`JSESSIONID` OK) sin ruta de consulta documentada (404 en `consulta.xhtml`, `tracking.xhtml`, `remito.xhtml`). |

## Descarga del documento de la courier (F4)

- `GET /api/shipping/shipments/:orderNumber/courier-document` (implementado en
  `shipping.controller.ts`): Olva devuelve el PDF real persistido;
  **Olva #1727 → 200 · `application/pdf` · 4085 bytes · `%PDF-1.7` (3 páginas)**.
- Shalom: pide `POST /rotulo/token {ose_id}` con la sesión del servidor y baja
  `GET /rotulo/pdf/{ose_id}?token=…`; sin OSE id resoluble → **404 honesto**
  `SHALOM_OSE_ID_UNAVAILABLE` (nunca un rótulo con id inventado). El token
  firmado jamás se registra en logs (solo estado/tipo/tamaño).
