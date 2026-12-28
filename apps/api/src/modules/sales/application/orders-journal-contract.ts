import {
  LEGACY_ORDER_COLUMNS,
  LegacyOrderRow,
  OrderUpsertData,
  SHIPMENT_SOURCE_COLUMNS,
  SHIPPING_DOCS_PREFIX,
  ShipmentUpsertData,
  emptyToNull,
  hasShipmentData,
  mapCourierCodes,
  mapLegacyRowToOrder,
  mapLegacyRowToShipment,
  shipmentExclusionReason,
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

// --- §4.2 — helpers puros del espejo tipado (writeTypedState) ---
// Mapeadores puros SIN lógica de escritura (§2.1/§2.2/DB-02/§4.1); el
// escritor los importa desde aquí vía el re-export de dual-write-orders.

export function splitSocialHandle(handle: string | null | undefined): {
  sellerName: string | null;
  customerInstagram: string | null;
} {
  const value = emptyToNull(handle);
  if (value === null) return { sellerName: null, customerInstagram: null };
  // §2.1: el handle consolidado ES el «usuario» visible (seller_name puede
  // empezar por `@`); `customer_instagram` se clasifica por la convención
  // instagram-lleva-@ — jamás se inventa un valor ausente del handle.
  return {
    sellerName: value,
    customerInstagram: value.startsWith('@') ? value : null,
  };
}

/** §2.2 inverso (§4.2): recupera el par `security`/`clave` de los
 * consolidados tipados `courierVerificationCode`/`pickupPin` — mismas ramas
 * que `mapCourierCodes`, en el orden inverso (consumidores: read-backs de
 * guía y snapshot del flujo). */
export function inverseCourierCodes(shipment: {
  courierVerificationCode?: string | null;
  pickupPin?: string | null;
  carrier?: string | null;
} | null | undefined): { security: string | null; clave: string | null } {
  const cvc = shipment?.courierVerificationCode ?? null;
  const pin = shipment?.pickupPin ?? null;
  const carrier = shipment?.carrier ?? null;
  if (cvc !== null) return { security: cvc, clave: pin };
  if (pin === null) return { security: null, clave: null };
  if (carrier === 'shalom') return { security: null, clave: pin };
  if (/^[0-9]{4}$/.test(String(pin))) return { security: pin, clave: null };
  return { security: null, clave: pin };
}

/**
 * Hechos documentales (§4.2) para `documentStorageKey`/`documentSha256`:
 * `shipping-docs/…` conserva la referencia y deriva el sha del filename;
 * `/api/…`/`https://…` la referencia ES la URL (único hogar tras retirar la
 * escritura legada); `data:` NO se persiste (invariante DB-02 de Fase 1).
 */
export function documentRefFacts(url: string | null | undefined): {
  storageKey: string | null;
  sha256: string | null;
} {
  const value = emptyToNull(url);
  if (!value || value.startsWith('data:')) return { storageKey: null, sha256: null };
  if (!value.startsWith(SHIPPING_DOCS_PREFIX)) return { storageKey: value, sha256: null };
  const fileName = value.slice(SHIPPING_DOCS_PREFIX.length).split('/').pop() ?? '';
  const sha = fileName.endsWith('.pdf') ? fileName.slice(0, -4) : '';
  return { storageKey: value, sha256: /^[0-9a-f]{64}$/i.test(sha) ? sha : null };
}

/** Forma §4.1 de un bloque `quote` recién creado (claves de buildQuote). */
export const QUOTE_DEFAULTS: Record<string, unknown> = {
  bulto: null,
  zona: null,
  tariffPen: null,
  courier: null,
  carrierHint: null,
  choiceSource: null,
  choiceConflict: false,
};

/** Forma §4.1 de un bloque `destination` recién creado (claves de buildDestination). */
export const DESTINATION_DEFAULTS: Record<string, unknown> = {
  address: null,
  address2Raw: null,
  district: null,
  province: null,
  region: null,
  zip: null,
  coords: null,
  branch: null,
};

/**
 * `destination.branch` en una escritura explícita: merge sobre la rama viva
 * (conserva `found`/`department`); sin rama base se crea con los defaults
 * §4.1 (`found:false` con datos de agencia; `null` cuando la limpieza lo
 * pide — el legado con `delivery_branch_found` NULL no creaba rama).
 */
export function resolveBranch(baseBranch: any, partial: any): Record<string, unknown> | null {
  if (partial === null) return null;
  if (baseBranch) return { ...baseBranch, ...partial };
  const branch = {
    id: partial.id ?? null,
    name: partial.name ?? null,
    address: partial.address ?? null,
    department: partial.department ?? null,
    found: partial.found ?? false,
  };
  // `found` provisto como booleano cuenta como dato (el legado creaba rama
  // con `delivery_branch_found` FALSE sin agencia); un `found` NULL/null
  // ausente solo cuenta si hay datos de agencia — idéntico a buildDestination.
  const foundProvided = partial.found !== undefined && partial.found !== null;
  const hasData =
    branch.id !== null || branch.name !== null || branch.address !== null ||
    branch.department !== null || foundProvided;
  return hasData ? branch : null;
}

/** Misma regla que `buildQuote` (§4.1): sin dato y sin conflicto → sin bloque. */
export function hasQuoteData(quote: Record<string, unknown>): boolean {
  const textKeys = ['bulto', 'zona', 'tariffPen', 'courier', 'carrierHint', 'choiceSource'] as const;
  return (
    textKeys.some((key) => quote[key] !== null && quote[key] !== undefined) ||
    quote.choiceConflict === true
  );
}

/** Misma regla que `buildDestination` (§4.1): sin ningún dato → sin bloque. */
export function hasDestinationData(destination: Record<string, unknown>): boolean {
  return Object.values(destination).some((value) => value !== null && value !== undefined);
}

// --- Comparación campo por campo (paridad + decisión de skip del backfill) ---

export type ComparisonStatus = 'match' | 'mismatch' | 'missing' | 'excluded';

export interface FieldComparison {
  /** orders.<column> | order_shipments.<column> | <block>.<clave JSONB> */
  field: string;
  status: ComparisonStatus;
  legacy: unknown;
  stored: unknown;
  reason?: string;
}

const ORDER_FIELDS: ReadonlyArray<readonly [keyof OrderUpsertData, string]> = [
  ['salesId', 'sales_id'], ['shopifyOrderId', 'shopify_order_id'], ['orderNumber', 'order_number'],
  ['source', 'source'], ['channel', 'channel'], ['documentTypeId', 'document_type_id'],
  ['bsaleDocumentId', 'bsale_document_id'], ['bsaleSerialNumber', 'bsale_serial_number'],
  ['sellerId', 'seller_id'], ['state', 'state'], ['grossTotalPen', 'gross_total_pen'],
  ['shippingServiceVariantId', 'shipping_service_variant_id'], ['customerName', 'customer_name'],
  ['customerDocType', 'customer_doc_type'], ['customerDocNumber', 'customer_doc_number'],
  ['customerPhone', 'customer_phone'], ['salesChannel', 'sales_channel'],
  ['customerSocialHandle', 'customer_social_handle'], ['isFraudHeld', 'is_fraud_held'],
  ['errorCode', 'error_code'], ['paidAt', 'paid_at'], ['sourceCreatedAt', 'source_created_at'],
  ['createdAt', 'created_at'], ['updatedAt', 'updated_at'],
];

const SHIPMENT_FIELDS: ReadonlyArray<readonly [keyof ShipmentUpsertData, string]> = [
  ['flowState', 'flow_state'], ['deliveryMode', 'delivery_mode'], ['carrier', 'carrier'],
  ['guideNumber', 'guide_number'], ['courierVerificationCode', 'courier_verification_code'],
  ['pickupPin', 'pickup_pin'], ['courierOseId', 'courier_ose_id'],
  ['emissionSource', 'emission_source'], ['emittedAt', 'emitted_at'],
  ['documentStorageKey', 'document_storage_key'], ['documentSha256', 'document_sha256'],
  ['dispatchSerial', 'dispatch_serial'], ['dispatchRetry', 'dispatch_retry'],
  ['preparedBy', 'prepared_by'], ['preparedAt', 'prepared_at'],
  ['createdAt', 'created_at'], ['updatedAt', 'updated_at'],
];

/** Claves JSONB comparadas una por una (cero pérdida también dentro del bloque). */
const FRAUD_META_KEYS = ['reason', 'heldBy', 'heldAt', 'releasedBy', 'releasedAt'] as const;
const DESTINATION_KEYS = [
  'address', 'address2Raw', 'district', 'province', 'region', 'zip',
  'coords.lat', 'coords.lng', 'branch.id', 'branch.name', 'branch.address',
  'branch.department', 'branch.found',
] as const;
const QUOTE_KEYS = ['bulto', 'zona', 'tariffPen', 'courier', 'carrierHint', 'choiceSource',
  'choiceConflict'] as const;

const jsonLeaf = (value: any, path: string): unknown =>
  path.split('.').reduce((acc: any, key) => (acc === null || acc === undefined ? null : acc[key]), value) ?? null;

function deepEqual(a: any, b: any): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return String(a) === String(b);
  }
  if (a instanceof Date || b instanceof Date) return new Date(a).getTime() === new Date(b).getTime();
  const keysA = Object.keys(a);
  if (keysA.length !== Object.keys(b).length) return false;
  return keysA.every(
    (key) => Object.prototype.hasOwnProperty.call(b, key) && deepEqual(a[key], b[key]),
  );
}

