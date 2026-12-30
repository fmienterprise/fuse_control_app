import { randomUUID } from 'node:crypto';
import {
  DESTINATION_DEFAULTS,
  QUOTE_DEFAULTS,
  hasDestinationData,
  hasQuoteData,
  resolveBranch,
} from './orders-journal-contract';

/**
 * MAPA §4.2 compartido de `orders_journal` (legado) → `orders` +
 * `order_shipments`. Fase 2 (T4) creó aquí el dual-write (espejo por
 * `syncOrder`); la Fase 4 (T6, Contract) RETIRÓ el espejo y su cableado
 * (0 call sites): el modelo tipado ya es la fuente de lectura. Este módulo
 * conserva el ÚNICO mapa que comparten hoy:
 *  · `scripts/backfill-orders-shipments.ts` (backfill idempotente),
 *  · `scripts/verify-orders-parity.ts` (paridad campo por campo),
 *  · las guardias del DO block de la migración Fase 4
 *    (`generateContractGuardSql` + `scripts/contract-guard.spec.ts`), y
 *  · `writeTypedState` (Fase 4 — las rutas escriben el modelo tipado con
 *    este mismo mapa, para que sus escrituras no puedan divergir del
 *    backfill ni de la paridad),
 * para que backfill, paridad, escritura de rutas y DROP no puedan divergir
 * jamás.
 */

/** Subconjunto de PrismaClient que usan los scripts (legado + tablas nuevas). */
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

export const SHIPPING_DOCS_PREFIX = 'shipping-docs/';

