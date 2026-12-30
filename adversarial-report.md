# Pase adversarial — init (modo `iniciar`) + primer `atacar` sobre `bdb6abf`

Árbol atacado: `bdb6abf` (fix T35: hooks-order + `String()` en
`apps/web/src/app/(dashboard)/sales/view/page.tsx`, y `Cache-Control: no-store`
en `apps/web/next.config.js`). Worktree `/tmp/wt-adversarial`, local, sin
contacto con producción.

> **Aviso de base:** durante el pase, `main` avanzó 2 commits **fuera de mi
> worktree**: `f45505d` (sesión≠documento expirado + `ORDER_ALREADY_DISPATCHED`)
> y `02ead08` (gate de regeneración de guía en pedidos cerrados) — el T37. No
> están en `bdb6abf`. Los tests INV-001/INV-002 están rojos en mi base y se
> verificaron **en verde** contra esas versiones con diferenciales en espejos
> scratch (mktemp, `git show` solo-lectura, sin cambiar de rama).

## Informe adversarial
**Veredicto:** BLOQUEAR
**Casos probados:** 44 (+7 sabotajes, 2 fix-sims, 2 diferenciales sobre main)

### Fallos reproducidos

| Gravedad | Qué vería el usuario | Cómo reproducirlo | Test |
|---|---|---|---|
| **alta** | Pantalla rota («Application error») en `/sales/view?uuid=…`: tras un fallo transitorio de recarga (API caída, 401 de sesión, timeout) con el pedido ya cargado, el siguiente refresco exitoso lanza `ReferenceError: Cannot access 'envioCarrier' before initialization` dentro del useEffect de cotización Shalom → React desmonta la página | Estado alcanzable: `refreshData()` falla → `setNotFound(true)` con `order` sin limpiar (page.tsx:1373/1390/1436; `setNotFound(false)` no existe); después cualquier refresco que cambie `order`/`shipment` re-dispara el efecto (page.tsx:2616-2650) en un render que salió temprano en `if (notFound)` (page.tsx:2685) antes de `const envioCarrier` (page.tsx:2803). Ruta real: polling de 3 s de `waitingOlvaExtension` (page.tsx:1520) u otra llamada a `refreshData` (13 call sites) | `tests/invariantes/detalle-venta-no-rompe.test.ts` — **ROJO a propósito** (especificación ejecutable del corrector). Repro dinámico con el texto REAL del callback ×2 → `ReferenceError: Cannot access 'envioCarrier' before initialization`; control `order=null` en verde |
| **alta** (seguridad) | Un usuario **desactivado** (`users.isActive=false`) sigue operando la app con su sesión vieja hasta 12 horas después de ser desactivado | `JwtTokenAdapter.verifyToken` (jwt-token.adapter.ts:20-31) solo decodifica el JWT sin tocar la BD; `JwtAuthGuard` no revalida `isActive`; solo el login lo comprueba (login.use-case.ts:32). `expiresIn: '12h'` (auth.module.ts:28) | `tests/invariantes/usuario-desactivado-acceso-inmediato.test.ts` — **ROJO a propósito**; control (login bloquea inactivos) en verde |
| **media** | Después de un fallo transitorio de recarga, la pantalla queda **permanentemente** en «No se encontró el pedido solicitado» para un pedido que sí existe y está cargado (y ese estado es además el disparador del fallo de arriba) | `setNotFound` solo recibe `setNotFound(true)` (page.tsx:1373,1390,1436); ninguna ruta lo limpia | `tests/invariantes/detalle-venta-no-rompe.test.ts` — **ROJO a propósito** |
| **media** | Un pedido ya despachado (DISPATCHED/DELIVERED_STORE/DC01) con documento de courier expirado/no disponible ofrece el botón **«Volver a generar guía»**; el servidor en `bdb6abf` tampoco tiene el rechazo `ORDER_ALREADY_DISPATCHED` (depende del guard genérico `GUIDE_ALREADY_EMITTED`) | page.tsx:2827 (`expiredGuideNotice` sin gate de despacho) + page.tsx:6355 (botón gateado solo con `canEmitWithSelectedCarrier`); emit-guide.flow-action.ts sin check de despacho | `tests/invariantes/pedido-despachado-no-regenera-guia.test.ts` — **ROJO en esta base; VERDE sobre los fixes de main** (diferencial ejecutado) |
| **media** | El portal courier responde «sesión vencida / session expired / 401» y el sistema lo reporta como **«documento expirado»** de la guía, ofreciendo regenerar cuando lo que hay que hacer es reimportar la sesión | `isExplicitCourierDocumentExpiry` (courier-document.ts:33-38) usa `/expir\|expired\|vencid\|caduc/i` sin distinguir sujeto: «La sesión ha expirado» clasifica como `documento_expirado` | `tests/invariantes/sesion-vencida-no-es-documento-expirado.test.ts` — **ROJO en esta base; VERDE sobre el fix de main** (diferencial ejecutado, corre la función real) |