function equal(expected: unknown, stored: unknown): boolean {
  const a = expected === undefined ? null : expected;
  const b = stored === undefined ? null : stored;
  if (a === null || b === null) return a === b;
  if (a instanceof Date || b instanceof Date) {
    return new Date(a as any).getTime() === new Date(b as any).getTime();
  }
  if (typeof a === 'object' && typeof b === 'object') return deepEqual(a, b);
  if (typeof a === 'object' || typeof b === 'object') return String(a) === String(b);
  if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b);
  return String(a) === String(b);
}

const isDocumentColumn = (field: string): boolean =>
  field === 'order_shipments.document_storage_key' || field === 'order_shipments.document_sha256';

const documentExclusionReason = (row: LegacyOrderRow): string | null => {
  const value = emptyToNull(row.shipping_document_url);
  if (!value || value.startsWith(SHIPPING_DOCS_PREFIX)) return null;
  const kind = value.startsWith('data:') ? 'data: URI' : 'URL courier';
  return `shipping_document_url aún en legacy (${kind}) — sin referencia shipping-docs`;
};

function pushField(
  out: FieldComparison[],
  field: string,
  expected: unknown,
  stored: unknown,
  excludedReason?: string | null,
): void {
  if (excludedReason) {
    out.push({ field, status: 'excluded', legacy: expected, stored, reason: excludedReason });
    return;
  }
  out.push({ field, status: equal(expected, stored) ? 'match' : 'mismatch', legacy: expected, stored });
}