export const emptyToNull = (value: unknown): string | null => {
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

// --- Fase 4 (T6) — escritura tipada de las rutas (el legado solo como
// espejo documentado para las lecturas kept-on-legacy). ---

/** Grupos §4.2 que una ruta escribe en el modelo tipado. Cada hecho que
 * estaba en una columna dropeada de `orders_journal` llega ahora como
 * `values` explícito (o, para las rutas que aún no lo aportan, desde la fila
 * legada re-leída — el fallback documentado de esta misma función). */
export type TypedSyncGroup =
  | 'flowState' | 'carrier' | 'guide' | 'codes' | 'document' | 'emission'
  | 'dispatch' | 'prepared' | 'tracking' | 'deliveryMode'
  | 'quote' | 'destination' | 'fraud' | 'social';

/** Campos planos de `order_shipments` por grupo (los bloques JSONB y los
 * grupos de `orders` se tratan aparte). */
const GROUP_FIELDS: Partial<Record<TypedSyncGroup, readonly (keyof ShipmentUpsertData)[]>> = {
  flowState: ['flowState'], carrier: ['carrier'], guide: ['guideNumber'],
  codes: ['courierVerificationCode', 'pickupPin'],
  document: ['documentStorageKey', 'documentSha256'],
  emission: ['courierOseId', 'emissionSource', 'emittedAt'],
  dispatch: ['dispatchSerial', 'dispatchRetry'],
  prepared: ['preparedBy', 'preparedAt'],
  tracking: ['trackingSnapshot'], deliveryMode: ['deliveryMode'],
};

/**
 * Valores tipados EXPLÍCITOS por campo (§4.2): el hecho que la ruta acaba de
 * calcular, sin depender de la re-lectura de la fila legada. Claves = campos
 * de `order_shipments` + los 4 campos de `orders` que manejan los grupos
 * `social`/`fraud`. `undefined` = "no lo sé, usa el fallback" (re-lectura
 * legada → fila tipada existente); `null` = "borrar el hecho" (gana siempre).
 *
 * Por qué existe: al retirar las escrituras de las 44 columnas dropeadas, la
 * fila legada queda CONGELADA (valor viejo o NULL en filas nuevas); re-leerla
 * devolvería valores obsoletos. Las rutas que tocan un hecho pasan su valor
 * acá; el resto de los campos del mismo grupo conserva primero la fila
 * tipada viva y, en su defecto, el legado (paridad pre-cambio e ids de test).
 */
export interface TypedWriteValues {
  flowState?: string | null;
  carrier?: string | null;
  guideNumber?: string | null;
  courierVerificationCode?: string | null;
  pickupPin?: string | null;
  documentStorageKey?: string | null;
  documentSha256?: string | null;
  courierOseId?: string | null;
  emissionSource?: string | null;
  emittedAt?: Date | null;
  dispatchSerial?: string | null;
  dispatchRetry?: boolean | null;
  preparedBy?: string | null;
  preparedAt?: Date | null;
  trackingSnapshot?: unknown;
  deliveryMode?: string | null;
  /** Bloque JSONB §4.1 (merge sobre el bloque vivo; `null` = limpiar). */
  quote?: Record<string, unknown> | null;
  /** Bloque JSONB §4.1 (merge sobre el bloque vivo; `null` = limpiar). */
  destination?: Record<string, unknown> | null;
  salesChannel?: string | null;
  customerSocialHandle?: string | null;
  isFraudHeld?: boolean;
  fraudHoldMeta?: Record<string, unknown> | null;
}

export interface TypedWriteRequest {
  /** Grupos a sincronizar. */
  groups?: readonly TypedSyncGroup[];
  /** Valores explícitos por campo (ver `TypedWriteValues`). */
  values?: TypedWriteValues;
}

/** Superficie Prisma mínima del escritor tipado (runtime + dobles). */
export interface TypedWriteDb {
  order: {
    findUnique?(args: any): Promise<any | null>;
    update?(args: any): Promise<any>;
    upsert?(args: any): Promise<any>;
  };
  orderShipment: {
    findUnique?(args: any): Promise<any | null>;
    update?(args: any): Promise<any>;
    upsert?(args: any): Promise<any>;
  };
  $queryRaw?(...args: any[]): Promise<any[]>;
  queryRaw?(...args: any[]): Promise<any[]>;
}

async function loadRowForWrite(db: TypedWriteDb, legacyId: string): Promise<LegacyOrderRow | null> {
  const runner: DualWriteDb = typeof db.$queryRaw === 'function'
    ? (db as unknown as DualWriteDb)
    : ({ $queryRaw: (s: TemplateStringsArray, ...v: unknown[]) => db.queryRaw!(s, ...v) } as unknown as DualWriteDb);
  // T50 (R2.14): la relectura de ESCRITURA es un `SELECT … FOR UPDATE` —
  // ver `loadLockingLegacyOrderRow`. La fila se lee con las columnas que
  // EXISTAN en cada esquema (44 legadas hoy / 24 keep-list tras el DROP)
  // sin que la sentencia falle — un SELECT con columna inexistente abortaría
  // la transacción (42703) y rompería las escrituras dentro de `$transaction`.
  // Los hechos dropeados ausentes responden `undefined` → null en los
  // mappers §4.2 (que es exactamente su estado en un esquema post-DROP).
  return loadLockingLegacyOrderRow(runner, legacyId);
}

/**
 * T50 (R2.14) — relectura de escritura de `writeTypedState` con bloqueo
 * pesimista: `SELECT … FOR UPDATE` sobre la fila legada del pedido.
 *
 * Por qué la fila LEGADA y no `orders`/`order_shipments`: toda escritura
 * tipada pasa por esta relectura ANTES de tocar el modelo tipado, así que
 * la fila legada del pedido actúa como mutex por pedido — dentro de una
 * transacción el bloqueo se retiene hasta el commit y serializa el
 * read-modify-write completo (findUnique → merge §4.2 → update/upsert) entre
 * el poller BSale y las acciones de usuario: el segundo lee el estado ya
 * commiteado en lugar de pisarlo (lost update). Además el orden de bloqueo
 * es SIEMPRE legado → tipado (los pares R2.11/R2.12 y las rutas de flujo
 * primero tocan `orders_journal`), por lo que no puede haber deadlocks.
 *
 * Sin transacción (cliente raíz en autocommit) el bloqueo se libera al
 * terminar el statement: degrada al comportamiento previo, sin daño — los
 * call sites que necesitan atomicidad abren `$transaction` (R2.11/R2.12,
 * flujos con `runWithTransactionalAudit`).
 */
async function loadLockingLegacyOrderRow(
  db: DualWriteDb,
  legacyId: string,
): Promise<LegacyOrderRow | null> {
  const head = 'SELECT id, "grossTotalPen", * FROM orders_journal WHERE id = ';
  const tail = '::uuid FOR UPDATE';
  const strings = Object.assign([head, tail], { raw: [head, tail] }) as unknown as TemplateStringsArray;
  const rows = (await db.$queryRaw(strings, legacyId)) as LegacyOrderRow[];
  return rows?.[0] ?? null;
}

/** quote §4.1: el bloque legado manda; `choiceSource` (solo tipado) se
 * conserva cuando el legado ya no lo trae. */
function quoteBlockFromLegacy(mapped: any, existing: any, row: LegacyOrderRow): unknown {
  if (mapped) return { ...mapped, choiceSource: mapped.choiceSource ?? existing?.choiceSource ?? null };
  // Legado sin cotización: limpia los campos duales, conserva el solo-tipado.
  // `choiceConflict` vive también en la fila tipada (es la verdad viva cuando
  // el legado está congelado); el legado queda como respaldo en ids/filas
  // antiguas donde ambos coincidían (paridad).
  if (existing) {
    return {
      choiceSource: existing.choiceSource ?? null,
      choiceConflict: existing.choiceConflict ?? row.delivery_choice_conflict === true,
    };
  }
  return null;
}

/** destination §4.1: ídem con `address2Raw` (solo tipado en Fase 4). */
function destinationBlockFromLegacy(mapped: any, existing: any): unknown {
  if (mapped) return { ...mapped, address2Raw: mapped.address2Raw ?? existing?.address2Raw ?? null };
  if (existing) return { address2Raw: existing.address2Raw ?? null };
  return null;
}

function shipmentGroupData(
  mapped: ShipmentUpsertData | null,
  existing: any,
  row: LegacyOrderRow,
  groups: readonly TypedSyncGroup[],
  values: TypedWriteValues | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const group of groups) {
    const fields = GROUP_FIELDS[group];
    if (fields) for (const field of fields) out[field] = pickShipmentScalar(field, values, existing, mapped);
  }
  if (groups.includes('quote')) out.quote = quoteValue(mapped, existing, row, values);
  if (groups.includes('destination')) out.destination = destinationValue(mapped, existing, values);
  return out;
}

