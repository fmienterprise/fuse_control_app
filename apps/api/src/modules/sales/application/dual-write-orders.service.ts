import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

/**
 * Fase 2 (T4) — DUAL-WRITE: espejo único de `orders_journal` (legado) hacia
 * `orders` + `order_shipments`. Principios (L2 «sin pérdida de datos»):
 *  · El legado JAMÁS se escribe aquí: solo se lee (SELECT) y se mapea.
 *  · Mismo mapa que `scripts/backfill-orders-shipments.ts` y el de paridad
 *    `scripts/verify-orders-parity.ts` → backfill, dual-write y paridad no
 *    pueden divergir. Idempotente por sales_id/order_id (nunca duplica).
 *  · Espejo EXACTO: sin datos de logística en el legado (revert/switch) la
 *    fila satellite se limpia; sin filas obsoletas en el espejo.
 *  · Fire-and-report: un fallo de espejo se registra y NUNCA rompe el flujo;
 *    corre dentro del `tx` del flujo cuando el flujo ya tiene transacción.
 */

/** Token de inyección: el adaptador Prisma se declara en infraestructura. */
export const DUAL_WRITE_DB = 'DUAL_WRITE_DB';

/** Subconjunto de PrismaClient que usa este servicio (legado + tablas nuevas). */
export interface DualWriteDb {
  $queryRaw(template: TemplateStringsArray, ...values: any[]): Promise<any[]>;
  $executeRaw(template: TemplateStringsArray, ...values: any[]): Promise<any>;
  order: {
    findUnique(args: any): Promise<any | null>;
    upsert(args: any): Promise<any>;
    findMany(args?: any): Promise<any[]>;
  };
  orderShipment: {
    findUnique(args: any): Promise<any | null>;
    upsert(args: any): Promise<any>;
    delete?(args: any): Promise<any>;
    findMany(args?: any): Promise<any[]>;
  };
  $transaction?<T>(fn: (tx: any) => Promise<T>): Promise<T>;
}

/**
 * Las 68 columnas de `orders_journal` (§4.2): 23 en schema.prisma + 45
 * ADD-ONLY de `ADD_ONLY_SCHEMA_DDL` → la lectura es SQL plano.
 */
export const LEGACY_ORDER_COLUMNS = [
  'id', '"shopifyOrderId"', '"orderNumber"', '"salesId"', '"source"', '"channel"', '"state"',
  '"documentTypeId"', '"shippingServiceVariantId"', '"bsaleDocumentId"', '"bsaleSerialNumber"',
  '"sellerId"', '"customerDniRuc"', '"customer_document_type"', '"customer_document_number"',
  '"customerName"', '"grossTotalPen"', '"errorCode"', '"reviewContext"', '"paidAt"',
  '"shopifyCreatedAt"', '"createdAt"', '"updatedAt"', 'customer_phone', 'sales_channel',
  'seller_name', 'customer_instagram', 'fraud_hold', 'fraud_hold_reason', 'fraud_hold_by',
  'fraud_hold_at', 'fraud_hold_released_by', 'fraud_hold_released_at', 'shipping_flow_state',
  'delivery_mode', 'shipping_carrier', 'shipping_guide_number', 'shipping_ose_id',
  'shipping_emission_source', 'shipping_emitted_at', 'shipping_dispatch_serial',
  'shipping_dispatch_retry', '"responsibleName"', '"responsibleAt"', 'shipping_security_code',
  'shipping_shalom_clave', 'shipping_document_url', 'shipping_tracking_snapshot',
  'customer_address', 'delivery_address2_raw', 'customer_district', 'customer_province',
  'delivery_region', 'delivery_zip', 'delivery_latitude', 'delivery_longitude',
  'delivery_branch_id', 'delivery_branch_name', 'delivery_branch_address',
  'delivery_branch_department', 'delivery_branch_found', 'quote_bulto', 'quote_zona',
  'quote_tariff_pen', 'delivery_courier', 'customer_carrier_hint', 'delivery_choice_source',
  'delivery_choice_conflict',
].join(', ');

