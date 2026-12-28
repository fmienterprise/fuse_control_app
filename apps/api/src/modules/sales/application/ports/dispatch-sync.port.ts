/**
 * Puerto de datos de la sincronización de despachos BSale (G-03, ADR-008).
 *
 * El caso de uso solo conoce estas interfaces con tipos de la aplicación:
 * nunca importa `@prisma/client` ni `shared/infrastructure`. El adaptador
 * Prisma vive en `infrastructure/prisma-dispatch-sync.repository.ts` y es el
 * único sitio que traduce estas formas a las del ORM.
 */

/** Token de inyección del puerto en `sales.module.ts`. */
export const DISPATCH_SYNC_PORT = Symbol('DispatchSyncPort');

/** Valor JSON de la aplicación (equivalente al tipo JsonValue del ORM). */
export type DispatchSyncJsonValue =
  | string
  | number
  | boolean
  | null
  | DispatchSyncJsonValue[]
  | { [key: string]: DispatchSyncJsonValue };

// ---------------------------------------------------------------------------
// audit_logs
// ---------------------------------------------------------------------------

/** Filtro de igualdad sobre un path de `payloadDiff` (JSON en la base). */
export interface DispatchSyncJsonPathFilter {
  path: string[];
  equals: unknown;
}

export interface DispatchSyncAuditWhere {
  actionCode?: string;
  targetRef?: string;
  payloadDiff?: DispatchSyncJsonPathFilter;
  OR?: DispatchSyncAuditWhere[];
}

export interface DispatchSyncAuditFindManyArgs {
  where?: DispatchSyncAuditWhere;
  orderBy?: { createdAt?: 'asc' | 'desc' };
  take?: number;
}

export interface DispatchSyncAuditFindFirstArgs {
  where?: DispatchSyncAuditWhere;
  select?: { targetRef?: boolean; payloadDiff?: boolean };
}

export interface DispatchSyncAuditCreateData {
  userId: string | null;
  actorRole: string;
  actionCode: string;
  targetRef: string;
  payloadDiff: DispatchSyncJsonValue;
  ipAddress: string;
}

export interface DispatchSyncAuditCreateArgs {
  data: DispatchSyncAuditCreateData;
}

/** Campos de `audit_logs` que consume el caso de uso. */
export interface DispatchSyncAuditRow {
  targetRef: string | null;
  payloadDiff: unknown;
}

export interface DispatchSyncAuditLogStore {
  findMany(args?: DispatchSyncAuditFindManyArgs): Promise<DispatchSyncAuditRow[]>;
  findFirst(args?: DispatchSyncAuditFindFirstArgs): Promise<DispatchSyncAuditRow | null>;
  create(args: DispatchSyncAuditCreateArgs): Promise<DispatchSyncAuditRow>;
}

// ---------------------------------------------------------------------------
// orders_journal
// ---------------------------------------------------------------------------

/** Línea de pedido en las formas que consume la sincronización. */
export interface DispatchSyncOrderLine {
  variantId?: number | null;
  bsaleVariantId?: number | null;
  quantity?: number | null;
  isShippingService?: boolean | null;
}

/**
 * Campos de `orders_journal` que garantiza el puerto. Las columnas de solo
 * escritura (guía, serial, reintento) no existen en el esquema del ORM y se
 * leen por SQL crudo, donde llegan como filas sin tipar.
 */
export interface DispatchSyncOrderRow {
  id: string;
  orderNumber?: string | null;
  documentTypeId?: number | null;
  bsaleDocumentId?: number | null;
  customerName?: string | null;
  customerDniRuc?: string | null;
  /** Decimal en runtime; el caso de uso lo lee con `Number(...)`. */
  grossTotalPen?: unknown;
  paidAt?: Date | string | number | null;
  saleAt?: Date | string | number | null;
  state?: string | null;
  errorCode?: string | null;
  lines?: DispatchSyncOrderLine[];
  __syncClosed?: boolean;
}

export interface DispatchSyncOrderWhere {
  id?: { in?: string[]; not?: string };
  salesId?: { in: string[] };
  documentTypeId?: { in: number[] };
  bsaleDocumentId?: { not: null };
  state?: { not?: string; notIn?: string[] };
  /** `null` = IS NULL (el SQL legado usaba COALESCE(errorCode,'') <> …). */
  errorCode?: { not: string } | null;
  OR?: DispatchSyncOrderWhere[];
  AND?: DispatchSyncOrderWhere[];
}

export interface DispatchSyncOrderFindUniqueArgs {
  where: { id: string };
  include?: { lines?: boolean };
  select?: { bsaleDocumentId?: boolean };
}

export interface DispatchSyncOrderFindManyArgs {
  where?: DispatchSyncOrderWhere;
  include?: { lines?: boolean };
  /** Fase 3: selección de columnas DECLARADAS (el caso de uso pide las que necesita). */
  select?: Record<string, boolean>;
  orderBy?: Record<string, 'asc' | 'desc'>;
}

export interface DispatchSyncOrderJournalStore {
  findUnique(args: DispatchSyncOrderFindUniqueArgs): Promise<DispatchSyncOrderRow | null>;
  findMany(args?: DispatchSyncOrderFindManyArgs): Promise<DispatchSyncOrderRow[]>;
}

// ---------------------------------------------------------------------------
// Fase 3 (T5/S2): modelo tipado `orders` + satélite `order_shipments`
// ---------------------------------------------------------------------------

/** Satélite logístico tipado que consume la sincronización. */
export interface DispatchSyncShipmentRow {
  flowState?: string | null;
  guideNumber?: string | null;
  dispatchSerial?: string | null;
  dispatchRetry?: boolean | null;
  deliveryMode?: string | null;
  destination?: unknown;
}

