# Fase 4 — `orders_journal_contract` (Contract)

> ## ⚠️ NOT YET APPLIED — NO EJECUTADA EN NINGUNA BASE DE DATOS
>
> Esta migración **no se ha corrido en `fuse-prod`, ni en dev, ni en ningún
> entorno**. Está commiteada como artefacto probado y auto-guardado. Aplicarla
> es una **decisión del usuario** sobre la base real. `guardian_db.py` la
> clasifica como migración `expand-contract` (anotación
> `-- expand-contract: phase-4-contract`).

## Qué hace

1. **DO block auto-guardado** (líder, antes de cualquier DROP): lanza
   `RAISE EXCEPTION` y aborta la transacción completa de la migración salvo
   que se cumplan **(a)** y **(b)** más abajo.
2. `ALTER TABLE orders_journal DROP COLUMN …` de las **44 columnas** legadas
   del mapa §4.2 (lista exacta en `CONTRACT_DROP_COLUMNS` de
   `apps/api/src/modules/sales/application/dual-write-orders.service.ts`).
   **No toca** las 24 columnas de la keep-list (`CONTRACT_KEEP_COLUMNS`):
   núcleo fiscal (`id`, `salesId`, `shopifyOrderId`, `orderNumber`, `source`,
   `channel`, `documentTypeId`, `bsaleDocumentId`, `bsaleSerialNumber`,
   `sellerId`, `state`, `grossTotalPen`, `shippingServiceVariantId`,
   `customerName`, `errorCode`, `reviewContext`, `paidAt`, `shopifyCreatedAt`,
   `createdAt`, `updatedAt`), `customer_phone` y el trío
   `customerDniRuc`/`customer_document_type`/`customer_document_number`.
3. Índices DB-09 aditivos sobre las FK hijos de `orders_journal`
   (`order_lines.orderJournalId`, `reconciliation_attempts.orderJournalId`).

## Lógica de las guardias (qué aborta el DROP y por qué)

El DO block fue **generado** por `generateContractGuardSql()` desde el mismo
mapa §4.2 que backfill, dual-write y paridad; `apps/api/scripts/contract-guard.spec.ts`
unitiza esa generación y exige que este archivo contenga el DO block **byte a
byte** (la migración nunca corre en tests).

- **(a) Conteos** — `count(orders) = count(orders_journal)` (toda fila legada
  tiene su orders; la paridad lo exige como `missing-order`) y
  `count(order_shipments) = count(legado con datos de logística)` (mismo
  predicado que `hasShipmentData`: 33 columnas `IS NOT NULL` + los booleanos
  `delivery_choice_conflict`/`shipping_dispatch_retry` en `TRUE`). Un backfill
  a medias o un espejo caído aborta.
- **(b) 41 consultas de violación** (cubren las 44 columnas): por cada
  columna dropeada, cuenta filas donde el dato legado **no está presente,
  idéntico, en su hogar nuevo §4.2** (`orders.*` / `order_shipments.*` /
  claves de `destination`/`quote`/`fraud_hold_meta` JSONB). Cualquier cuenta
  `> 0` lanza `RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: … (% filas)'`.
  - Texto → igualdad exacta tras `NULLIF(TRIM(…))` (la normalización
    `emptyToNull` del mapa). `customer_instagram`/`seller_name` se comparan
    contra el `COALESCE` §2.1; los códigos courier contra las ramas exactas
    de `mapCourierCodes` (Shalom / 4 dígitos).
  - Timestamps → **presencia** del valor (`IS NOT NULL` / `IS NULL`): el
    `TIMESTAMP(3)` legado y el ISO/TZ del modelo nuevo no garantizan
    representación idéntica; sí valor no ausente.
  - `shipping_document_url` → **estricto**: todo valor no nulo debe estar en
    `order_shipments.document_storage_key`. Un `data:application/pdf;base64`
    o una URL courier `/api/…` que aún no fue migrada a storage **aborta el
    DROP** (cero pérdida, L2). Tras correr `extract-shipping-pdfs.ts --apply`
    los `data:` pasan a referencias `shipping-docs/` y el guardia los acepta.

## Precondiciones antes de aplicarla (runbook)

1. **Paridad cero**: `pnpm exec ts-node scripts/backfill-orders-shipments.ts
   --apply` y luego `pnpm exec ts-node scripts/verify-orders-parity.ts` con
   **exit 0 / 0 discrepancias** (precondición de producción de la Fase 3/L6).
   Sin eso, el DO block (a) aborta.
2. **Backup**: hacer **backup** completo de la base (`pg_dump`) antes de
   cualquiera intento. El `DROP COLUMN` es irreversible: el rollback real es
   restaurar el backup.
3. **Documentos**: resolver `shipping_document_url` (paso 1 + las URLs
   relativas `/api/…` medidas en la auditoría: 39 `data:` + 36 URLs) — si
   queda algún valor sin hogar nuevo, el guardia (b) aborta.
4. **Código desplegado**: la Fase 4 retire el dual-write (el espejo
   `SELECT`s las 68 columnas legadas y fallaría tras el DROP) — desplegar el
   código de esta fase ANTES de aplicar la migración.
5. **Escrituras duales y lecturas kept-on-legacy**: tras la Fase 4-b, TODA
   columna dropeada que una ruta escribe ya tiene su gemelo tipado
   (`writeTypedState` §4.2 en `dual-write-orders.service.ts`, que relee la
   fila legada YA escrita): el modelo tipado recibe cada hecho con el mismo
   valor, así que paridad y guardias de arriba siguen satisfacibles. El
   legado SIGUE escribiéndose (dual documentado) porque lo leen
   kept-on-legacy: `seller_name`/`customer_instagram`/`delivery_branch_found`
   en `get-orders`/`get-order-detail`, `shipping_document_url` (DB-02),
   `loadFullFlowOrder` (snapshot previo de revert/switch/void),
   `loadDeliveryChoices` (shipment-mapper), `readShippingFlowState`
   (bsale-void-guard/polling), `prevContact` (update-customer) y los
   read-backs de `prepare`/`persistGuideRecord`/`getFraudHold`. ANTES de
   aplicar el DROP hay que migrar esas lecturas al modelo tipado y retirar
   la mitad legada de los duales: tras el DROP, cualquier `UPDATE
   orders_journal` sobre una columna dropeada falla con `42703` y las
   lecturas degradan a `null` (ya tienen `try/catch`). Esta migración no se
   aplica hasta que el usuario lo decida.

## Cómo se aplicaría (decisión del usuario)

```bash
# desde fuse_app_web (tras backup + paridad 0):
pnpm db:deploy          # prisma migrate deploy
# o, en entornos con db push:
pnpm exec prisma migrate resolve --applied 20261224000001_orders_journal_contract
```

Si algún guardia falla, la transacción entera revierte y **no se dropea una
sola columna**; el mensaje del `RAISE` dice exacta columna y cuántas filas
fallan.