### Estado final de los 11 tests (gate `invariantes` + gate `adversarial`)

| # | Archivo | Estado | Por qué |
|---|---|---|---|
| 1 | tests/invariantes/detalle-venta-no-rompe.test.ts | **ROJO (2 tests)** | Fallos reales A1 (TDZ, alta) y A2 (notFound sin limpiar, media) en bdb6abf **y en main** — especificación del corrector. Control order=null en verde |
| 2 | tests/invariantes/pedido-despachado-no-regenera-guia.test.ts | **ROJO (2 tests)** | INV-001 no está en este árbol (T37 vive en main). Diferencial: **VERDE (2/2)** con los fixes de main; sabotaje del fix → vuelve a rojo |
| 3 | tests/invariantes/sesion-vencida-no-es-documento-expirado.test.ts | **ROJO (1 test)** | INV-002 no está en este árbol. Diferencial: **VERDE (2/2)** con el fix de main; sabotaje del fix → vuelve a rojo. Control (expiración real) en verde |
| 4 | tests/invariantes/usuario-desactivado-acceso-inmediato.test.ts | **ROJO (1 test)** | D3 real: verifyToken/JwtAuthGuard no revalidan `isActive` (12 h de gracia). Fix-sim en espejo → **VERDE (2/2)**: responde al arreglo |
| 5 | tests/invariantes/escrituras-pedido-consistentes.test.ts | **VERDE (3/3)** | writeTypedState único (10 flow-actions), mapa compartido backfill/paridad, contract-guard exportado |
| 6 | tests/invariantes/venta-shopify-una-vez.test.ts | **VERDE (2/2)** | idempotencia previa al insert + `shopifyOrderId @unique` en ambas tablas |
| 7 | tests/invariantes/datos-courier-reales.test.ts | **VERDE (3/3)** | PIN/clave/guía solo de columnas reales, sin generadores |
| 8 | tests/invariantes/total-recalculado-servidor.test.ts | **VERDE (3/3)** | total recalculado por el servidor; los 2 quote fetch envían solo parámetros, nunca montos |
| 9 | tests/adversarial/bdb6abf-efecto-shalom.test.ts | **VERDE (4/4)** | hooks tras los guards = 0, deps completas, cancelación en los 4 fetch en vuelo |
| 10 | tests/adversarial/bdb6abf-ficha-flete.test.ts | **VERDE (2/2)** | matriz de 15 entradas reales/corruptas: sin crash ni basura con el `String()` aplicado |
| 11 | tests/adversarial/bdb6abf-cache-control.test.ts | **VERDE (2/2)** | clases de ruta HTML→no-store; `/_next/static` y `/api`→excluidos (config ejecutada) |

Totales: **invariantes 20 tests → 14 verdes / 6 rojos** (los 6 rojos son los
fallos reales de la tabla anterior); **adversarial 8 tests → 8 verdes**.

### Casos probados (ordenados por probabilidad × daño)

**A. Efecto Shalom / orden de hooks / vida del fetch (12)** — 7 ejecutados, 5 por análisis:

1. `notFound=true` + `order` cargado + cambio de deps → TDZ en el efecto → **FALLA (alta)** [test #1 rojo; repro dinámico ×2].
2. Fallo transitorio de `refreshData` → pantalla «pedido no encontrado» permanente → **FALLA (media)** [test #1 rojo ×2].
3. Ruta de alcance: `waitingOlvaExtension` refresca cada 3 s (page.tsx:1520) — un fallo y un éxito consecutivos disparan el 1 → **FALLA (misma raíz)** [13 call sites de refreshData verificados].
4. Primera carga `order=null` → pedido cargado: nº de hooks estable → **PASA** [test #9, y `hooks-order.test.ts` del repo 2/2].
5. `notFound` con `order=null` → el efecto sale antes de tocar `envioCarrier` → **PASA** [control del test #1].
6. Unmount con fetch en vuelo: `cancelled`/`alive` en Shalom, auth/me, evidencia y courier-doc → **PASA** [tests #9].
7. Deps `[order, courierChoice, shipment, zonaChoice, bultoChoice]` cubren los orígenes → **PASA** [test #9].
8. Cambio de courier/bulto/zona con la petición en vuelo → cleanup cancela → **PASA** [test #9].
9. Navegación rápida A→B sin remount (`useEffect([])`, page.tsx:1440) → pantalla con datos del pedido anterior → **SOSPECHA** (requiere navegador; ver «Lo que no se probó»).
10. Doble clic en una acción → dos `refreshData()` concurrentes sin lock → carrera fallo→éxito que dispara el 1 → **SOSPECHA** (carrera no determinista).
11. Al pasar a un pedido recojo, el efecto hace `return` sin limpiar `shalomTariffPen` → tarifa del pedido anterior → **SOSPECHA (baja)**.
12. Cada refresh cambia la identidad de `order` → re-POST `/api/shipping/quote` sin cambios reales → **SOSPECHA (baja, carga)**.

**B. `String()` de `fichaFleteRaw` (15)** — bloque real extraído de page.tsx:2935-2940, test #10:

13. `quoteTariffPen=22` (JSONB numérico, el crash previo) → `S/ 22.00` → **PASA**.
14. `'22'` → `S/ 22.00` → **PASA**. 15. `'S/ 16.00'` → igual → **PASA**. 16. Rango `'S/ 13.00 – 16.00'` → preservado → **PASA**.
17. `'22.5'` → `S/ 22.50` → **PASA**. 18. `' 22 '` → `S/ 22.00` → **PASA**. 19. `'0'` → `S/ 0.00` → **PASA**.
20. `''` → manda la vigente (documentado) → **PASA**. 21. `null` → manda la vigente → **PASA**. 22. recojo → `S/ 0.00` → **PASA**.
23. `0` numérico → cae a la tarifa vigente (¿es un valor real? → sospecha) → **sin crash**.
24. objeto JSONB → `[object Object]` en pantalla (corrupción; sospecha baja) → **sin crash**.
25. `true` → `true` (sospecha baja) → **sin crash**. 26. `'22,50'` → crudo sin `S/` (baja) → **sin crash**.
27. `quote.amount` indefinido → `undefined` en pantalla; no alcanzable hoy → **sin crash, sospecha**.

**C. `Cache-Control` en `next.config.js` (18)** — `headers()` real ejecutado, test #11:

28-35. `/overview`, `/sales`, `/sales/view`, `/sign-in`, `/no-existe` (404), `/`, `/favicon.ico`, `/manifest.json` → **reciben `no-store` → PASA**.
36-41. `/_next/static/chunks/*`, `/_next/image`, `/_next/static/media/*`, `/api/sales/orders`, `/api/health`, `/api/shipping/quote` → **excluidos → PASA**.
42. Bordes sin aserción de semántica (matcher real de Next): `/_next`, `/api` solos, `/API/…`, `/Sales` → **constancia registrada**.

**D. Invariantes sembradas:** 43. INV-001 front → FALLA (rojo); 44. INV-001 servidor → FALLA (rojo); 45. INV-002 (5 aserciones, función real) → FALLA (rojo); 46. INV-006 → FALLA (rojo). INV-004/005/007/009 → cumplen (verdes).

### Sospechas y preguntas

- **¿Corrige el usuario los 2 tests preexistentes en rojo?** `bash .adversarial/gate.sh tests` termina en exit 1 por dos fallos **previos a bdb6abf** (así los documenta su propio commit): (a) `delivery-payment.test.ts` «RT LN» prohíbe `order.documentTypeId === 49`, pero `naysha-invariants.test.ts` (Chain 6) **exige** ese patrón en el gate de botones destructivos — aserciones contradictorias; (b) `voided-sale.test.ts` espera `data-testid="btn-convert-rt-to-shipping"` y no aparece. No los toqué (atacar no arregla; tests existentes intocables).
- **`JWT_SECRET`:** los specs del API compilan `AuthModule` y exigen la variable (fallo ambiental observado: `analytics.module.spec.ts`). Con `JWT_SECRET` definido → **199/199 suites, 1723/1723 tests verdes**. Publicado en `.github/actions/preparar/action.yml` (`$GITHUB_ENV`, valor de prueba solo-CI). ¿Exportan los devs `JWT_SECRET` al correr `pnpm test` local?
- **`main` adelantó 2 commits (T37) fuera de mi worktree** — ¿rebase o el orquestador los trae al merge? Los tests INV-001/002 quedan rojos en `bdb6abf` y verdes sobre `main`.
- **Navegación sin remount** (caso 9): cambiar `?uuid=` no re-ejecuta `refreshData` (deps `[]`). ¿Se produce en el flujo real (back/forward)? Requiere Playwright.
- **`quoteTariffPen=0` numérico** (caso 23): ¿puede el backend persistir 0 (envío gratis) y esperamos `S/ 0.00` en vez de la tarifa vigente?
- **Archivos `/public` con `no-store`:** favicon/manifest se re-descargan en cada visita (baja, perf). ¿Se acepta?
- **Atomicidad INV-004:** `writeTypedState` escribe `order` y `order_shipments` con statements secuenciales (sin `$transaction`); un fallo a mitad dejaría divergencia hasta la próxima escritura/paridad. Requiere BD (pg-int) para decidir — no es un fallo reproducido aquí.
- **INV-005 carrera concurrente:** doble webhook simultáneo — `@unique` rechaza la segunda fila, pero no se probó qué responde la API en ese caso (requiere BD).
- **INV-001 server:** un pedido despachado sin `shipping_guide_number` persistido pasaría el guard genérico `GUIDE_ALREADY_EMITTED`; el rechazo `ORDER_ALREADY_DISPATCHED` (fix de main) lo cierra.

### Reglas que los tests no protegen (sabotaje)

Ocho violaciones deliberadas en **espejos scratch mktemp** (`/tmp/gw4-mirror-*`,
la app jamás se tocó), ejecutadas contra los tests YA COMPARTIDOS; ninguna
siguió en verde:

| # | Sabotaje (espejo) | Test | Resultado |
|---|---|---|---|
| S4' | Gate `!guideRegenerationBlocked` borrado del fix de main | #2 pedido-despachado | **ROJO** (verde→rojo) |
| S5' | Chequeo `isCourierSessionFailure` borrado del fix de main | #3 sesion-vencida | **ROJO** (verde→rojo) |
| S6 | flow-action que escribe fuera de `writeTypedState` | #5 escrituras | **ROJO** (verde→rojo) |
| S7 | Sin consulta de idempotencia previa (`findByShopifyOrderId` retirada) | #6 venta-shopify | **ROJO** (verde→rojo) |
| S8 | Servidor usando `body.recalculatedTotalPen` (total del cliente) | #8 total-recalculado | **ROJO** (verde→rojo) |
| S9 | `String()` eliminado del `fichaFleteRaw` | #10 ficha-flete | **ROJO** (los 2 tests) |
| S10 | Regla `Cache-Control: no-store` borrada de next.config.js | #11 cache-control | **ROJO** (los 2 tests) |
| S11 | Efecto Shalom devuelto tras los early returns (revierte T35) | `hooks-order.test.ts` del repo | **ROJO** (test 1) |

**Fix-sims (los rojos no son vacíos):** INV-003 con el callback protegido por
`notFound` → el test TDZ pasa en verde (el de notFound-sin-limpiar sigue rojo:
violation distinta); INV-006 con `isActive` en `verifyToken` → verde (2/2).
**Diferenciales sobre main:** INV-001 e INV-002 → verdes (2/2 cada uno) con
`02ead08`+`f45505d` aplicados en espejo.

También se ejecutó el `gate.sh` como runner: fase inválida → usage exit 2;
fase `adversarial` sin tests → aviso y exit 0; `guard.sh` con base sin
configuración → «primera instalación» exit 0; base inexistente → exit 1.

### Estado de los gates (comandos pedidos, salida observada)

- `bash .adversarial/gate.sh invariantes` → **exit 1** (ROJO por diseño: los
  6 fallos reales de arriba):
  ```
  + node --test 'tests/invariantes/**/*.test.ts'
  ℹ tests 20
  ℹ pass 14
  ℹ fail 6
  ```
  Rojos exactos: INV-001 front, INV-001 servidor, INV-002, INV-003 TDZ,
  INV-003 notFound-sin-limpiar, INV-006. Log: `/tmp/gw4-gate-inv.log`.
- `bash .adversarial/gate.sh tests` → **exit 1** (preexistente + entorno, sin
  relación con los 11 tests nuevos):
  ```
  apps/web test: ℹ tests 112
  apps/web test: ℹ pass 110
  apps/web test: ℹ fail 2
  apps/web test: ✖ RT LN (documento 51) se trata como recojo y una venta BSale sin flujo no ofrece envío
  apps/web test: ✖ behavior: active emitted and pre-emission detail controls preserve their distinct behavior
  [ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL] @fuse/web@1.0.0 test: `node --test 'src/**/*.test.ts'`
  ```
  (api jest arrancó y fue abortado por el fail-fast de pnpm al fallar web;
  corrido por separado: 1 suite en rojo por `JWT_SECRET` ausente → **199/199
  con la variable**). Log: `/tmp/gw4-gate-tests-final.log`.
- `bash .adversarial/gate.sh adversarial` → **exit 0**, `tests 8 / pass 8 /
  fail 0` (log `/tmp/gw4-gate-adv.log`).

### Lo que no se probó y por qué

- **Render real con React ejecutando `useEffect`** (crash completo en navegador): `renderToStaticMarkup` (harness del repo) no ejecuta efectos y añadir `react-test-renderer`/jsdom mutaría dependencias (prohibido). Sustituido por el repro dinámico con el código real; la verificación en navegador queda para Playwright.
- **`next build` / `next start` y respuestas HTTP reales**: sin servidor Next en este pase. Queda sin verificar en runtime: que `no-store` gane sobre el `s-maxage` de Next en HTML prerenderido, que aplique a 404/redirects y el case-sensitivity del matcher.
- **Suite API completa dentro del gate**: `pnpm test` aborta `apps/api` al fallar `apps/web` (fail-fast de pnpm); se corrió por separado (199/199 con `JWT_SECRET`).
- **Doble clic/cursores de red** (caso 10) y **carreras webhook** (INV-005): sin entorno determinista de red.
- **Sin Docker/BD**: nada de pg-int; INV-004 (atomicidad) e INV-005 (carrera) solo verificados por lectura de código.

## Addendum 2026-12-29 — invariantes aprobadas por el usuario (cobertura 9/9)

El usuario aprobó las 9 invariantes de `INVARIANTES.md` tal como están escritas
(«LAS INVARIANTES, HAZLA TODOS ES CORRECTO»): todas pasan de «PROPUESTA —
PENDIENTE DE CORRECCIÓN DEL USUARIO» a **APROBADA POR EL USUARIO (2026-12-29)**.

- **Cobertura 9/9:** cada invariante tiene test ejecutable en `tests/invariantes/`
  (uno por fila). INV-008 (gates de los botones destructivos, Naysha Chain 6)
  estrenó `tests/invariantes/invariante-008-cambio-contrato.test.ts` (verde):
  protege por `data-testid` los gates reales de `btn-convert-rt-to-shipping`
  (Web 49 + canSwapOrReissue), `btn-convert-shipping-to-rt` (Web 50 +
  canSwapOrReissue), `btn-swap-or-reissue` (canSwapOrReissue) y
  `btn-void-dispatch-and-revert` (showVoidDispatchButton → canVoidDispatchAndRevert).
- Suite completa `node --test 'tests/invariantes/**/*.test.ts'` → **23/23 verdes**
  sobre f70f924 (antes: 20/20 + el test nuevo).
- Sabotajes verificados en copias scratch (`/tmp/inv-sab-OUHqnX`, fuera del
  worktree, la app jamás se tocó): verde → rojo en los 3 — INV-008 (retirado
  `&& canSwapOrReissue` del gate Web 49), INV-005 (eliminada la consulta
  `findByShopifyOrderId` previa al insert), INV-009 (servidor leyendo
  `body.recalculatedTotalPen`).
- Alcance INV-008 reportado al orquestador: la lectura «Web 49/50 +
  canSwapOrReissue» cubre los botones void↔reissue que gatea la Chain 6 (los
  que nombra la fila); `btn-void-dispatch-and-revert` («Anular DC01») se gatea
  con `canVoidDispatchAndRevert` (ADMIN + estado final de flujo, pinneado por
  `sales-view-helpers.test.ts`) — estrecharlo a 49/50 + canSwapOrReissue
  requeriría `cambio-invariantes-aprobado` porque lo haría inalcanzable en su
  caso de uso.

---

- T43 (S1) — Guardián test-adversarial: init (.adversarial/, INVARIANTES.md, gate, CI) + batería adversarial sobre bdb6abf
