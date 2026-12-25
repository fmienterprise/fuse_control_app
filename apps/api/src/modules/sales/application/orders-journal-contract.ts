import {
  LEGACY_ORDER_COLUMNS,
  LegacyOrderRow,
  SHIPMENT_SOURCE_COLUMNS,
  emptyToNull,
  hasShipmentData,
  mapCourierCodes,
} from './dual-write-orders.service';

/**
 * Fase 4 (T6) — CONTRACT del rediseño orders_journal: la partición del DROP
 * (§4.2) y las guardias del DO block auto-protegido de la migración
 * `20261224000001_orders_journal_contract`. Separado del mapa §4.2 por
 * tamaño (G-06); los consumidores lo importan vía re-export de
 * `dual-write-orders.service.ts`.
 */

// --- Fase 4 (T6) — CONTRACT: lista del DROP y guardias del DO block (§4.2) ---

/**
 * Columnas que el DROP de Fase 4 retira de `orders_journal` (§4.2): las 44
 * ADD-ONLY de `ADD_ONLY_SCHEMA_DDL` menos `customer_phone` (se conserva).
 * El trío `customerDniRuc`/`customer_document_type`/`customer_document_number`
 * NO se dropea: lo siguen leyendo/escribiendo rutas legadas que permanecen.
 */
export const CONTRACT_DROP_COLUMNS: readonly string[] = [
  'customer_address', 'customer_district', 'customer_province', 'customer_carrier_hint',
  'sales_channel', 'seller_name', 'fraud_hold', 'fraud_hold_reason', 'fraud_hold_by',
  'fraud_hold_at', 'fraud_hold_released_by', 'fraud_hold_released_at', 'shipping_flow_state',
  'shipping_tracking_snapshot', 'shipping_carrier', 'shipping_guide_number',
  'shipping_dispatch_serial', 'shipping_dispatch_retry', 'shipping_security_code',
  'shipping_document_url', 'shipping_emitted_at', 'shipping_emission_source',
  'shipping_ose_id', 'shipping_shalom_clave', 'quote_bulto', 'quote_zona',
  'quote_tariff_pen', 'delivery_mode', 'delivery_courier', 'delivery_branch_id',
  'delivery_branch_name', 'delivery_branch_address', 'delivery_branch_department',
  'delivery_choice_source', 'delivery_choice_conflict', 'delivery_branch_found',
  'delivery_address2_raw', 'delivery_latitude', 'delivery_longitude', 'customer_instagram',
  'delivery_zip', 'delivery_region', 'responsibleName', 'responsibleAt',
];

/**
 * Columnas que SIGUEN en `orders_journal` tras el DROP (24): el núcleo fiscal
 * declarado en `OrderJournal` + `customer_phone` (add-only conservado) + el
 * trío customer doc (buscador DNI, identidad BSale e ingestas siguen en él).
 */
export const CONTRACT_KEEP_COLUMNS: readonly string[] = [
  'id', 'shopifyOrderId', 'orderNumber', 'salesId', 'source', 'channel', 'state',
  'documentTypeId', 'shippingServiceVariantId', 'bsaleDocumentId', 'bsaleSerialNumber',
  'sellerId', 'customerDniRuc', 'customer_document_type', 'customer_document_number',
  'customerName', 'grossTotalPen', 'errorCode', 'reviewContext', 'paidAt',
  'shopifyCreatedAt', 'createdAt', 'updatedAt', 'customer_phone',
];

/** Una consulta de violación del DO block: cuenta filas cuyo dato legado NO
 * está presente (idéntico) en su hogar nuevo §4.2. */
export interface ContractGuard {
  /** Identificador estable (fixtures del spec de paridad). */
  id: string;
  /** Columnas LEGADO que cubre (toda la drop-list debe quedar cubierta). */
  columns: readonly string[];
  /** Hogar nuevo mapeado por §4.2 (`orders.x` / `order_shipments.y` / bloque JSONB). */
  target: string;
  /** `SELECT count(*) <fromWhere>` — legible para tests/README. */
  sql: string;
  /** `FROM ... WHERE ...` — el DO block hace `SELECT count(*) INTO v_count`. */
  fromWhere: string;
  /** Mensaje del RAISE EXCEPTION (sin el conteo, que se agrega como `%`). */
  message: string;
}

const jcol = (column: string): string =>
  /^[a-z0-9_]+$/.test(column) ? `j.${column}` : `j."${column}"`;

/** Normalización `emptyToNull` del mapa §4.2 en SQL (trim + vacío → NULL). */
const t = (expr: string): string => `NULLIF(TRIM(${expr}),'')`;

const FROM_ORDERS = 'FROM orders_journal j JOIN orders o ON o.sales_id = j."salesId"';
const FROM_SHIPMENTS =
  `${FROM_ORDERS} JOIN order_shipments s ON s.order_id = o.id`;

