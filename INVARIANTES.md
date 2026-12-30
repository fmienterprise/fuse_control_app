# Invariantes: esto no se rompe nunca

> ## ✅ APROBADA POR EL USUARIO (2026-12-29)
>
> Las 9 filas de abajo están **aprobadas por el usuario tal como están
> escritas** (orden: «LAS INVARIANTES, HAZLA TODOS ES CORRECTO»). Fueron
> deducidas del código por el guardián de test adversarial (modo `iniciar`)
> sobre `bdb6abf`. **El usuario es la autoridad de qué es intocable**:
> cambiar o quitar una fila aprobada requiere la etiqueta
> `cambio-invariantes-aprobado`, igual que añadir invariantes nuevas.
>
> La columna «Estado en bdb6abf» documenta qué encontró la verificación contra
> el código en este árbol (no es un juicio del usuario).

Cada fila es una promesa al usuario con su test. Cambiar o quitar una requiere aprobación humana
(etiqueta `cambio-invariantes-aprobado`).

| ID | Promesa (como la diría un usuario) | Test | Origen | Estado en bdb6abf (verificado) |
|---|---|---|---|---|
| INV-001 | «Un pedido ya despachado (DISPATCHED, DELIVERED_STORE o con despacho DC01) jamás ofrece regenerar ni re-emitir guía.» | tests/invariantes/pedido-despachado-no-regenera-guia.test.ts | bug real TK08-1118/#1821 (T37) | VIOLADO en bdb6abf: `btn-regenerate-guide` y el aviso «Volver a generar guía» solo se gatean con `canEmitWithSelectedCarrier` (page.tsx:6357-6372), sin check de flujo; el servidor tampoco rechaza el re-emite aquí. `main` ya lo arregla fuera de este árbol (f45505d + 02ead08). |
| INV-002 | «Una sesión vencida del courier nunca se reporta como documento expirado.» | tests/invariantes/sesion-vencida-no-es-documento-expirado.test.ts | bug real TK08-1118/#1821 (T37) | VIOLADO en bdb6abf: `COURIER_DOCUMENT_EXPIRED_RE = /expir\|expired\|vencid\|caduc/i` (courier-document.ts:33) clasifica «sesión vencida» como `documento_expirado`. `main` ya lo arregla fuera de este árbol (f45505d). |
| INV-003 | «El detalle de una venta nunca rompe la pantalla, con cualquier dato que devuelva la API (nulos, números donde se espera texto, fallos de red al recargar).» | tests/invariantes/detalle-venta-no-rompe.test.ts | bug real producción bdb6abf (T35) + hallazgo de este pase | VIOLADO en bdb6abf (y en main): el useEffect de cotización Shalom (page.tsx:2616-2650) corre con un scope en TDZ cuando `notFound=true` y `order` ya está cargado → `ReferenceError: Cannot access 'envioCarrier' before initialization` → pantalla rota. Ver adversarial-report.md (alta). |
| INV-004 | «Cada escritura de un pedido queda consistente entre orders_journal, orders y order_shipments: o se escriben juntas o no se escribe nada.» | tests/invariantes/escrituras-pedido-consistentes.test.ts | regla de negocio / migración F1 (traspaso L25-L30) | CUMPLE en lo esencial: `writeTypedState` (dual-write-orders.service.ts:561) es la única escritura tipada y comparte el mismo mapa que backfill/paridad/contract-guard. Pendiente de probar con BD (pg-int). |
| INV-005 | «Una venta cobrada en Shopify entra al sistema exactamente una vez, aunque el webhook llegue dos veces.» | tests/invariantes/venta-shopify-una-vez.test.ts | regla de negocio / webhooks | CUMPLE en lo esencial: `ingest-paid-order.use-case.ts:241` corta con `findByShopifyOrderId` antes de insertar; `Order.shopifyOrderId` y `orders_journal.shopifyOrderId` son `@unique` (schema.prisma:155,309). Carrera concurrente webhook+webhook no probada (sospecha, ver informe). |
| INV-006 | «Un usuario desactivado pierde el acceso de inmediato.» | tests/invariantes/usuario-desactivado-acceso-inmediato.test.ts | seguridad | VIOLADO en bdb6abf: el login bloquea `isActive=false` (login.use-case.ts:32) pero `JwtTokenAdapter.verifyToken` solo decodifica el JWT sin consultar la BD (jwt-token.adapter.ts:20-31) y `JwtAuthGuard` no revalida → una sesión vigente sigue sirviendo hasta `expiresIn: '12h'` (auth.module.ts:28). |
| INV-007 | «Nunca se muestra una guía, PIN o clave que no venga real de la courier: cero datos simulados.» | tests/invariantes/datos-courier-reales.test.ts | regla de negocio (T28/T17) | CUMPLE en lo esencial: `realPin`/`realShalomClave` solo leen columnas reales y el estado vacío es honesto (page.tsx, bloque tras `const hasRealGuide`); `emit-guide` devuelve el error crudo de la courier y jamás inventa guía/PIN (GUIDE_ALREADY_EMITTED en emit-guide.flow-action.ts:407). |
| INV-008 | «Los botones destructivos (anular despacho, reemitir) solo aparecen en Web 49/50 y con `canSwapOrReissue`.» | tests/invariantes/invariante-008-cambio-contrato.test.ts + apps/web/src/app/(dashboard)/sales/view/naysha-invariants.test.ts (Chain 6) | regla de negocio / Naysha Chain 6 | CUMPLE: test existente en verde en este árbol (2/2); test propio en `tests/invariantes` añadido el 2026-12-29 (verde, sabotaje verificado). |
| INV-009 | «El total de una venta siempre lo recalcula el backend; el navegador nunca envía montos calculados.» | tests/invariantes/total-recalculado-servidor.test.ts | F5 hallazgo #1 (42037b1) | CUMPLE en lo esencial: el total y las tarifas viven en `apps/api` (courier-tariffs, free-shipping, total recalculado); el front solo muestra lo que devuelve la API. |

---

## Cómo se prueban

- `bash .adversarial/gate.sh invariantes` → `node --test 'tests/invariantes/**/*.test.ts'` (node:test, sin dependencias: leen el fuente o lógica pura, igual que `hooks-order.test.ts`).
- Un test que solo pasa con un arreglo aún no aplicado queda **pendiente/fallando**, nunca se debilita (sin `skip`, sin borrar aserciones).
- Sabotaje obligatorio: cada regla crítica se verifica introduciendo la violación en una **copia scratch** del archivo (fuera del worktree) y comprobando que el test la detecta.