/** Fila tipada `orders` con su satélite (el cruce con el legado es por salesId). */
export interface DispatchSyncTypedOrderRow {
  salesId?: string | null;
  shipment?: DispatchSyncShipmentRow | null;
}

export interface DispatchSyncTypedOrderFindManyArgs {
  where?: {
    salesId?: { in: string[] };
    shipment?: { dispatchSerial?: string };
  };
  select?: {
    salesId?: boolean;
    shipment?: { select?: Record<string, boolean> };
  };
}

export interface DispatchSyncTypedOrderStore {
  findMany(args?: DispatchSyncTypedOrderFindManyArgs): Promise<DispatchSyncTypedOrderRow[]>;
  findUnique?(args: {
    where: { salesId: string };
    select?: { shipment?: { select?: Record<string, boolean> } };
  }): Promise<DispatchSyncTypedOrderRow | null>;
}

// ---------------------------------------------------------------------------
// order_observations
// ---------------------------------------------------------------------------

export interface DispatchSyncObservationFindFirstArgs {
  where: { orderId: string; text: string };
  select?: { id?: boolean };
}

export interface DispatchSyncObservationCreateData {
  orderId: string;
  authorName: string;
  authorRole: string;
  kind: string;
  text: string;
}

export interface DispatchSyncObservationCreateArgs {
  data: DispatchSyncObservationCreateData;
}

export interface DispatchSyncOrderObservationStore {
  findFirst(args: DispatchSyncObservationFindFirstArgs): Promise<{ id: string } | null>;
  create(args: DispatchSyncObservationCreateArgs): Promise<{ id: string }>;
}

// ---------------------------------------------------------------------------
// SQL crudo y transacciones (abstracción de runner, sin tipos Prisma)
// ---------------------------------------------------------------------------

/**
 * Fragmento SQL de la aplicación: conserva el mismo contrato `strings`/`values`
 * que usa el ORM por debajo, sin importarlo. El adaptador lo traduce antes de
 * pasárselo a Prisma, con lo que el texto del query queda idéntico.
 */
export interface SqlFragment {
  readonly strings: readonly string[];
  readonly values: readonly unknown[];
}

export function isSqlFragment(value: unknown): value is SqlFragment {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as SqlFragment).strings) &&
    Array.isArray((value as SqlFragment).values)
  );
}

/** Etiqueta de SQL con interpolación; aplana fragmentos anidados como el ORM. */
export function sql(strings: TemplateStringsArray, ...values: unknown[]): SqlFragment {
  const outStrings: string[] = [strings[0] ?? ''];
  const outValues: unknown[] = [];
  values.forEach((value, index) => {
    if (isSqlFragment(value)) {
      // El fragmento ocupa el hueco del valor: su texto inicial se concatena
      // al literal anterior y el resto queda en las posiciones siguientes.
      outStrings[outStrings.length - 1] += value.strings[0] ?? '';
      outValues.push(...value.values);
      for (let i = 1; i < value.strings.length; i += 1) outStrings.push(value.strings[i]);
      outStrings[outStrings.length - 1] += strings[index + 1] ?? '';
    } else {
      // Cada valor crea la frontera con el literal que le sigue.
      outValues.push(value);
      outStrings.push(strings[index + 1] ?? '');
    }
  });
  return { strings: outStrings, values: outValues };
}

/** Fragmento vacío (equivalente a `Prisma.empty`). */
export const emptySql: SqlFragment = { strings: [''], values: [] };

/** Une fragmentos con `separator` entre ellos (equivalente a `Prisma.join`). */
export function joinSql(fragments: readonly SqlFragment[], separator = ','): SqlFragment {
  if (fragments.length === 0) return { strings: [''], values: [] };
  const outStrings: string[] = [...fragments[0].strings];
  const outValues: unknown[] = [...fragments[0].values];
  for (let i = 1; i < fragments.length; i += 1) {
    const fragment = fragments[i];
    outStrings[outStrings.length - 1] += separator + (fragment.strings[0] ?? '');
    outValues.push(...fragment.values);
    for (let j = 1; j < fragment.strings.length; j += 1) outStrings.push(fragment.strings[j]);
  }
  return { strings: outStrings, values: outValues };
}

/** Niveles de aislamiento que el caso de uso puede pedir a `transaction`. */
export type DispatchSyncIsolationLevel = 'Serializable';

export interface DispatchSyncTransactionOptions {
  isolationLevel?: DispatchSyncIsolationLevel;
}

// ---------------------------------------------------------------------------
// Puerto
// ---------------------------------------------------------------------------

/** Superficie de datos compartida por la raíz y cada transacción. */
export interface DispatchSyncStore {
  auditLog: DispatchSyncAuditLogStore;
  orderJournal: DispatchSyncOrderJournalStore;
  orderObservation: DispatchSyncOrderObservationStore;
  /** Fase 3: modelo tipado `orders` + `order_shipments` (lecturas de flujo). */
  order: DispatchSyncTypedOrderStore;
  /** Ejecuta un query parametrado en forma de etiqueta y devuelve filas. */
  queryRaw(strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown[]>;
  /** Ejecuta un UPDATE/DELETE parametrado y devuelve las filas afectadas. */
  executeRaw(strings: TemplateStringsArray, ...values: unknown[]): Promise<number>;
}

/** Puerto de datos completo de la sincronización de despachos. */
export interface DispatchSyncPort extends DispatchSyncStore {
  /**
   * Runner de transacciones: el callback recibe la misma superficie de datos
   * que la raíz (una transacción de Prisma en el adaptador).
   */
  transaction<T>(
    fn: (tx: DispatchSyncStore) => Promise<T>,
    options?: DispatchSyncTransactionOptions,
  ): Promise<T>;
}