function guard(
  id: string,
  columns: readonly string[],
  target: string,
  fromWhere: string,
  message: string,
): ContractGuard {
  return { id, columns, target, fromWhere, sql: `SELECT count(*) ${fromWhere}`, message };
}

/** Dato legado no vacío → debe existir idéntico (ya normalizado) en el hogar. */
function textGuard(
  column: string,
  target: string,
  legacyExpr: string,
  newExpr: string,
  from: string,
  message: string,
): ContractGuard {
  return guard(
    column,
    [column],
    target,
    `${from} WHERE ${t(legacyExpr)} IS NOT NULL AND ${newExpr} IS DISTINCT FROM ${t(legacyExpr)}`,
    message,
  );
}

/**
 * Las 41 guardias (44 columnas) del DROP: una por hogar §4.2. Texto →
 * igualdad exacta; timestamps → presencia (TIMESTAMP(3) legado vs ISO/TZ
 * nuevo no garantizan representación idéntica, sí valor no ausente);
 * booleanos con default → igualdad solo donde el bloque nuevo existe.
 */
export function buildContractGuards(): ContractGuard[] {
  const g: ContractGuard[] = [];

  // --- orders: social 3 → 2 y fraude 6 → 2 ---
  g.push(
    textGuard(
      'sales_channel', 'orders.sales_channel',
      'j.sales_channel', 'o.sales_channel', FROM_ORDERS,
      'orders_journal.sales_channel ausente en orders.sales_channel',
    ),
  );
  const social = `COALESCE(${t('j.customer_instagram')}, ${t('j.seller_name')})`;
  g.push(
    guard(
      'social_handle', ['seller_name', 'customer_instagram'], 'orders.customer_social_handle',
      `${FROM_ORDERS} WHERE ${social} IS NOT NULL AND o.customer_social_handle IS DISTINCT FROM ${social}`,
      'orders_journal.seller_name/customer_instagram ausentes en orders.customer_social_handle',
    ),
  );
  g.push(
    guard(
      'fraud_hold', ['fraud_hold'], 'orders.is_fraud_held',
      `${FROM_ORDERS} WHERE j.fraud_hold IS DISTINCT FROM o.is_fraud_held`,
      'orders_journal.fraud_hold difiere de orders.is_fraud_held',
    ),
  );
  const metaText = (key: string, column: string): void => {
    g.push(
      guard(
        `fraud_hold_meta.${key}`, [column], `orders.fraud_hold_meta.${key}`,
        `${FROM_ORDERS} WHERE ${t(`j.${column}`)} IS NOT NULL AND o.fraud_hold_meta->>'${key}' IS DISTINCT FROM ${t(`j.${column}`)}`,
        `orders_journal.${column} ausente en orders.fraud_hold_meta.${key}`,
      ),
    );
  };
  metaText('reason', 'fraud_hold_reason');
  metaText('heldBy', 'fraud_hold_by');
  metaText('releasedBy', 'fraud_hold_released_by');
  const metaPresence = (key: string, column: string): void => {
    g.push(
      guard(
        `fraud_hold_meta.${key}`, [column], `orders.fraud_hold_meta.${key}`,
        `${FROM_ORDERS} WHERE j.${column} IS NOT NULL AND (o.fraud_hold_meta->>'${key}') IS NULL`,
        `orders_journal.${column} ausente en orders.fraud_hold_meta.${key}`,
      ),
    );
  };
  metaPresence('heldAt', 'fraud_hold_at');
  metaPresence('releasedAt', 'fraud_hold_released_at');

  // --- order_shipments: columnas relacionales ---
  const shipText = (column: string, newCol: string, legacyExpr = jcol(column)): ContractGuard =>
    textGuard(
      column, `order_shipments.${newCol}`, legacyExpr, `s.${newCol}`, FROM_SHIPMENTS,
      `orders_journal.${column} ausente en order_shipments.${newCol}`,
    );
  g.push(shipText('shipping_flow_state', 'flow_state'));
  g.push(shipText('delivery_mode', 'delivery_mode'));
  g.push(shipText('shipping_carrier', 'carrier'));
  g.push(shipText('shipping_guide_number', 'guide_number'));
  g.push(shipText('shipping_ose_id', 'courier_ose_id'));
  g.push(shipText('shipping_emission_source', 'emission_source'));
  g.push(shipText('shipping_dispatch_serial', 'dispatch_serial'));
  g.push(shipText('responsibleName', 'prepared_by', 'j."responsibleName"'));
  g.push(
    guard(
      'shipping_emitted_at', ['shipping_emitted_at'], 'order_shipments.emitted_at',
      `${FROM_SHIPMENTS} WHERE j.shipping_emitted_at IS NOT NULL AND s.emitted_at IS NULL`,
      'orders_journal.shipping_emitted_at ausente en order_shipments.emitted_at',
    ),
  );
  g.push(
    guard(
      'responsibleAt', ['responsibleAt'], 'order_shipments.prepared_at',
      `${FROM_SHIPMENTS} WHERE j."responsibleAt" IS NOT NULL AND s.prepared_at IS NULL`,
      'orders_journal.responsibleAt ausente en order_shipments.prepared_at',
    ),
  );
  g.push(
    guard(
      'shipping_dispatch_retry', ['shipping_dispatch_retry'], 'order_shipments.dispatch_retry',
      `${FROM_SHIPMENTS} WHERE j.shipping_dispatch_retry IS DISTINCT FROM s.dispatch_retry`,
      'orders_journal.shipping_dispatch_retry difiere de order_shipments.dispatch_retry',
    ),
  );

  // --- códigos courier (§2.2): ramas exactas de mapCourierCodes en SQL ---
  const sec = t('j.shipping_security_code');
  const clave = t('j.shipping_shalom_clave');
  const carrier = t('j.shipping_carrier');
  const expCvc =
    `CASE WHEN ${sec} IS NULL THEN NULL` +
    ` WHEN ${carrier} = 'shalom' OR ${clave} IS NOT NULL THEN ${sec}` +
    ` WHEN ${sec} ~ '^[0-9]{4}$' THEN NULL ELSE ${sec} END`;
  const expPin =
    `CASE WHEN ${sec} IS NULL THEN ${clave}` +
    ` WHEN ${carrier} = 'shalom' OR ${clave} IS NOT NULL THEN ${clave}` +
    ` WHEN ${sec} ~ '^[0-9]{4}$' THEN ${sec} ELSE NULL END`;
  g.push(
    guard(
      'courier_codes', ['shipping_security_code', 'shipping_shalom_clave'],
      'order_shipments.courier_verification_code + pickup_pin',
      `FROM ( SELECT ${expCvc} AS exp_cvc, ${expPin} AS exp_pin,` +
        ' s.courier_verification_code, s.pickup_pin FROM orders_journal j' +
        ' JOIN orders o ON o.sales_id = j."salesId" JOIN order_shipments s ON s.order_id = o.id ) x' +
        ' WHERE (x.exp_cvc IS NOT NULL AND x.courier_verification_code IS DISTINCT FROM x.exp_cvc)' +
        ' OR (x.exp_pin IS NOT NULL AND x.pickup_pin IS DISTINCT FROM x.exp_pin)',
      'códigos courier (security/clave) ausentes en order_shipments',
    ),
  );

  // --- documento (§4.2): TODO valor no nulo debe estar en el hogar nuevo;
  //     un data:/URL courier sin migrar aborta el DROP (cero pérdida). ---
  g.push(
    textGuard(
      'shipping_document_url', 'order_shipments.document_storage_key',
      'j.shipping_document_url', 's.document_storage_key', FROM_SHIPMENTS,
      'orders_journal.shipping_document_url ausente en order_shipments.document_storage_key (data:/URL courier sin resolver)',
    ),
  );
  g.push(
    guard(
      'shipping_tracking_snapshot', ['shipping_tracking_snapshot'],
      'order_shipments.tracking_snapshot',
      `${FROM_SHIPMENTS} WHERE j.shipping_tracking_snapshot IS NOT NULL AND s.tracking_snapshot IS DISTINCT FROM j.shipping_tracking_snapshot`,
      'orders_journal.shipping_tracking_snapshot ausente en order_shipments.tracking_snapshot',
    ),
  );

  // --- destination JSONB (13 → 1) ---
  const destText = (column: string, key: string): void => {
    g.push(
      textGuard(
        column, `order_shipments.destination.${key}`, `j.${column}`,
        `s.destination->>'${key}'`, FROM_SHIPMENTS,
        `orders_journal.${column} ausente en order_shipments.destination.${key}`,
      ),
    );
  };
  destText('customer_address', 'address');
  destText('delivery_address2_raw', 'address2Raw');
  destText('customer_district', 'district');
  destText('customer_province', 'province');
  destText('delivery_region', 'region');
  destText('delivery_zip', 'zip');
  g.push(
    guard(
      'destination_coords', ['delivery_latitude', 'delivery_longitude'],
      'order_shipments.destination.coords',
      `${FROM_SHIPMENTS} WHERE (j.delivery_latitude IS NOT NULL AND (s.destination->'coords'->>'lat')::double precision IS DISTINCT FROM j.delivery_latitude::double precision)` +
        ` OR (j.delivery_longitude IS NOT NULL AND (s.destination->'coords'->>'lng')::double precision IS DISTINCT FROM j.delivery_longitude::double precision)`,
      'coords legadas ausentes en order_shipments.destination.coords',
    ),
  );
  const branchText = (column: string, key: string): void => {
    g.push(
      textGuard(
        column, `order_shipments.destination.branch.${key}`, `j.${column}`,
        `s.destination->'branch'->>'${key}'`, FROM_SHIPMENTS,
        `orders_journal.${column} ausente en order_shipments.destination.branch.${key}`,
      ),
    );
  };
  branchText('delivery_branch_id', 'id');
  branchText('delivery_branch_name', 'name');
  branchText('delivery_branch_address', 'address');
  branchText('delivery_branch_department', 'department');
  g.push(
    guard(
      'destination_branch_found', ['delivery_branch_found'],
      'order_shipments.destination.branch.found',
      `${FROM_SHIPMENTS} WHERE j.delivery_branch_found IS NOT NULL AND (s.destination->'branch'->>'found')::boolean IS DISTINCT FROM j.delivery_branch_found`,
      'orders_journal.delivery_branch_found ausente en order_shipments.destination.branch.found',
    ),
  );

  // --- quote JSONB (7 → 1) ---
  const quoteText = (column: string, key: string): void => {
    g.push(
      textGuard(
        column, `order_shipments.quote.${key}`, `j.${column}`, `s.quote->>'${key}'`,
        FROM_SHIPMENTS,
        `orders_journal.${column} ausente en order_shipments.quote.${key}`,
      ),
    );
  };
  quoteText('quote_bulto', 'bulto');
  quoteText('quote_zona', 'zona');
  quoteText('quote_tariff_pen', 'tariffPen');
  quoteText('delivery_courier', 'courier');
  quoteText('customer_carrier_hint', 'carrierHint');
  quoteText('delivery_choice_source', 'choiceSource');
  g.push(
    guard(
      'quote_choice_conflict', ['delivery_choice_conflict'],
      'order_shipments.quote.choiceConflict',
      `${FROM_SHIPMENTS} WHERE (j.delivery_choice_conflict IS TRUE AND (s.quote->>'choiceConflict')::boolean IS DISTINCT FROM TRUE)` +
        ` OR (s.quote IS NOT NULL AND j.delivery_choice_conflict IS DISTINCT FROM (s.quote->>'choiceConflict')::boolean)`,
      'orders_journal.delivery_choice_conflict ausente en order_shipments.quote.choiceConflict',
    ),
  );

  return g;
}