/** Fila cruda de `orders_journal` (68 columnas, sin normalizar). */
export interface LegacyOrderRow {
  id: string;
  shopifyOrderId: string | null; orderNumber: string; salesId: string; source: string;
  channel: string; state: string; documentTypeId: number; shippingServiceVariantId: number | null;
  bsaleDocumentId: number | null; bsaleSerialNumber: string | null; sellerId: number | null;
  customerDniRuc: string; customer_document_type: string | null;
  customer_document_number: string | null; customerName: string; grossTotalPen: unknown;
  errorCode: string | null; reviewContext: unknown; paidAt: Date | string;
  shopifyCreatedAt: Date | string | null; createdAt: Date | string; updatedAt: Date | string;
  customer_phone: string | null; sales_channel: string | null; seller_name: string | null;
  customer_instagram: string | null; fraud_hold: boolean; fraud_hold_reason: string | null;
  fraud_hold_by: string | null; fraud_hold_at: Date | string | null;
  fraud_hold_released_by: string | null; fraud_hold_released_at: Date | string | null;
  shipping_flow_state: string | null; delivery_mode: string | null; shipping_carrier: string | null;
  shipping_guide_number: string | null; shipping_ose_id: string | number | null;
  shipping_emission_source: string | null; shipping_emitted_at: Date | string | null;
  shipping_dispatch_serial: string | null; shipping_dispatch_retry: boolean;
  responsibleName: string | null; responsibleAt: Date | string | null;
  shipping_security_code: string | null; shipping_shalom_clave: string | null;
  shipping_document_url: string | null; shipping_tracking_snapshot: unknown;
  customer_address: string | null; delivery_address2_raw: string | null;
  customer_district: string | null; customer_province: string | null;
  delivery_region: string | null; delivery_zip: string | null;
  delivery_latitude: number | null; delivery_longitude: number | null;
  delivery_branch_id: string | null; delivery_branch_name: string | null;
  delivery_branch_address: string | null; delivery_branch_department: string | null;
  delivery_branch_found: boolean | null; quote_bulto: string | null; quote_zona: string | null;
  quote_tariff_pen: string | null; delivery_courier: string | null;
  customer_carrier_hint: string | null; delivery_choice_source: string | null;
  delivery_choice_conflict: boolean;
}

export function hasShipmentData(row: LegacyOrderRow): boolean {
  for (const col of SHIPMENT_SOURCE_COLUMNS) {
    const value = (row as any)[col];
    if (value !== null && value !== undefined) return true;
  }
  // Booleanos NOT NULL DEFAULT FALSE: solo cuentan cuando están en TRUE.
  return row.delivery_choice_conflict === true || row.shipping_dispatch_retry === true;
}

export const SHIPMENT_SOURCE_COLUMNS: readonly (keyof LegacyOrderRow)[] = [
  'shipping_flow_state', 'delivery_mode', 'shipping_carrier', 'shipping_guide_number',
  'shipping_ose_id', 'shipping_emission_source', 'shipping_emitted_at',
  'shipping_dispatch_serial', 'responsibleName', 'responsibleAt',
  'shipping_tracking_snapshot', 'shipping_security_code', 'shipping_shalom_clave',
  'shipping_document_url', 'customer_address', 'delivery_address2_raw', 'customer_district',
  'customer_province', 'delivery_region', 'delivery_zip', 'delivery_latitude',
  'delivery_longitude', 'delivery_branch_id', 'delivery_branch_name',
  'delivery_branch_address', 'delivery_branch_department', 'delivery_branch_found',
  'quote_bulto', 'quote_zona', 'quote_tariff_pen', 'delivery_courier',
  'customer_carrier_hint', 'delivery_choice_source',
];

export function shipmentExclusionReason(row: LegacyOrderRow): string | null {
  if (hasShipmentData(row)) return null;
  const doc = Number(row.documentTypeId);
  if (doc === 10) return 'sin datos de logística (doc 10 mostrador POS)';
  if (doc === 49 || doc === 51) return `sin datos de logística (doc ${doc} recojo en tienda)`;
  return `sin datos de logística (doc ${doc || 'desconocido'})`;
}