/**
 * Compara la fila legada (ya mapeada con §4.2) contra lo almacenado en
 * `orders`/`order_shipments`, campo por campo y clave JSONB por clave JSONB.
 * `missing` = falta la fila nueva; `excluded` = no aplica (con motivo), jamás
 * cuenta como discrepancia.
 */
export function compareLegacyToStored(
  row: LegacyOrderRow,
  storedOrder: any,
  storedShipment: any,
): FieldComparison[] {
  const out: FieldComparison[] = [];
  const expectedOrder = mapLegacyRowToOrder(row);

  for (const [key, column] of ORDER_FIELDS) {
    const field = `orders.${column}`;
    if (!storedOrder) {
      out.push({ field, status: 'missing', legacy: expectedOrder[key], stored: null });
      continue;
    }
    pushField(out, field, expectedOrder[key], storedOrder[key]);
  }
  // JSONB de orders: fraud_hold_meta (5 claves) + review_context (opaco).
  for (const key of FRAUD_META_KEYS) {
    const field = `orders.fraud_hold_meta.${key}`;
    const expected = jsonLeaf(expectedOrder.fraudHoldMeta, key);
    if (!storedOrder) {
      out.push({ field, status: 'missing', legacy: expected, stored: null });
      continue;
    }
    pushField(out, field, expected, jsonLeaf(storedOrder.fraudHoldMeta, key));
  }
  if (!storedOrder) {
    out.push({ field: 'orders.review_context', status: 'missing',
      legacy: expectedOrder.reviewContext, stored: null });
  } else {
    pushField(out, 'orders.review_context', expectedOrder.reviewContext, storedOrder.reviewContext);
  }

  const expectedShipment = mapLegacyRowToShipment(row);
  const exclusionReason = shipmentExclusionReason(row);
  const documentReason = documentExclusionReason(row);

  if (!expectedShipment) {
    // Legado sin logística: el espejo debe estar vacío (o vacío de datos).
    const pairs: Array<[string, unknown, string]> = SHIPMENT_FIELDS.map(([key, column]) => [
      `order_shipments.${column}`,
      storedShipment ? storedShipment[key] : null,
      column,
    ]);
    pairs.push(
      ['order_shipments.destination', storedShipment?.destination ?? null, 'destination'],
      ['order_shipments.quote', storedShipment?.quote ?? null, 'quote'],
      ['order_shipments.tracking_snapshot', storedShipment?.trackingSnapshot ?? null, 'tracking_snapshot'],
    );
    for (const [field, storedValue, label] of pairs) {
      if (!storedShipment) {
        out.push({ field, status: 'excluded', legacy: null, stored: null, reason: exclusionReason ?? undefined });
      } else if (storedValue !== null && storedValue !== undefined) {
        out.push({ field, status: 'mismatch', legacy: null, stored: storedValue,
          reason: `${exclusionReason ?? 'sin datos de logística'}: el espejo aún conserva ${label}` });
      } else {
        out.push({ field, status: 'match', legacy: null, stored: null });
      }
    }
    return out;
  }

  for (const [key, column] of SHIPMENT_FIELDS) {
    const field = `order_shipments.${column}`;
    if (!storedShipment) {
      out.push({ field, status: 'missing', legacy: expectedShipment[key], stored: null });
      continue;
    }
    const storedNil =
      storedShipment[key] === null || storedShipment[key] === undefined;
    const reason = isDocumentColumn(field) ? documentReason : null;
    if (reason && storedNil) {
      // Documento aún en legado (data:/URL courier): exclusión documentada.
      out.push({ field, status: 'excluded', legacy: expectedShipment[key], stored: null, reason });
      continue;
    }
    pushField(out, field, expectedShipment[key], storedShipment[key]);
  }

  const jsonBlocks: ReadonlyArray<[string, unknown, unknown, readonly string[]]> = [
    ['order_shipments.destination', expectedShipment.destination, storedShipment?.destination, DESTINATION_KEYS],
    ['order_shipments.quote', expectedShipment.quote, storedShipment?.quote, QUOTE_KEYS],
    ['order_shipments.tracking_snapshot', expectedShipment.trackingSnapshot, storedShipment?.trackingSnapshot, []],
  ];
  for (const [block, expected, stored, keys] of jsonBlocks) {
    if (keys.length === 0) {
      if (!storedShipment) {
        out.push({ field: block, status: 'missing', legacy: expected, stored: null });
      } else {
        pushField(out, block, expected, stored);
      }
      continue;
    }
    for (const key of keys) {
      const field = `${block}.${key}`;
      if (!storedShipment) {
        out.push({ field, status: 'missing', legacy: jsonLeaf(expected, key), stored: null });
        continue;
      }
      pushField(out, field, jsonLeaf(expected, key), jsonLeaf(stored, key));
    }
  }
  return out;
}