/**
 * DO block auto-guardado de la migración Fase 4: RAISE + abort de la
 * transacción salvo que (a) los conteos de orders/order_shipments coincidan
 * con el legado y (b) NINGUNA columna dropeada tenga dato no nulo ausente
 * de su hogar nuevo §4.2. Se genera desde el MISMO mapa que backfill/paridad
 * para que no pueda divergir; el spec de paridad exige que migration.sql
 * contenga este texto byte a byte.
 */
export function generateContractGuardSql(): string {
  const shipmentSourceCondition = [
    ...SHIPMENT_SOURCE_COLUMNS.map((column) => `${jcol(column)} IS NOT NULL`),
    'j.delivery_choice_conflict IS TRUE',
    'j.shipping_dispatch_retry IS TRUE',
  ].join(' OR ');

  const lines: string[] = [
    'DO $contract_guard$',
    'DECLARE',
    '  v_count BIGINT;',
    'BEGIN',
    '  -- (a) Conteos: orders = legado completo; order_shipments = legado con',
    '  --     datos de logística (mismo predicado que hasShipmentData §4.2).',
    '  SELECT count(*) INTO v_count FROM orders;',
    '  IF v_count <> (SELECT count(*) FROM orders_journal) THEN',
    "    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: orders (%) != orders_journal (%) — backfill/paridad incompletos', v_count, (SELECT count(*) FROM orders_journal);",
    '  END IF;',
    `  SELECT count(*) INTO v_count FROM orders_journal j WHERE ${shipmentSourceCondition};`,
    '  IF v_count <> (SELECT count(*) FROM order_shipments) THEN',
    "    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: order_shipments (%) != legado con datos de logística (%)', (SELECT count(*) FROM order_shipments), v_count;",
    '  END IF;',
    '  -- (b) Una consulta de violación por columna dropeada: el dato legado no',
    '  --     puede estar ausente de su hogar nuevo (§4.2).',
  ];
  for (const item of buildContractGuards()) {
    lines.push(`  SELECT count(*) INTO v_count ${item.fromWhere};`);
    lines.push('  IF v_count > 0 THEN');
    lines.push(`    RAISE EXCEPTION 'ORDERS_JOURNAL_CONTRACT: ${item.message} (% filas)', v_count;`);
    lines.push('  END IF;');
  }
  lines.push('END', '$contract_guard$;');
  return lines.join('\n');
}