export interface OrderUpsertData {
  salesId: string; shopifyOrderId: string | null; orderNumber: string; source: string;
  channel: string; documentTypeId: number; bsaleDocumentId: number | null;
  bsaleSerialNumber: string | null; sellerId: number | null; state: string;
  grossTotalPen: string; shippingServiceVariantId: number | null; customerName: string;
  customerDocType: string | null; customerDocNumber: string | null; customerPhone: string | null;
  salesChannel: string | null; customerSocialHandle: string | null; isFraudHeld: boolean;
  fraudHoldMeta: Record<string, unknown> | null; errorCode: string | null; reviewContext: unknown;
  paidAt: Date; sourceCreatedAt: Date | null; createdAt: Date; updatedAt: Date;
}

export interface ShipmentUpsertData {
  flowState: string | null; deliveryMode: string | null; carrier: string | null;
  guideNumber: string | null; courierVerificationCode: string | null; pickupPin: string | null;
  courierOseId: string | null; emissionSource: string | null; emittedAt: Date | null;
  documentStorageKey: string | null; documentSha256: string | null; dispatchSerial: string | null;
  dispatchRetry: boolean | null; preparedBy: string | null; preparedAt: Date | null;
  destination: Record<string, unknown> | null; quote: Record<string, unknown> | null;
  trackingSnapshot: unknown; createdAt: Date; updatedAt: Date;
}

const SHIPPING_DOCS_PREFIX = 'shipping-docs/';

const emptyToNull = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text === '' ? null : text;
};
const asDate = (value: unknown): Date | null =>
  value === null || value === undefined ? null : new Date(value as string | number | Date);

function buildFraudHoldMeta(row: LegacyOrderRow): Record<string, unknown> | null {
  const meta = {
    reason: emptyToNull(row.fraud_hold_reason),
    heldBy: emptyToNull(row.fraud_hold_by),
    heldAt: asDate(row.fraud_hold_at),
    releasedBy: emptyToNull(row.fraud_hold_released_by),
    releasedAt: asDate(row.fraud_hold_released_at),
  };
  return Object.values(meta).some((value) => value !== null) ? meta : null;
}

/** §4.2 (3 → 2): customer_document_number duplica customerDniRuc (0 difs en
 * prod.); sin número se cae al DNI/RUC (nunca se infiere el tipo). */
function consolidateCustomerDoc(row: LegacyOrderRow): {
  customerDocType: string | null;
  customerDocNumber: string | null;
} {
  return {
    customerDocType: emptyToNull(row.customer_document_type),
    customerDocNumber: emptyToNull(row.customer_document_number) ?? emptyToNull(row.customerDniRuc),
  };
}

/** §2.1 (3 → 2): seller_name NO es el vendedor (ese es sellerId) sino el
 * identificador social del cliente; se prefiere customer_instagram (@) y se
 * cae a seller_name (WhatsApp guarda el teléfono ahí). */
function consolidateSocialHandle(row: LegacyOrderRow): {
  salesChannel: string | null;
  customerSocialHandle: string | null;
} {
  return {
    salesChannel: emptyToNull(row.sales_channel),
    customerSocialHandle: emptyToNull(row.customer_instagram) ?? emptyToNull(row.seller_name),
  };
}

/** §4.1 destination (13 → 1). branch.found es booleano en el contrato: un
 * NULL legado se conserva como false (nunca se intentó resolver la agencia). */
function buildDestination(row: LegacyOrderRow): Record<string, unknown> | null {
  const hasCoords =
    row.delivery_latitude !== null && row.delivery_latitude !== undefined &&
    row.delivery_longitude !== null && row.delivery_longitude !== undefined;
  const coords = hasCoords
    ? { lat: Number(row.delivery_latitude), lng: Number(row.delivery_longitude) }
    : null;
  const branchBase = {
    id: emptyToNull(row.delivery_branch_id),
    name: emptyToNull(row.delivery_branch_name),
    address: emptyToNull(row.delivery_branch_address),
    department: emptyToNull(row.delivery_branch_department),
  };
  const branch =
    Object.values(branchBase).some((value) => value !== null) ||
    row.delivery_branch_found !== null && row.delivery_branch_found !== undefined
      ? { ...branchBase, found: row.delivery_branch_found === true }
      : null;
  const destination = {
    address: emptyToNull(row.customer_address),
    address2Raw: emptyToNull(row.delivery_address2_raw),
    district: emptyToNull(row.customer_district),
    province: emptyToNull(row.customer_province),
    region: emptyToNull(row.delivery_region),
    zip: emptyToNull(row.delivery_zip),
    coords,
    branch,
  };
  return Object.values(destination).some((value) => value !== null) ? destination : null;
}