/** Prioridad de un escalar: valor explícito → fila tipada viva → legado → null. */
function pickShipmentScalar(
  field: keyof ShipmentUpsertData,
  values: TypedWriteValues | undefined,
  existing: any,
  mapped: ShipmentUpsertData | null,
): unknown {
  const explicit = values ? (values as any)[field] : undefined;
  if (explicit !== undefined) return explicit;
  const live = existing ? existing[field] : undefined;
  if (live !== undefined) return live;
  return mapped ? mapped[field] ?? null : null;
}

/** Ídem para los campos de `orders` (grupos `social`/`fraud`). */
function pickOrderScalar(
  field: keyof OrderUpsertData,
  values: TypedWriteValues | undefined,
  existingOrder: any,
  mappedOrder: OrderUpsertData,
): unknown {
  const explicit = values ? (values as any)[field] : undefined;
  if (explicit !== undefined) return explicit;
  const live = existingOrder ? existingOrder[field] : undefined;
  if (live !== undefined) return live;
  return mappedOrder[field];
}

function quoteValue(
  mapped: ShipmentUpsertData | null,
  existing: any,
  row: LegacyOrderRow,
  values: TypedWriteValues | undefined,
): unknown {
  const explicit = values ? values.quote : undefined;
  if (explicit === undefined) {
    // Sin valores explícitos: el mismo espejo legado de siempre (ids de test
    // y rutas que no tocan la cotización).
    return quoteBlockFromLegacy(mapped?.quote ?? null, existing?.quote ?? null, row);
  }
  if (explicit === null) return quoteBlockFromLegacy(null, existing?.quote ?? null, row);
  const base = existing ? existing.quote ?? null : mapped?.quote ?? null;
  const merged = base ? { ...base, ...explicit } : { ...QUOTE_DEFAULTS, ...explicit };
  return hasQuoteData(merged) ? merged : null;
}

