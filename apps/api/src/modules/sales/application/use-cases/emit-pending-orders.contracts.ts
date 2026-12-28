/**
 * Contratos y reglas de la emisión de documentos de venta en BSale (HU-004)
 * — módulo extraído de `emit-pending-orders.use-case.ts` (G-06): formas de
 * datos, puerto del journal de emisión, resultados de corrida, errores y
 * clasificación de fallos, y rutas legales de la máquina de estados.
 * Sin I/O: el caso de uso y sus hermanos importan desde aquí.
 */
import { OrderState } from '@fuse/shared-types';

// ────────────────────────────── Contratos de datos ──────────────────────────────

export interface EmissionLine {
  id: string;
  shopifyVariantId: string;
  /** El webhook siempre persiste 0: se cruza con variant_mappings al emitir. */
  bsaleVariantId: number;
  quantity: number;
  /** Prisma Decimal | string | number */
  shopifyUnitPricePen: any;
  allocatedDiscountPen: any;
  /** Línea sintética de flete (ingesta Shopify): la emisión la salta; el flete se agrega desde shippingServiceVariantId. */
  isShippingService?: boolean;
}

export interface EmissionOrder {
  id: string;
  shopifyOrderId: string;
  orderNumber: string;
  salesId: string;
  state: OrderState;
  documentTypeId: number;
  shippingServiceVariantId: number | null;
  bsaleDocumentId: number | null;
  customerDniRuc: string;
  customerDocumentType?: string | null;
  customerDocumentNumber?: string | null;
  customerName: string;
  grossTotalPen: any;
  /** Fecha/hora de pago real (columna paidAt) — emissionDate/recordDate BSale. */
  paidAt: any;
  /** Último errorCode registrado (columna errorCode de orders_journal). */
  errorCode?: string | null;
  /** Contexto de revisión: guarda autoRetryAttempts para el tope de 3. */
  reviewContext?: any;
  /**
   * Contacto REAL del pedido para los `dynamicAttributes` de BSale (§7.8).
   * Columnas añadidas con SQL plano (orders_journal.customer_phone /
   * customer_address / customer_district): null cuando Shopify no tiene el
   * dato — en ese caso el atributo correspondiente queda AUSENTE en el
   * payload (cero datos fabricados).
   */
  customerPhone?: string | null;
  customerAddress?: string | null;
  customerDistrict?: string | null;
  /**
   * Petición P5.2 — elección de entrega del cliente (columnas delivery_*,
   * SQL plano). Solo alimenta el atributo AGENCIA (92) de BSale cuando el
   * cliente eligió agencia/domicilio de verdad; sin elección → ausente.
   */
  deliveryMode?: string | null;
  deliveryCourier?: string | null;
  deliveryBranchId?: string | null;
  deliveryBranchName?: string | null;
  lines: EmissionLine[];
}

export interface ComputedLineValue {
  lineId: string;
  netUnitValue: number;
  discountPercent: number;
}

export interface IEmissionJournalRepository {
  /** Órdenes emitibles: estados previos al documento y sin bsaleDocumentId. */
  findPendingEmission(): Promise<EmissionOrder[]>;
  /** Órdenes en bandeja de revisión (auto-recuperación acotada). */
  findReviewRequired(): Promise<EmissionOrder[]>;
  /** Cruce shopifyVariantId → bsaleVariantId (el webhook persiste 0). */
  resolveBsaleVariantIds(shopifyVariantIds: string[]): Promise<Record<string, number>>;
  /** Persiste los netos calculados (corrige el placeholder bsaleNetUnitValue=0). */
  persistComputedLines(orderId: string, values: ComputedLineValue[]): Promise<void>;
  saveState(
    orderId: string,
    state: OrderState,
    patch?: {
      bsaleDocumentId?: number | null;
      bsaleSerialNumber?: string | null;
      customerName?: string | null;
      errorCode?: string | null;
      reviewContext?: any;
    },
  ): Promise<void>;
  /** T24: observaciones completas (texto + autor + fecha) para el comment de emisión. */
  listObservations(
    orderId: string,
  ): Promise<Array<{ id: string; text: string; authorName: string; createdAt: Date }>>;
  /**
   * Persiste el contacto REAL resuelto en Shopify (columnas añadidas con SQL
   * plano). Solo rellena campos vacíos (COALESCE): nunca pisa un valor real
   * ya guardado y las cadenas vacías siguen siendo NULL.
   */
  saveContactFields(
    orderId: string,
    contact: {
      customerPhone?: string | null;
      customerAddress?: string | null;
      customerDistrict?: string | null;
    },
  ): Promise<void>;
  /**
   * HU-007 CA-5 / FT-004 RF-006 — guard duro antifraude: ¿el pedido está en
   * retención por contracargo (fraud_hold)? La emisión lo consulta ANTES del
   * POST. Error de lectura → se trata como SÍ retenido (fail-closed: mejor no
   * emitir que emitir un pedido retenido).
   */
  isFraudHeld(orderId: string): Promise<boolean>;
}

export const EMISSION_JOURNAL_REPO = Symbol('IEmissionJournalRepository');

// ────────────────────────────── Resultados ──────────────────────────────

export interface EmissionActorContext {
  userId?: string | null;
  actorRole?: string;
  ipAddress?: string;
  /** Disparo manual (POST /api/sales/emit-pending): recupera reintentables aunque EMISSION_AUTO_RETRY esté apagado. */
  manual?: boolean;
}