/** §4.1 quote. El mapa §4.2 envía 7 columnas (§4.1 lista 6): la séptima
 * delivery_courier entra como `courier`. tariffPen conserva el TEXTO legado
 * («S/ 12.00», rangos «S/ 13.00 – 16.00»): a number descartaría rangos. */
function buildQuote(row: LegacyOrderRow): Record<string, unknown> | null {
  const quote = {
    bulto: emptyToNull(row.quote_bulto),
    zona: emptyToNull(row.quote_zona),
    tariffPen: emptyToNull(row.quote_tariff_pen),
    courier: emptyToNull(row.delivery_courier),
    carrierHint: emptyToNull(row.customer_carrier_hint),
    choiceSource: emptyToNull(row.delivery_choice_source),
    choiceConflict: row.delivery_choice_conflict === true,
  };
  const hasData = (['bulto', 'zona', 'tariffPen', 'courier', 'carrierHint', 'choiceSource'] as const)
    .some((key) => quote[key] !== null) || quote.choiceConflict;
  return hasData ? quote : null;
}

/** §4.2: shipping_document_url → storage SOLO si ya es referencia
 * `shipping-docs/...` (Fase 1); data:/URL courier queda en el legado intacto y
 * la paridad lo reporta como exclusión. sha256 derivado de {scope}/{sha}.pdf. */
function mapStoredDocument(row: LegacyOrderRow): {
  documentStorageKey: string | null;
  documentSha256: string | null;
} {
  const value = emptyToNull(row.shipping_document_url);
  if (!value || !value.startsWith(SHIPPING_DOCS_PREFIX)) {
    return { documentStorageKey: null, documentSha256: null };
  }
  const fileName = value.slice(SHIPPING_DOCS_PREFIX.length).split('/').pop() ?? '';
  const sha = fileName.endsWith('.pdf') ? fileName.slice(0, -4) : '';
  return { documentStorageKey: value, documentSha256: /^[0-9a-f]{64}$/i.test(sha) ? sha : null };
}

/** §2.2 (2 → 2 agnósticas): Shalom tiene DOS códigos (ticket + clave de
 * recojo); Olva solo la clave numérica de 4 dígitos que quedó en
 * shipping_security_code. Regla determinista sin pérdida: Shalom → cvc=security
 * y pin=clave; resto → pin=clave ?? (security numérico de 4 → pin); cualquier
 * otro security → código de verificación. */
export function mapCourierCodes(row: LegacyOrderRow): {
  courierVerificationCode: string | null;
  pickupPin: string | null;
} {
  const security = emptyToNull(row.shipping_security_code);
  const clave = emptyToNull(row.shipping_shalom_clave);
  if (security === null) return { courierVerificationCode: null, pickupPin: clave };
  if (emptyToNull(row.shipping_carrier) === 'shalom' || clave !== null) {
    return { courierVerificationCode: security, pickupPin: clave };
  }
  if (/^[0-9]{4}$/.test(security)) return { courierVerificationCode: null, pickupPin: security };
  return { courierVerificationCode: security, pickupPin: null };
}