function destinationValue(
  mapped: ShipmentUpsertData | null,
  existing: any,
  values: TypedWriteValues | undefined,
): unknown {
  const explicit = values ? values.destination : undefined;
  if (explicit === undefined) {
    return destinationBlockFromLegacy(mapped?.destination ?? null, existing?.destination ?? null);
  }
  if (explicit === null) return destinationBlockFromLegacy(null, existing?.destination ?? null);
  const base = existing ? existing.destination ?? null : mapped?.destination ?? null;
  const { branch: branchPartial, ...rest } = explicit;
  const merged: Record<string, unknown> = base
    ? { ...base, ...rest }
    : { ...DESTINATION_DEFAULTS, ...rest };
  if (branchPartial !== undefined) {
    merged.branch = resolveBranch(base?.branch ?? null, branchPartial);
  }
  return hasDestinationData(merged) ? merged : null;
}

/**
 * Escribe el estado de `legacyId` en `orders`/`order_shipments` con el mapa
 * §4.2: crea la fila tipada si no existe (semántica idempotente del
 * backfill) y actualiza SOLO los grupos pedidos. Los valores salen de la fila
 * legada YA escrita → tipado y legado quedan idénticos (paridad y guardias
 * del DROP siguen satisfacibles). Invocar DESPUÉS del UPDATE legado y dentro
 * del mismo `$transaction` cuando la ruta lo tenga. Si la fila legada no
 * tiene datos de logística no se crea satélite (guardia de conteo §4.2).
 */