export type EmissionOutcomeKind =
  | 'EMITTED'
  | 'REVIEW_REQUIRED'
  | 'RECONCILING'
  | 'SKIPPED'
  | 'ABORTED';

export interface EmissionOutcome {
  orderId: string;
  orderNumber: string;
  outcome: EmissionOutcomeKind;
  bsaleDocumentId?: number;
  bsaleSerialNumber?: string | null;
  error?: string;
}

export interface EmissionRunResult {
  processed: number;
  emitted: number;
  reviewRequired: number;
  reconciling: number;
  skipped: number;
  /** Órdenes devueltas a VALIDATED por la auto-recuperación acotada. */
  recovered: number;
  aborted: boolean;
  abortReason?: string;
  results: EmissionOutcome[];
}

// ────────────────────────────── Errores y clasificación ──────────────────────────────

/** Error de datos del pedido: nunca llegó (ni llegará) un POST a BSale. */
export class EmissionDataError extends Error {
  constructor(
    public readonly errorCode: string,
    message: string,
    public readonly metadata?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'EmissionDataError';
  }
}

const SYSTEMIC_ERROR_PATTERNS: RegExp[] = [
  /BSALE_HTTP_ERROR: (401|403|429|5\d\d)/,
  /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|socket hang up|network error/i,
];

/** Fallo que afecta a toda la corrida (BSale inaccesible / auth caída). */
export function isSystemicError(err: any): boolean {
  const msg = String(err?.message || err || '');
  return SYSTEMIC_ERROR_PATTERNS.some((p) => p.test(msg));
}

export type EmitFailureKind =
  | 'SCOPE' // rechazo interno ANTES del POST (payload fuera de alcance)
  | 'REJECTED' // BSale respondió 4xx: el documento NO se creó
  | 'AMBIGUOUS'; // timeout / 5xx / red: el documento PUDO crearse

export function classifyEmitFailure(err: any): EmitFailureKind {
  const msg = String(err?.message || err || '');
  if (msg.includes('WRITE_SCOPE_VIOLATION')) return 'SCOPE';
  if (/BSALE_HTTP_ERROR: (400|401|403|404|405|409|415|422|429)/.test(msg)) return 'REJECTED';
  return 'AMBIGUOUS';
}

export function isAuthRejection(err: any): boolean {
  return /BSALE_HTTP_ERROR: (401|403|429)/.test(String(err?.message || err || ''));
}

export function errorCodeOf(err: any): string {
  if (err?.errorCode) return String(err.errorCode);
  const msg = String(err?.message || err || 'EMISSION_FAILED');
  const http = msg.match(/BSALE_HTTP_ERROR: (\d{3})/);
  if (http) return `BSALE_HTTP_ERROR_${http[1]}`;
  const token = msg.split(/[\s:(]/)[0].replace(/[^A-Za-z0-9_]/g, '');
  return (token || 'EMISSION_FAILED').toUpperCase();
}

// ────────────────────────────── Rutas legales de la máquina de estados ──────────────────────────────

/** RECEIVED → VALIDATED → MAY_WRITE → RECONCILING (lock de escritura). */
export function pathToWriteLock(from: OrderState): OrderState[] {
  if (from === OrderState.RECEIVED) return [OrderState.VALIDATED, OrderState.MAY_WRITE, OrderState.RECONCILING];
  if (from === OrderState.VALIDATED) return [OrderState.MAY_WRITE, OrderState.RECONCILING];
  if (from === OrderState.MAY_WRITE) return [OrderState.RECONCILING];
  return []; // RECONCILING ya tiene el lock
}

/** Camino legal hacia REVIEW_REQUIRED desde cualquier estado emitible. */
export function pathToReviewRequired(from: OrderState): OrderState[] {
  if (from === OrderState.RECEIVED) return [OrderState.REVIEW_REQUIRED];
  if (from === OrderState.VALIDATED) return [OrderState.MAY_WRITE, OrderState.RECONCILING, OrderState.REVIEW_REQUIRED];
  if (from === OrderState.MAY_WRITE) return [OrderState.RECONCILING, OrderState.REVIEW_REQUIRED];
  if (from === OrderState.RECONCILING) return [OrderState.REVIEW_REQUIRED];
  return [];
}

export const EMITTABLE_STATES: OrderState[] = [
  OrderState.RECEIVED,
  OrderState.VALIDATED,
  OrderState.MAY_WRITE,
];

/**
 * Auto-recuperación acotada (HU-004): solo los fallos de emisión que pueden
 * resolverse solos vuelven a VALIDATED. Errores de datos (variantes, líneas,
 * DNI) requieren intervención humana y NO se reintentan solos.
 */
const RETRYABLE_EMISSION_ERROR_RULES: Array<string | RegExp> = [
  /^BSALE_HTTP_ERROR_/, // perfil/config de BSale (doc types, auth, scope)
  'ORDER_TOTAL_NOT_REPRESENTABLE', // los descuentos capturados lo hacen representable
];
export const MAX_AUTO_RETRY_ATTEMPTS = 3;

export function isRetryableEmissionError(errorCode?: string | null): boolean {
  if (!errorCode) return false;
  return RETRYABLE_EMISSION_ERROR_RULES.some((rule) =>
    typeof rule === 'string' ? rule === errorCode : rule.test(errorCode),
  );
}