export function mapLegacyRowToOrder(row: LegacyOrderRow): OrderUpsertData {
  const doc = consolidateCustomerDoc(row);
  const social = consolidateSocialHandle(row);
  return {
    salesId: row.salesId,
    shopifyOrderId: emptyToNull(row.shopifyOrderId),
    orderNumber: row.orderNumber,
    source: row.source,
    channel: row.channel,
    documentTypeId: Number(row.documentTypeId),
    bsaleDocumentId: row.bsaleDocumentId ?? null,
    bsaleSerialNumber: emptyToNull(row.bsaleSerialNumber),
    sellerId: row.sellerId ?? null,
    state: String(row.state),
    grossTotalPen: String(row.grossTotalPen),
    shippingServiceVariantId: row.shippingServiceVariantId ?? null,
    customerName: row.customerName,
    ...doc,
    customerPhone: emptyToNull(row.customer_phone),
    ...social,
    isFraudHeld: row.fraud_hold === true,
    fraudHoldMeta: buildFraudHoldMeta(row),
    errorCode: emptyToNull(row.errorCode),
    reviewContext: row.reviewContext ?? null,
    paidAt: asDate(row.paidAt) ?? new Date(0),
    sourceCreatedAt: asDate(row.shopifyCreatedAt),
    createdAt: asDate(row.createdAt) ?? new Date(0),
    updatedAt: asDate(row.updatedAt) ?? new Date(0),
  };
}

export function mapLegacyRowToShipment(row: LegacyOrderRow): ShipmentUpsertData | null {
  if (!hasShipmentData(row)) return null;
  const codes = mapCourierCodes(row);
  const document = mapStoredDocument(row);
  return {
    flowState: emptyToNull(row.shipping_flow_state),
    deliveryMode: emptyToNull(row.delivery_mode),
    carrier: emptyToNull(row.shipping_carrier),
    guideNumber: emptyToNull(row.shipping_guide_number),
    ...codes,
    courierOseId: emptyToNull(row.shipping_ose_id),
    emissionSource: emptyToNull(row.shipping_emission_source),
    emittedAt: asDate(row.shipping_emitted_at),
    ...document,
    dispatchSerial: emptyToNull(row.shipping_dispatch_serial),
    dispatchRetry: row.shipping_dispatch_retry ?? null,
    preparedBy: emptyToNull(row.responsibleName),
    preparedAt: asDate(row.responsibleAt),
    destination: buildDestination(row),
    quote: buildQuote(row),
    trackingSnapshot: row.shipping_tracking_snapshot ?? null,
    createdAt: asDate(row.createdAt) ?? new Date(0),
    updatedAt: asDate(row.updatedAt) ?? new Date(0),
  };
}

export const newUuid = (): string => randomUUID();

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

// --- Servicio ---

export type SyncAction = 'created' | 'updated' | 'unchanged' | 'excluded' | 'cleared'
  | 'not-found' | 'error';

export interface DualWriteResult {
  ok: boolean;
  orderAction: SyncAction;
  shipmentAction: SyncAction;
  error?: string;
}

async function loadLegacyOrderRows(db: DualWriteDb): Promise<LegacyOrderRow[]> {
  const sql = `SELECT ${LEGACY_ORDER_COLUMNS} FROM orders_journal ORDER BY "createdAt", id`;
  const strings = Object.assign([sql], { raw: [sql] }) as unknown as TemplateStringsArray;
  return (await db.$queryRaw(strings)) as LegacyOrderRow[];
}

async function loadLegacyOrderRow(db: DualWriteDb, legacyId: string): Promise<LegacyOrderRow | null> {
  const head = `SELECT ${LEGACY_ORDER_COLUMNS} FROM orders_journal WHERE id = `;
  const tail = '::uuid';
  const strings = Object.assign([head, tail], { raw: [head, tail] }) as unknown as TemplateStringsArray;
  const rows = (await db.$queryRaw(strings, legacyId)) as LegacyOrderRow[];
  return rows?.[0] ?? null;
}

/**
 * `created_at`/`updated_at` se fijan EXACTAMENTE al valor legado: Prisma
 * gestiona `@updatedAt` por su cuenta y la paridad exige igualdad campo a
 * campo también en los timestamps (espejo byte a byte del legado).
 */
async function fixupTimestamps(
  db: DualWriteDb,
  table: 'orders' | 'order_shipments',
  id: string,
  data: { createdAt: Date; updatedAt: Date },
): Promise<void> {
  if (table === 'orders') {
    await db.$executeRaw`UPDATE orders SET created_at = ${data.createdAt}, updated_at = ${data.updatedAt} WHERE id = ${id}::uuid`;
  } else {
    await db.$executeRaw`UPDATE order_shipments SET created_at = ${data.createdAt}, updated_at = ${data.updatedAt} WHERE id = ${id}::uuid`;
  }
}