export async function writeTypedState(
  db: TypedWriteDb,
  legacyId: string,
  req: TypedWriteRequest,
): Promise<void> {
  // Doble sin superficie tipada (specs legacy fuera de esta migración):
  // degrada como degradaban sus lecturas, sin romper el contrato del doble.
  const surface =
    db?.order && db.orderShipment &&
    typeof db.order.findUnique === 'function' &&
    typeof db.order.update === 'function' &&
    typeof db.order.upsert === 'function' &&
    typeof db.orderShipment.findUnique === 'function' &&
    typeof db.orderShipment.update === 'function' &&
    typeof db.orderShipment.upsert === 'function' &&
    (typeof db.$queryRaw === 'function' || typeof db.queryRaw === 'function');
  if (!surface) return;
  const row = await loadRowForWrite(db, legacyId);
  if (!row?.salesId) return;
  const mappedOrder = mapLegacyRowToOrder(row);
  const mappedShipment = mapLegacyRowToShipment(row);
  const groups = req.groups ?? [];
  const values = req.values;
  const shipmentGroups = groups.some((g) => GROUP_FIELDS[g] || g === 'quote' || g === 'destination');
  /** Algún valor explícito con DATO (no nulo) ⇒ la ruta trae un hecho
   * nuevo: basta para crear el satélite aunque la fila legada (congelada)
   * no tenga datos de logística — el caso de las filas nuevas
   * post-migración. Los bloques cuentan con la misma regla que
   * `buildQuote`/`buildDestination` (§4.1): sin dato → sin hecho. */
  const explicitShipmentFact = groups.some((g) => {
    const fields = GROUP_FIELDS[g];
    if (fields) {
      return fields.some((f) => {
        const v = values ? (values as any)[f] : undefined;
        return v !== undefined && v !== null;
      });
    }
    if (g === 'quote' || g === 'destination') {
      const v = values ? (values as any)[g] : undefined;
      if (v === undefined || v === null) return false;
      return g === 'quote' ? hasQuoteData(v) : hasDestinationData(v);
    }
    return false;
  });

  const existingOrder = await db.order.findUnique!({ where: { salesId: row.salesId } });
  const orderData: Record<string, unknown> = {};
  if (groups.includes('social')) {
    orderData.salesChannel = pickOrderScalar('salesChannel', values, existingOrder, mappedOrder);
    orderData.customerSocialHandle = pickOrderScalar(
      'customerSocialHandle', values, existingOrder, mappedOrder,
    );
  }
  if (groups.includes('fraud')) {
    orderData.isFraudHeld = pickOrderScalar('isFraudHeld', values, existingOrder, mappedOrder);
    orderData.fraudHoldMeta = pickOrderScalar('fraudHoldMeta', values, existingOrder, mappedOrder);
  }

  let orderId: string | null = existingOrder?.id ?? null;
  if (!existingOrder) {
    const created = await db.order.upsert!({
      where: { salesId: row.salesId },
      create: { ...mappedOrder, ...orderData },
      update: { ...mappedOrder, ...orderData },
    });
    orderId = created?.id ?? null;
  } else if (Object.keys(orderData).length > 0) {
    await db.order.update!({ where: { salesId: row.salesId }, data: orderData });
  }
  if (!orderId) return;

  const existingShip = await db.orderShipment.findUnique!({ where: { orderId } });
  const wantsShipment =
    shipmentGroups && (mappedShipment != null || existingShip != null || explicitShipmentFact);
  if (!wantsShipment) return;

  const data = shipmentGroupData(mappedShipment, existingShip, row, groups, values);
  if (existingShip) {
    if (Object.keys(data).length > 0) await db.orderShipment.update!({ where: { orderId }, data });
    return;
  }
  const createData: Record<string, unknown> = {
    ...(mappedShipment ?? {}),
    createdAt: mappedShipment?.createdAt ?? asDate(row.createdAt) ?? new Date(0),
    updatedAt: mappedShipment?.updatedAt ?? asDate(row.updatedAt) ?? new Date(0),
    dispatchRetry: mappedShipment?.dispatchRetry ?? row.shipping_dispatch_retry ?? null,
    ...data,
    orderId,
  };
  await db.orderShipment.upsert!({ where: { orderId }, create: createData, update: data });
}


async function loadLegacyOrderRows(db: DualWriteDb): Promise<LegacyOrderRow[]> {
  const sql = `SELECT ${LEGACY_ORDER_COLUMNS} FROM orders_journal ORDER BY "createdAt", id`;
  const strings = Object.assign([sql], { raw: [sql] }) as unknown as TemplateStringsArray;
  return (await db.$queryRaw(strings)) as LegacyOrderRow[];
}

async function loadLegacyOrderRow(
  db: DualWriteDb,
  legacyId: string,
): Promise<LegacyOrderRow | null> {
  const head = 'SELECT id, "grossTotalPen", * FROM orders_journal WHERE id = ';
  const tail = '::uuid';
  const strings = Object.assign([head, tail], { raw: [head, tail] }) as unknown as TemplateStringsArray;
  const rows = (await db.$queryRaw(strings, legacyId)) as LegacyOrderRow[];
  return rows?.[0] ?? null;
}

export { loadLegacyOrderRows, loadLegacyOrderRow };

// Re-export del contract (§4.2) — los consumidores (backfill, paridad,
// contract-guard) siguen importando todo desde este módulo.
export {
  CONTRACT_DROP_COLUMNS,
  CONTRACT_KEEP_COLUMNS,
  ContractGuard,
  buildContractGuards,
  generateContractGuardSql,
} from './orders-journal-contract';
// §4.2 helpers puros (viven en el contract; los consumidores siguen
// importándolos desde aquí — re-export histórico).
export {
  documentRefFacts,
  inverseCourierCodes,
  splitSocialHandle,
} from './orders-journal-contract';
export {
  ComparisonStatus,
  FieldComparison,
  compareLegacyToStored,
} from './orders-journal-contract';