@Injectable()
export class DualWriteOrdersService {
  private readonly logger = new Logger(DualWriteOrdersService.name);

  constructor(@Inject(DUAL_WRITE_DB) private readonly db: DualWriteDb) {}

  /**
   * Relee la fila legada por su id y la espeja en `orders` (+ `order_shipments`
   * cuando hay logística). Idempotente: sin cambios no escribe nada.
   * `target` permite correr dentro del tx de un flow-action.
   */
  async syncOrder(legacyId: string, target: DualWriteDb = this.db): Promise<DualWriteResult> {
    try {
      const row = await loadLegacyOrderRow(target, legacyId);
      if (!row) {
        this.logger.warn(`[DUAL_WRITE] orders_journal ${legacyId} no existe: nada que espejar.`);
        return { ok: true, orderAction: 'not-found', shipmentAction: 'not-found' };
      }

      const expectedOrder = mapLegacyRowToOrder(row);
      const expectedShipment = mapLegacyRowToShipment(row);
      const existingOrder = await target.order.findUnique({ where: { salesId: row.salesId } });
      const existingShipment = existingOrder
        ? await target.orderShipment.findUnique({ where: { orderId: existingOrder.id } })
        : null;
      const comparisons = compareLegacyToStored(row, existingOrder, existingShipment);

      let orderId: string;
      let orderAction: SyncAction;
      if (!existingOrder) {
        orderId = newUuid();
        await target.order.upsert({
          where: { salesId: row.salesId },
          create: { id: orderId, ...expectedOrder },
          update: { ...expectedOrder },
        });
        orderAction = 'created';
      } else {
        orderId = existingOrder.id;
        const differs = comparisons.some(
          (c) =>
            c.field.startsWith('orders.') &&
            (c.status === 'mismatch' || c.status === 'missing'),
        );
        if (differs) {
          await target.order.upsert({
            where: { salesId: row.salesId },
            create: { id: orderId, ...expectedOrder },
            update: { ...expectedOrder },
          });
          orderAction = 'updated';
        } else {
          orderAction = 'unchanged';
        }
      }
      if (orderAction !== 'unchanged') {
        await fixupTimestamps(target, 'orders', orderId, expectedOrder);
      }

      let shipmentAction: SyncAction;
      if (!expectedShipment) {
        if (existingShipment && typeof target.orderShipment.delete === 'function') {
          await target.orderShipment.delete({ where: { orderId } });
          shipmentAction = 'cleared';
        } else {
          shipmentAction = 'excluded';
        }
      } else if (!existingShipment) {
        await target.orderShipment.upsert({
          where: { orderId },
          create: { id: newUuid(), orderId, ...expectedShipment },
          update: { ...expectedShipment },
        });
        await fixupTimestamps(target, 'order_shipments', orderId, expectedShipment);
        shipmentAction = 'created';
      } else {
        const differs = comparisons.some(
          (c) =>
            c.field.startsWith('order_shipments.') &&
            (c.status === 'mismatch' || c.status === 'missing'),
        );
        if (differs) {
          await target.orderShipment.upsert({
            where: { orderId },
            create: { id: newUuid(), orderId, ...expectedShipment },
            update: { ...expectedShipment },
          });
          await fixupTimestamps(target, 'order_shipments', orderId, expectedShipment);
          shipmentAction = 'updated';
        } else {
          shipmentAction = 'unchanged';
        }
      }

      return { ok: true, orderAction, shipmentAction };
    } catch (err: any) {
      const message = String(err?.message ?? err);
      // Fire-and-report: el espejo jamás rompe el flujo que lo invoca.
      this.logger.error(
        `[DUAL_WRITE] No se pudo espejar orders_journal ${legacyId} → orders/order_shipments: ${message}`,
      );
      return { ok: false, orderAction: 'error', shipmentAction: 'error', error: message };
    }
  }
}

export { loadLegacyOrderRows, loadLegacyOrderRow };
