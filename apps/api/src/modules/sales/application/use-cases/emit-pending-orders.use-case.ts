import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  OrderState,
  BsaleDocumentType,
  ShippingServiceVariant,
  CustomerDocumentType,
  validateCustomerDocument,
  normalizeCustomerDocumentType,
} from '@fuse/shared-types';
import { IErpPort, ERP_PORT, BsaleSalesDocumentInput } from '../../../../shared/ports/erp.port';
import {
  ISalesEmitConfigPort,
  SALES_EMIT_CONFIG_PORT,
} from '../../../../shared/ports/sales-emit-config.port';
import {
  EnvFallbackProfileResolver,
  BsaleEmissionProfile,
  BsaleEmissionProfileResolver,
} from '../../../../shared/adapters/bsale/bsale-emission-profile';
import { BsaleInstanceMetadataService } from '../../../../shared/adapters/bsale/bsale-instance-metadata.service';
import { fuseLimaDate } from '../../../../shared/adapters/bsale/bsale-erp.adapter';
import {
  SALES_CATALOG_DISCOVERY_PORT,
  CatalogDiscoveryPort,
} from '../ports/catalog-discovery.port';
import {
  OrderDestination,
  OrderDestinationSource,
  ORDER_DESTINATION_SOURCE,
} from '../../../shipping/flow-actions/emission-details.provider';
import { AUDIT_LOG_PORT, IAuditLogPort } from '../ports/audit-log.port';
import { OrderIngestionStateMachine } from '../../domain/order-ingestion-state-machine';
import { TaxAndRoundingCalculator } from '../../domain/tax-and-rounding-calculator';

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
function isSystemicError(err: any): boolean {
  const msg = String(err?.message || err || '');
  return SYSTEMIC_ERROR_PATTERNS.some((p) => p.test(msg));
}

type EmitFailureKind =
  | 'SCOPE' // rechazo interno ANTES del POST (payload fuera de alcance)
  | 'REJECTED' // BSale respondió 4xx: el documento NO se creó
  | 'AMBIGUOUS'; // timeout / 5xx / red: el documento PUDO crearse

function classifyEmitFailure(err: any): EmitFailureKind {
  const msg = String(err?.message || err || '');
  if (msg.includes('WRITE_SCOPE_VIOLATION')) return 'SCOPE';
  if (/BSALE_HTTP_ERROR: (400|401|403|404|405|409|415|422|429)/.test(msg)) return 'REJECTED';
  return 'AMBIGUOUS';
}

function isAuthRejection(err: any): boolean {
  return /BSALE_HTTP_ERROR: (401|403|429)/.test(String(err?.message || err || ''));
}

function errorCodeOf(err: any): string {
  if (err?.errorCode) return String(err.errorCode);
  const msg = String(err?.message || err || 'EMISSION_FAILED');
  const http = msg.match(/BSALE_HTTP_ERROR: (\d{3})/);
  if (http) return `BSALE_HTTP_ERROR_${http[1]}`;
  const token = msg.split(/[\s:(]/)[0].replace(/[^A-Za-z0-9_]/g, '');
  return (token || 'EMISSION_FAILED').toUpperCase();
}

/**
 * T24 — Observaciones del pedido para el `comment` de CREACIÓN del documento
 * (RES-CLI-002: es el único instante en que BSale acepta escribirlo; los
 * documentos emitidos no son editables).
 *
 * Formato: «OBSERVACIONES: <texto> — <autor> <dd/mm/yyyy> · <texto> — …».
 * El adaptador acota el resultado a 255 caracteres antes del POST.
 */
export function buildEmissionObservationComment(
  observations: Array<{ text: string; authorName: string; createdAt: Date }>,
): string {
  const entries = observations.map((obs) => {
    const created = new Date(obs.createdAt);
    const when = Number.isNaN(created.getTime()) ? '' : ` ${fuseLimaDate(created)}`;
    return `${obs.text} — ${obs.authorName}${when}`;
  });
  return `OBSERVACIONES: ${entries.join(' · ')}`;
}

const DNI_RUC_PATTERN = /^\d{8}$|^\d{11}$/;

/** Distritos genéricos: por sí solos NO determinan el distrito (regla §7.8). */
const GENERIC_DISTRICTS = new Set(['LIMA', 'LIMA Y CALLAO', 'LIMA (PROVINCIA)', 'CALLAO']);

function cleanAttributeText(value?: string | null): string {
  return String(value ?? '').trim();
}

function normalizeDistrict(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * §7.8 — `dynamicAttributes` de los documentos de venta 49/50.
 *
 * Códigos EXACTOS de `web_sale_attributes.py` (contrato §7.8):
 *   49 recojo → 106 NRO DE CELULAR · 107 DNI · 108 OBSERVACIONES
 *   50 envío  → 95 OBSERVACIONES · 96 CELULAR · 97 DIRECCION · 99 CIUDAD
 *      (93 CANAL DE VENTA · 94 USUARIO DE REDES se omiten: FUSE no tiene esos
 *       datos reales del pedido y jamás se inventan. 92 AGENCIA solo viaja con
 *       la elección REAL del cliente — petición P5.2: agencia elegida en la
 *       pantalla intermedia (atributos P2 / Address2 estricto P3) —; el
 *       backfill por operador en BSale queda como respaldo, no se pisa.)
 *
 * Regla de honestidad (directiva «cero datos fabricados»): un atributo SIN
 * dato real queda AUSENTE — no viaja con cadena vacía ni con un valor
 * derivado de otro campo. Sin NINGÚN atributo real la clave no se agrega al
 * payload, por eso la paridad dorada sigue intacta.
 */
export function buildBsaleDynamicAttributes(input: {
  /** Clasificación FUSE del pedido: 49 (recojo) o 50 (envío). */
  documentTypeId: number;
  customerPhone?: string | null;
  customerAddress?: string | null;
  customerDistrict?: string | null;
  customerDniRuc?: string | null;
  /** Observaciones del pedido YA compuestas y acotadas (comment de creación). */
  observationComment?: string | null;
  /**
   * Petición P5.2 — elección de entrega del cliente (pantalla intermedia):
   * solo con modo/courier reales viaja el atributo 92 AGENCIA al doc 50.
   */
  deliveryMode?: string | null;
  deliveryCourier?: string | null;
  deliveryBranchId?: string | null;
  deliveryBranchName?: string | null;
}): Array<{ dynamicAttributeId: number; description: string }> {
  const phone = cleanAttributeText(input.customerPhone);
  const address = cleanAttributeText(input.customerAddress);
  const district = cleanAttributeText(input.customerDistrict);
  const dni = cleanAttributeText(input.customerDniRuc);
  const observations = cleanAttributeText(input.observationComment);
  const deliveryMode = cleanAttributeText(input.deliveryMode).toLowerCase();
  const deliveryCourierRaw = cleanAttributeText(input.deliveryCourier).toLowerCase();
  const deliveryCourier =
    deliveryCourierRaw === 'shalom' || deliveryCourierRaw === 'olva' ? deliveryCourierRaw : null;
  const deliveryBranchId = cleanAttributeText(input.deliveryBranchId);
  const deliveryBranchName = cleanAttributeText(input.deliveryBranchName);

  const entries: Array<[number, string]> = [];
  if (input.documentTypeId === BsaleDocumentType.RECOJO_LIMA_NORTE) {
    if (phone) entries.push([106, phone]);
    if (validateCustomerDocument(dni).valid) entries.push([107, dni]);
    if (observations) entries.push([108, observations]);
  } else if (input.documentTypeId === BsaleDocumentType.ENVIO) {
    // P5.2 — 92 AGENCIA con la elección del cliente: agencia elegida o
    // domicilio del courier elegido. Sin elección real → ausente (jamás
    // derivado del hint legado ni del método de shipping).
    if (deliveryCourier && deliveryMode === 'courier_branch' && (deliveryBranchId || deliveryBranchName)) {
      entries.push([
        92,
        `${deliveryCourier.toUpperCase()} - AGENCIA${deliveryBranchId ? ` ${deliveryBranchId}` : ''}${
          deliveryBranchName ? ` - ${deliveryBranchName}` : ''
        }`,
      ]);
    } else if (deliveryCourier && deliveryMode === 'home_delivery') {
      entries.push([92, `${deliveryCourier.toUpperCase()} - DOMICILIO`]);
    }
    if (observations) entries.push([95, observations]);
    if (phone) entries.push([96, phone]);
    if (address) entries.push([97, address]);
    if (district && !GENERIC_DISTRICTS.has(normalizeDistrict(district))) {
      entries.push([99, district]);
    }
  }

  // Orden ASCENDENTE de id (igual que `configuration()` ordena en el script)
  return entries
    .sort(([a], [b]) => a - b)
    .map(([dynamicAttributeId, description]) => ({ dynamicAttributeId, description }));
}

/**
 * shopify_sale.py: emissionDate = medianoche UTC de la fecha de paid_at
 * convertida a Lima (UTC-5); recordDate = paid_at en unix. Nunca "ahora".
 */
function emissionTimestampFromPaidAt(paidAt: any): number {
  const paid = new Date(paidAt);
  if (Number.isNaN(paid.getTime())) {
    throw new EmissionDataError(
      'PAID_AT_INVALID',
      `paidAt inválido (${String(paidAt)}): no se puede calcular emissionDate/recordDate.`,
    );
  }
  const lima = new Date(paid.getTime() - 5 * 3600 * 1000);
  return Math.floor(
    Date.UTC(lima.getUTCFullYear(), lima.getUTCMonth(), lima.getUTCDate()) / 1000,
  );
}

// ────────────────────────────── Rutas legales de la máquina de estados ──────────────────────────────

/** RECEIVED → VALIDATED → MAY_WRITE → RECONCILING (lock de escritura). */
function pathToWriteLock(from: OrderState): OrderState[] {
  if (from === OrderState.RECEIVED) return [OrderState.VALIDATED, OrderState.MAY_WRITE, OrderState.RECONCILING];
  if (from === OrderState.VALIDATED) return [OrderState.MAY_WRITE, OrderState.RECONCILING];
  if (from === OrderState.MAY_WRITE) return [OrderState.RECONCILING];
  return []; // RECONCILING ya tiene el lock
}

/** Camino legal hacia REVIEW_REQUIRED desde cualquier estado emitible. */
function pathToReviewRequired(from: OrderState): OrderState[] {
  if (from === OrderState.RECEIVED) return [OrderState.REVIEW_REQUIRED];
  if (from === OrderState.VALIDATED) return [OrderState.MAY_WRITE, OrderState.RECONCILING, OrderState.REVIEW_REQUIRED];
  if (from === OrderState.MAY_WRITE) return [OrderState.RECONCILING, OrderState.REVIEW_REQUIRED];
  if (from === OrderState.RECONCILING) return [OrderState.REVIEW_REQUIRED];
  return [];
}

const EMITTABLE_STATES: OrderState[] = [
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
const MAX_AUTO_RETRY_ATTEMPTS = 3;

function isRetryableEmissionError(errorCode?: string | null): boolean {
  if (!errorCode) return false;
  return RETRYABLE_EMISSION_ERROR_RULES.some((rule) =>
    typeof rule === 'string' ? rule === errorCode : rule.test(errorCode),
  );
}

/**
 * HU-004 — Emisión automática de documentos de venta en BSale.
 *
 * Responsabilidades:
 * 1. Recorrer la máquina de estados legalmente (RECEIVED → VALIDATED →
 *    MAY_WRITE → lock RECONCILING → COMPLETED) sin saltarse precondiciones.
 * 2. Calcular cada línea con TaxAndRoundingCalculator (corrige el placeholder
 *    bsaleNetUnitValue=0 persistiendo el neto real).
 * 3. Emitir UN solo POST por orden con guardas de idempotencia (estado +
 *    bsaleDocumentId): jamás se emite dos veces la misma orden.
 * 4. Auditar SALE_DOCUMENT_EMITTED / SALE_EMISSION_FAILED y espejar las
 *    observaciones pendientes al documento recién creado.
 */
@Injectable()
export class EmitPendingOrdersUseCase {
  private readonly logger = new Logger(EmitPendingOrdersUseCase.name);
  private readonly stateMachine = new OrderIngestionStateMachine();
  private readonly calculator = new TaxAndRoundingCalculator();
  private isRunning = false;

  constructor(
    @Inject(ERP_PORT)
    private readonly erp: IErpPort,
    @Inject(EMISSION_JOURNAL_REPO)
    private readonly repo: IEmissionJournalRepository,
    @Inject(AUDIT_LOG_PORT)
    private readonly audit: IAuditLogPort,
    /** Perfil descubierto de la instancia BSale (fase 0 de cada corrida). */
    @Inject(BsaleInstanceMetadataService)
    @Optional()
    private readonly profileResolver?: BsaleEmissionProfileResolver,
    /** Catálogo vivo de la instancia: refresco de mapeos y flete por nombre. */
    @Inject(SALES_CATALOG_DISCOVERY_PORT)
    @Optional()
    private readonly catalogDiscovery?: CatalogDiscoveryPort,
    /**
     * Contacto REAL de Shopify (dirección de envío) para los
     * `dynamicAttributes` de BSale (§7.8). Mismo proveedor que el listado
     * (EmissionDetailsProvider/OrderDestinationSource): si no está inyectado
     * (pruebas, fuente caída) no se rellena nada y el atributo queda ausente.
     */
    @Optional()
    @Inject(ORDER_DESTINATION_SOURCE)
    private readonly contactSource?: OrderDestinationSource,
    /**
     * Configuración de emisión (EMISSION_AUTO_RETRY) resuelta fuera de la
     * aplicación (G-07): el caso de uso solo consulta el puerto. Va al final
     * y es opcional solo para construcciones manuales legadas (specs que no
     * lo pasan); en producción Nest lo resuelve siempre por token y el
     * arranque falla si el proveedor no está registrado.
     */
    @Inject(SALES_EMIT_CONFIG_PORT)
    private readonly emitConfig?: ISalesEmitConfigPort,
  ) {}

  private readonly fallbackProfileResolver = new EnvFallbackProfileResolver();

  async execute(context: EmissionActorContext = {}): Promise<EmissionRunResult> {
    const ctx = {
      userId: context.userId ?? null,
      actorRole: context.actorRole || 'Sistema',
      ipAddress: context.ipAddress || '127.0.0.1',
      manual: context.manual === true,
    };

    // Mutex: el cron y el endpoint manual comparten el mismo singleton.
    if (this.isRunning) {
      return {
        processed: 0,
        emitted: 0,
        reviewRequired: 0,
        reconciling: 0,
        skipped: 0,
        recovered: 0,
        aborted: true,
        abortReason: 'EMISSION_RUN_ALREADY_IN_PROGRESS',
        results: [],
      };
    }

    this.isRunning = true;
    try {
      return await this.run(ctx);
    } catch (err: any) {
      const reason = String(err?.message || err);
      this.logger.error(`[EMIT] Corrida abortada por error inesperado: ${reason}`);
      return {
        processed: 0,
        emitted: 0,
        reviewRequired: 0,
        reconciling: 0,
        skipped: 0,
        recovered: 0,
        aborted: true,
        abortReason: reason,
        results: [],
      };
    } finally {
      this.isRunning = false;
    }
  }

  private async run(ctx: EmissionActorContext): Promise<EmissionRunResult> {
    // 0) Auto-recuperación acotada de la bandeja de revisión (máx. 3 intentos)
    const recovered = await this.recoverRetryableReviews(ctx);

    // 0b) FASE DE DESCUBRIMIENTO (sin POST): perfil de la instancia +
    //     refresco de mapeos por SKU. Si el perfil no se puede resolver, la
    //     corrida aborta SIN tocar estados — nunca se adivinan ids.
    let profile: BsaleEmissionProfile;
    try {
      profile = await (this.profileResolver ?? this.fallbackProfileResolver).resolve();
    } catch (err: any) {
      const reason = `BSALE_DISCOVERY_FAILED: ${String(err?.message || err)}`;
      this.logger.error(`[EMIT] Corrida abortada en descubrimiento: ${reason}`);
      return {
        processed: 0,
        emitted: 0,
        reviewRequired: 0,
        reconciling: 0,
        skipped: 0,
        recovered,
        aborted: true,
        abortReason: reason,
        results: [],
      };
    }
    if (this.catalogDiscovery) {
      try {
        const summary = await this.catalogDiscovery.refreshVariantMappings();
        this.logger.log(
          `[EMIT] Catálogo de instancia: ${summary.scanned} mapeos revisados, ` +
            `${summary.updated} ids actualizados, ${summary.unknownSku} SKUs ausentes.`,
        );
      } catch (err: any) {
        this.logger.warn(
          `[EMIT] Catálogo no refrescado (${String(err?.message || err)}); ` +
            'se emite con los mapeos existentes.',
        );
      }
    }

    const orders = await this.repo.findPendingEmission();
    // §7.8 — contacto REAL faltante (teléfono/dirección/distrito) desde la
    // misma fuente batch de Shopify que usa el listado. Best-effort: si la
    // fuente no responde, las columnas quedan como estaban (NULL honesto).
    await this.fillMissingContacts(orders);

    // Pre-vuelo de stock en BSale (una consulta por corrida): evita emitir
    // comprobantes ante SUNAT por prendas con stock 0 en oficina antes de
    // validación humana (escenario BSale ≠ físico).
    let officeStockMap: Map<number, number> | null = null;
    if (orders.length > 0 && typeof this.erp.fetchOfficeStocks === 'function') {
      try {
        const stocks = await this.erp.fetchOfficeStocks(profile.officeId);
        if (Array.isArray(stocks) && stocks.length > 0) {
          officeStockMap = new Map<number, number>();
          for (const item of stocks) {
            officeStockMap.set(Number(item.variantId), Number(item.quantityAvailable ?? 0));
          }
        }
      } catch (err: any) {
        if (isSystemicError(err)) {
          const reason = String(err?.message || err);
          this.logger.error(`[EMIT] No se pudo consultar stock BSale (${reason}); corrida abortada.`);
          return {
            processed: 0,
            emitted: 0,
            reviewRequired: 0,
            reconciling: 0,
            skipped: 0,
            recovered,
            aborted: true,
            abortReason: reason,
            results: [],
          };
        }
        this.logger.warn(
          `[EMIT] Pre-vuelo de stock BSale no disponible (${String(err?.message || err)}).`,
        );
      }
    }

    const result: EmissionRunResult = {
      processed: 0,
      emitted: 0,
      reviewRequired: 0,
      reconciling: 0,
      skipped: 0,
      recovered,
      aborted: false,
      results: [],
    };

    for (const order of orders) {
      // Guarda 1 de idempotencia: nada con documento se vuelve a tocar.
      if (order.bsaleDocumentId) {
        result.skipped++;
        result.results.push({ orderId: order.id, orderNumber: order.orderNumber, outcome: 'SKIPPED' });
        continue;
      }
      // Guarda 2 de idempotencia: solo estados previos a la emisión.
      if (!EMITTABLE_STATES.includes(order.state)) {
        result.skipped++;
        result.results.push({ orderId: order.id, orderNumber: order.orderNumber, outcome: 'SKIPPED' });
        continue;
      }

      const outcome = await this.processOrder(order, ctx, profile, officeStockMap);
      result.results.push(outcome);

      if (outcome.outcome === 'SKIPPED') {
        // Retención por contracargo (HU-007 CA-5): sin emitir y sin contar
        // como procesada — el pedido espera a que se libere.
        result.skipped++;
        continue;
      }

      result.processed++;
      if (outcome.outcome === 'EMITTED') result.emitted++;
      else if (outcome.outcome === 'REVIEW_REQUIRED') result.reviewRequired++;
      else if (outcome.outcome === 'RECONCILING') result.reconciling++;
      else if (outcome.outcome === 'ABORTED') {
        result.aborted = true;
        result.abortReason = outcome.error;
        break; // BSale no está respondiendo: no siguiendo destrozando la cola
      }
    }

    return result;
  }

  private async processOrder(
    order: EmissionOrder,
    ctx: EmissionActorContext,
    profile: BsaleEmissionProfile,
    officeStockMap: Map<number, number> | null,
  ): Promise<EmissionOutcome> {
    const base = { orderId: order.id, orderNumber: order.orderNumber };

    // ── HU-007 CA-5 — guard duro antifraude ANTES de cualquier fase: pedido
    //    en retención por contracargo → sin POST, sin transición de estado.
    //    (se consulta `fraud_hold` en la base, no una caché local)
    if (await this.isFraudHeld(order)) {
      this.logger.warn(
        `[EMIT] ${order.orderNumber} está en RETENCIÓN por contracargo: no se emite hasta liberarla.`,
      );
      return { ...base, outcome: 'SKIPPED' };
    }

    // ── Fase 1: pre-vuelo local + resolución de cliente. NINGÚN POST de documento.
    let payload: BsaleSalesDocumentInput;
    let validatedCustomerName: string | null = null;
    try {
      const build = await this.buildPayload(order, profile, officeStockMap);
      await this.repo.persistComputedLines(order.id, build.computed);
      const manualCustomerVerified = order.reviewContext?.manualCustomerVerified === true;
      const clientInput = {
        code: order.customerDocumentNumber || order.customerDniRuc,
        documentType: normalizeCustomerDocumentType(order.customerDocumentType) as CustomerDocumentType | null,
        name: order.customerName,
        ...(manualCustomerVerified ? { skipDniLookup: true } : {}),
      };
      let clientId: number;
      if (typeof this.erp.resolveOrCreateClientWithName === 'function') {
        const resolved = await this.erp.resolveOrCreateClientWithName(clientInput);
        clientId = resolved.clientId;
        const candidate = String(resolved?.resolvedName ?? '')
          .trim()
          .replace(/\s+/g, ' ');
        const existing = String(order.customerName ?? '')
          .trim()
          .replace(/\s+/g, ' ');
        if (candidate && candidate !== existing) {
          validatedCustomerName = candidate;
          order.customerName = candidate;
        }
      } else {
        clientId = await this.erp.resolveOrCreateClient(clientInput);
      }
      // Las observaciones internas viajan solo en el atributo dinámico
      // OBSERVACIONES (no en `details[0].comment`, que BSale imprime en la
      // boleta/ticket del cliente). La lectura es mejor-esfuerzo.
      const comment = await this.readEmissionComment(order);
      // §7.8 — atributos dinámicos 49/50 con SOLO datos reales del pedido;
      // sin ningún atributo real la clave no viaja (paridad dorada intacta).
      const dynamicAttributes = buildBsaleDynamicAttributes({
        documentTypeId: order.documentTypeId,
        customerPhone: order.customerPhone,
        customerAddress: order.customerAddress,
        customerDistrict: order.customerDistrict,
        customerDniRuc: order.customerDniRuc,
        observationComment: comment,
        deliveryMode: order.deliveryMode,
        deliveryCourier: order.deliveryCourier,
        deliveryBranchId: order.deliveryBranchId,
        deliveryBranchName: order.deliveryBranchName,
      });
      payload = {
        // Clasificación FUSE 49/50 → id real descubierto en la instancia
        documentTypeId: build.documentTypeId,
        officeId: profile.officeId,
        sellerId: profile.sellerId,
        priceListId: profile.priceListId,
        paymentTypeId: profile.paymentTypeId,
        dispatch: 0,
        salesId: order.salesId,
        clientId,
        emissionDate: build.emissionDate,
        paymentRecordDate: build.paymentRecordDate,
        details: build.details,
        totalAmountPen: build.totalAmountPen,
        ...(dynamicAttributes.length ? { dynamicAttributes } : {}),
      };
    } catch (err: any) {
      if (isSystemicError(err)) {
        this.logger.error(
          `[EMIT] FALLO SISTÉMICO resolviendo ${order.orderNumber}: ${err.message}. ` +
            'Corrida abortada sin tocar estados (BSale no responde / auth caída).',
        );
        return { ...base, outcome: 'ABORTED', error: String(err.message) };
      }
      const errorCode = errorCodeOf(err);
      await this.transitionOrderToReview(order, order.state, errorCode, err, ctx);
      return { ...base, outcome: 'REVIEW_REQUIRED', error: String(err.message) };
    }

    // ── Fase 2: lock de escritura. La orden sale de la cola emitable ANTES del
    // POST: si el proceso cae en pleno despacho, queda en RECONCILING y la
    // reconciliación (nunca un segundo POST ciego) recupera la orden.
    let state = order.state;
    try {
      for (const target of pathToWriteLock(state)) {
        const next = this.stateMachine.transition(state, target);
        await this.repo.saveState(order.id, next, {
          errorCode: null,
          ...(target === OrderState.RECONCILING && validatedCustomerName
            ? { customerName: validatedCustomerName }
            : {}),
        });
        state = next;
      }
    } catch (err: any) {
      const reason = `TRANSITION_FAILED: ${err?.message || err}`;
      this.logger.error(`[EMIT] ${order.orderNumber}: ${reason}`);
      return { ...base, outcome: 'ABORTED', error: reason };
    }

    // ── Fase 3: POST único de documento.
    try {
      const emission = await this.erp.emitSalesDocument(payload);

      // ── Fase 4: COMPLETED exige bsaleDocumentId (precondición de la máquina).
      const completed = this.stateMachine.transition(
        OrderState.RECONCILING,
        OrderState.COMPLETED,
        { bsaleDocumentId: emission.documentId },
      );
      const bsaleSerialNumber =
        typeof emission.serialNumber === 'string' && emission.serialNumber.trim()
          ? emission.serialNumber.trim()
          : null;

      await this.repo.saveState(order.id, completed, {
        bsaleDocumentId: emission.documentId,
        ...(bsaleSerialNumber ? { bsaleSerialNumber } : {}),
        ...(validatedCustomerName ? { customerName: validatedCustomerName } : {}),
        errorCode: null,
        reviewContext: null, // emisión exitosa: se limpia la bandeja de revisión
      });

      await this.audit.write({
        userId: ctx.userId,
        actorRole: ctx.actorRole,
        actionCode: 'SALE_DOCUMENT_EMITTED',
        targetRef: order.id,
        payloadDiff: {
          orderNumber: order.orderNumber,
          salesId: order.salesId,
          bsaleDocumentId: emission.documentId,
          ...(bsaleSerialNumber ? { bsaleSerialNumber } : {}),
          documentTypeId: order.documentTypeId,
          totalAmountPen: payload.totalAmountPen,
          lines: payload.details.length,
        },
        ipAddress: ctx.ipAddress,
      });
      this.logger.log(
        `[EMIT] ✓ ${order.orderNumber} emitida en BSale (documento ${emission.documentId}${
          bsaleSerialNumber ? ` · ${bsaleSerialNumber}` : ''
        }, S/ ${payload.totalAmountPen})`,
      );

      // ── Fase 5: las observaciones del pedido viajaron DENTRO del comment de
      //    la emisión (campo `comment` de `details`, RES-CLI-002). Es el único
      //    instante escribible: el documento emitido queda bloqueado en la
      //    instancia (400 «The requested document is not editable», verificado
      //    en vivo), por lo que NO se reintenta escribir el documento después
      //    del POST. Las observaciones que lleguen DESPUÉS de emitir las espeja
      //    OrderObservationsService al `note` del cliente (T24).
      if (payload.comment) {
        this.logger.log(
          `[EMIT][ESPEJO] ${order.orderNumber}: observaciones incluidas en el comment de emisión.`,
        );
      }

      if (officeStockMap !== null) {
        for (const d of payload.details) {
          if (d.variantId === 453 || d.variantId === 454) continue;
          const prev = officeStockMap.get(d.variantId) ?? 0;
          officeStockMap.set(d.variantId, Math.max(0, prev - d.quantity));
        }
      }

      return {
        ...base,
        outcome: 'EMITTED',
        bsaleDocumentId: emission.documentId,
        ...(bsaleSerialNumber ? { bsaleSerialNumber } : {}),
      };
    } catch (err: any) {
      return this.handleEmissionFailure(order, state, err, ctx);
    }
  }

  /**
   * HU-007 CA-5 — ¿el pedido está retenido por contracargo? (lectura fresca
   * en cada emisión). Fail-closed: si la verificación falla NO se emite.
   * Un repo sin el método (pruebas antiguas) no tiene columna: se omite el
   * guard sin romper esos escenarios.
   */
  private async isFraudHeld(order: EmissionOrder): Promise<boolean> {
    if (typeof this.repo.isFraudHeld !== 'function') return false;
    try {
      return (await this.repo.isFraudHeld(order.id)) === true;
    } catch (err: any) {
      this.logger.warn(
        `[EMIT] ${order.orderNumber}: no se pudo verificar la retención por contracargo (${String(
          err?.message || err,
        )}); se omite la emisión (fail-closed).`,
      );
      return true;
    }
  }

  private async handleEmissionFailure(
    order: EmissionOrder,
    state: OrderState,
    err: any,
    ctx: EmissionActorContext,
  ): Promise<EmissionOutcome> {
    const base = { orderId: order.id, orderNumber: order.orderNumber };
    const kind = classifyEmitFailure(err);
    const errorCode = errorCodeOf(err);
    const message = String(err?.message || err);

    if (kind === 'SCOPE') {
      // Nada se escribió: deriva a bandeja humana.
      await this.transitionOrderToReview(order, state, errorCode, err, ctx);
      return { ...base, outcome: 'REVIEW_REQUIRED', error: message };
    }

    if (kind === 'REJECTED' && isAuthRejection(err)) {
      // BSale rechazó la petición sin procesarla → ausencia verificada → se
      // libera el lock y la orden vuelve a la cola (la corrida se aborta: si el
      // token caducó, ninguna orden siguiente va a funcionar).
      const released = this.stateMachine.transition(state, OrderState.VALIDATED, {
        absenceVerified: true,
      });
      await this.repo.saveState(order.id, released, { errorCode: 'EMISSION_REJECTED_READY_TO_RETRY' });
      await this.writeEmissionFailedAudit(order, errorCode, message, ctx);
      this.logger.error(
        `[EMIT] BSALE RECHAZÓ LA ESCRITURA (${message}) en ${order.orderNumber}. ` +
          'Orden liberada a VALIDATED y corrida abortada.',
      );
      return { ...base, outcome: 'ABORTED', error: message };
    }

    if (kind === 'REJECTED') {
      // Payload rechazado por BSale sin crear documento → revisión humana.
      await this.transitionOrderToReview(order, state, errorCode, err, ctx);
      return { ...base, outcome: 'REVIEW_REQUIRED', error: message };
    }

    // AMBIGUOUS: el POST pudo haber sido procesado. La orden queda conciliando
    // y solo la reconciliación (búsqueda por salesId) puede retomarla.
    await this.repo.saveState(order.id, OrderState.RECONCILING, {
      errorCode,
      reviewContext: this.failureReviewContext(order, errorCode, message),
    });
    await this.writeEmissionFailedAudit(order, errorCode, message, ctx);
    this.logger.error(
      `[EMIT] ✗ ${order.orderNumber}: emisión ambigua (${message}). Orden en RECONCILING para conciliación.`,
    );
    return { ...base, outcome: 'RECONCILING', error: message };
  }

  /** Transición legal (por tramos) hacia REVIEW_REQUIRED + auditoría del fallo. */
  private async transitionOrderToReview(
    order: EmissionOrder,
    from: OrderState,
    errorCode: string,
    err: any,
    ctx: EmissionActorContext,
  ): Promise<void> {
    const message = String(err?.message || err);
    const reviewContext = this.failureReviewContext(
      order,
      errorCode,
      message,
      err instanceof EmissionDataError ? err.metadata : undefined,
    );

    for (const target of pathToReviewRequired(from)) {
      const next = this.stateMachine.transition(from, target);
      const isFinal = target === OrderState.REVIEW_REQUIRED;
      await this.repo.saveState(order.id, next, {
        errorCode: isFinal ? errorCode : null,
        ...(isFinal ? { reviewContext } : {}),
      });
      from = next;
    }

    await this.writeEmissionFailedAudit(order, errorCode, message, ctx);
    this.logger.error(
      `[EMIT] ✗ ${order.orderNumber} → REVIEW_REQUIRED (${errorCode}): ${message}`,
    );
  }

  /** Contexto de revisión que conserva el contador de auto-reintentos. */
  private failureReviewContext(
    order: EmissionOrder,
    errorCode: string,
    error: string,
    extra?: Record<string, unknown>,
  ): Record<string, unknown> {
    return {
      source: 'SALE_EMISSION_FAILED',
      errorCode,
      error,
      ...(extra ?? {}),
      autoRetryAttempts: Number(order.reviewContext?.autoRetryAttempts ?? 0),
    };
  }

  /**
   * Auto-recuperación acotada (HU-004): órdenes en REVIEW_REQUIRED por un
   * fallo de emisión sistémico/config vuelven UNA vez a VALIDATED (máx. 3
   * intentos por orden, contador en reviewContext) para reintentar emisión.
   * La transición REVIEW_REQUIRED → VALIDATED es legal en la máquina de estados.
   */
  private async recoverRetryableReviews(ctx: EmissionActorContext): Promise<number> {
    // PAUSA (decisión del usuario 21/11): el auto-reintento automático está DESACTIVADO
    // por defecto (cron → EMISSION_AUTO_RETRY off). Motivo: reintentaba cada 5 min contra
    // una configuración/instancia BSale pendiente y llenaba la bandeja de errores.
    // Excepción: el disparo MANUAL (POST /api/sales/emit-pending, ctx.manual) es una
    // acción humana explícita y sí recupera los reintentables de una vez.
    if (!ctx.manual && !this.emitConfig?.isAutoRetryEnabled()) {
      return 0;
    }
    let recovered = 0;

    try {
      const reviewOrders = await this.repo.findReviewRequired();

      for (const order of reviewOrders) {
        if (!isRetryableEmissionError(order.errorCode)) continue;

        const attempts = Number(order.reviewContext?.autoRetryAttempts ?? 0);
        if (attempts >= MAX_AUTO_RETRY_ATTEMPTS) {
          this.logger.warn(
            `[EMIT] ${order.orderNumber}: tope de ${MAX_AUTO_RETRY_ATTEMPTS} auto-reintentos alcanzado (${order.errorCode}). Requiere intervención.`,
          );
          continue;
        }

        try {
          const next = this.stateMachine.transition(order.state, OrderState.VALIDATED);
          await this.repo.saveState(order.id, next, {
            errorCode: null,
            reviewContext: {
              ...(order.reviewContext ?? {}),
              source: 'SALE_EMISSION_FAILED',
              errorCode: order.errorCode,
              autoRetryAttempts: attempts + 1,
              lastAutoRetryAt: new Date().toISOString(),
            },
          });
          recovered++;
          this.logger.log(
            `[EMIT] ↻ ${order.orderNumber}: auto-recuperada a VALIDATED ` +
              `(intento ${attempts + 1}/${MAX_AUTO_RETRY_ATTEMPTS}) por ${order.errorCode}.`,
          );
        } catch (err: any) {
          this.logger.error(
            `[EMIT] ↻ ${order.orderNumber}: no se pudo recuperar (${err?.message || err}).`,
          );
        }
      }
    } catch (err: any) {
      this.logger.error(`[EMIT] Auto-recuperación falló: ${err?.message || err}`);
    }

    if (recovered > 0) {
      this.logger.log(
        `[EMIT] ↻ ${recovered} orden(es) devueltas a VALIDATED para reintentar emisión.`,
      );
    }
    void ctx;
    return recovered;
  }

  private async writeEmissionFailedAudit(
    order: EmissionOrder,
    errorCode: string,
    error: string,
    ctx: EmissionActorContext,
  ): Promise<void> {
    await this.audit.write({
      userId: ctx?.userId ?? null,
      actorRole: ctx?.actorRole || 'Sistema',
      actionCode: 'SALE_EMISSION_FAILED',
      targetRef: order.id,
      payloadDiff: {
        orderNumber: order.orderNumber,
        salesId: order.salesId,
        state: order.state,
        errorCode,
        error,
      },
      ipAddress: ctx?.ipAddress || '127.0.0.1',
    });
  }

  /**
   * T24 — Observaciones del pedido para el `comment` de CREACIÓN.
   * Mejor-esfuerzo por diseño: un fallo de lectura NUNCA bloquea ni tumba la
   * emisión confirmada (se emite sin comment y se deja constancia en el log).
   */
  private async readEmissionComment(order: EmissionOrder): Promise<string | undefined> {
    try {
      const observations = await this.repo.listObservations(order.id);
      if (!observations?.length) return undefined;
      return buildEmissionObservationComment(observations);
    } catch (err: any) {
      this.logger.error(
        `[EMIT] No se pudieron leer las observaciones de ${order.orderNumber} (${String(
          err?.message || err,
        )}): se emite sin comment.`,
      );
      return undefined;
    }
  }

  /**
   * §7.8 — Contacto REAL del pedido (teléfono · dirección · distrito) hacia
   * las columnas añadidas con SQL plano (customer_phone/customer_address/
   * customer_district), usando la MISMA fuente batch del listado
   * (`OrderDestinationSource.getDestinations` → Shopify Admin API).
   *
   * · Solo consulta pedidos emitibles que les falte algún campo.
   * · Solo llena lo vacío (COALESCE en la persistencia): nunca pisa un valor
   *   real guardado y una cadena vacía sigue siendo NULL.
   * · Fuente caída o sin datos → no se persiste NADA (cero datos fabricados)
   *   y la emisión continúa: el atributo correspondiente queda ausente.
   */
  private async fillMissingContacts(orders: EmissionOrder[]): Promise<void> {
    if (!this.contactSource) return;

    const missing = (value?: string | null) => !String(value ?? '').trim();
    const pending = orders.filter(
      (order) =>
        !order.bsaleDocumentId &&
        EMITTABLE_STATES.includes(order.state) &&
        (missing(order.customerPhone) ||
          missing(order.customerAddress) ||
          missing(order.customerDistrict)),
    );
    if (pending.length === 0) return;

    let destinations: Record<string, OrderDestination> = {};
    try {
      destinations =
        (await this.contactSource.getDestinations(pending.map((o) => o.orderNumber))) ?? {};
    } catch (err: any) {
      this.logger.warn(
        `[EMIT] Contacto real de Shopify no disponible (${String(
          err?.message || err,
        )}); se emite sin dynamicAttributes de contacto.`,
      );
      return;
    }

    for (const order of pending) {
      const dest = destinations[order.orderNumber] ?? {};
      const source = {
        phone: String(dest.phone ?? '').trim() || null,
        address: String(dest.address ?? '').trim() || null,
        district: String(dest.city ?? '').trim() || null,
      };
      if (!source.phone && !source.address && !source.district) continue; // sin datos reales

      const next = {
        customerPhone: String(order.customerPhone ?? '').trim() || source.phone,
        customerAddress: String(order.customerAddress ?? '').trim() || source.address,
        customerDistrict: String(order.customerDistrict ?? '').trim() || source.district,
      };
      // Reflejo en memoria: la emisión de ESTA corrida usa lo recién llenado.
      order.customerPhone = next.customerPhone;
      order.customerAddress = next.customerAddress;
      order.customerDistrict = next.customerDistrict;

      try {
        await this.repo.saveContactFields(order.id, next);
      } catch (err: any) {
        // La persistencia es best-effort: el payload de esta corrida ya tiene
        // los valores reales aunque el journal no se actualice.
        this.logger.warn(
          `[EMIT] Contacto de ${order.orderNumber} no persistido (${String(
            err?.message || err,
          )}); el atributo viaja igual en esta emisión.`,
        );
      }
    }
  }

  /**
   * Construye el payload canónico SIN tocar BSale:
   * - resuelve las variantes por SKU en la capa de mapeo (refresco de
   *   catálogo + reintento único si falta; nunca inventa ids),
   * - calcula cada línea con TaxAndRoundingCalculator (matemática del script),
   * - agrega el flete 453/454 —descubierto por nombre de producto cuando es
   *   posible— cuando el total de Shopify lo incluye,
   * - fechas emissionDate/recordDate exactas de paidAt (shopify_sale.py),
   * - exige que el total emitible sea EXACTAMENTE el total cobrado.
   */
  private async buildPayload(
    order: EmissionOrder,
    profile: BsaleEmissionProfile,
    officeStockMap: Map<number, number> | null = null,
  ): Promise<{
    documentTypeId: number;
    details: BsaleSalesDocumentInput['details'];
    computed: ComputedLineValue[];
    totalAmountPen: number;
    emissionDate: number;
    paymentRecordDate: number;
  }> {
    if (
      order.documentTypeId !== BsaleDocumentType.RECOJO_LIMA_NORTE &&
      order.documentTypeId !== BsaleDocumentType.ENVIO
    ) {
      throw new EmissionDataError(
        'DOCUMENT_TYPE_INVALID',
        `Tipo de documento ${order.documentTypeId} fuera del alcance FUSE (49/50).`,
      );
    }
    // Clasificación FUSE → id real descubierto en la instancia
    const documentTypeId =
      order.documentTypeId === BsaleDocumentType.RECOJO_LIMA_NORTE
        ? profile.docTypeRecojo
        : profile.docTypeEnvio;
    if (!order.lines?.length) {
      throw new EmissionDataError('ORDER_WITHOUT_LINES', 'El pedido no tiene líneas para emitir.');
    }

    // Fechas del script: emissionDate (medianoche UTC de paid_at en Lima) y
    // recordDate = paid_at en unix. Nunca "ahora".
    const emissionDate = emissionTimestampFromPaidAt(order.paidAt);
    const paymentRecordDate = Math.floor(new Date(order.paidAt).getTime() / 1000);

    const shopifyVariantIds = Array.from(new Set(order.lines.map((l) => l.shopifyVariantId)));
    let mapping = await this.repo.resolveBsaleVariantIds(shopifyVariantIds);

    // Resolución por SKU a través de la capa de mapeo: si algo falta, se
    // refresca el catálogo desde la instancia configurada y se reintenta UNA
    // vez; si sigue faltando → revisión honesta (nunca se inventa un id).
    const unresolved = (line: EmissionLine) =>
      !line.isShippingService && !(Number(mapping?.[line.shopifyVariantId]) > 0);
    if (order.lines.some(unresolved) && this.catalogDiscovery) {
      try {
        await this.catalogDiscovery.refreshVariantMappings();
        mapping = await this.repo.resolveBsaleVariantIds(shopifyVariantIds);
      } catch (err: any) {
        this.logger.warn(
          `[EMIT] Refresco de catálogo falló (${String(err?.message || err)}); ` +
            'se resuelve con el mapeo vigente.',
        );
      }
    }

    const details: BsaleSalesDocumentInput['details'] = [];
    const computed: ComputedLineValue[] = [];
    const resolvedLines: Array<{
      lineId: string;
      shopifyVariantId: string;
      bsaleVariantId: number;
      quantity: number;
    }> = [];
    let totalCents = 0;

    for (const line of order.lines) {
      // Línea sintética de flete: no es producto (sin mapping usable) y su
      // monto ya viene en grossTotalPen; el flete se agrega una sola vez
      // desde shippingServiceVariantId (abajo), no desde el journal.
      if (line.isShippingService) continue;
      const bsaleVariantId =
        Number(mapping?.[line.shopifyVariantId]) > 0
          ? Number(mapping[line.shopifyVariantId])
          : Number(line.bsaleVariantId) || 0;
      if (!bsaleVariantId) {
        throw new EmissionDataError(
          'VARIANT_MAPPING_MISSING',
          `Sin equivalencia usable en variant_mappings para la variante Shopify ${line.shopifyVariantId} ` +
            '(refresco de catálogo ejecutado; la instancia no ofrece un mapeo por SKU).',
        );
      }

      resolvedLines.push({
        lineId: line.id,
        shopifyVariantId: line.shopifyVariantId,
        bsaleVariantId,
        quantity: Number(line.quantity),
      });

      const amounts = this.calculator.calculateLineAmounts({
        unitPrice: String(line.shopifyUnitPricePen),
        quantity: Number(line.quantity),
        allocatedDiscount: String(line.allocatedDiscountPen ?? 0),
      });

      details.push({
        variantId: bsaleVariantId,
        quantity: Number(line.quantity),
        netUnitValue: amounts.netUnitValue,
        discount: amounts.discountPercent,
        taxId: profile.taxId,
      });
      computed.push({
        lineId: line.id,
        netUnitValue: amounts.netUnitValue,
        discountPercent: amounts.discountPercent,
      });
      totalCents += Math.round(amounts.finalTotalPen * 100);
    }

    // Freno de stock en BSale (a menos que un operador haya aprobado explícitamente
    // la emisión tras confirmar stock físico desde /sales/review).
    const stockOverrideApproved = order.reviewContext?.stockOverrideApproved === true;
    if (officeStockMap !== null && !stockOverrideApproved) {
      const requiredByVariant = new Map<number, number>();
      for (const rl of resolvedLines) {
        if (rl.bsaleVariantId === 453 || rl.bsaleVariantId === 454) continue;
        requiredByVariant.set(
          rl.bsaleVariantId,
          (requiredByVariant.get(rl.bsaleVariantId) ?? 0) + rl.quantity,
        );
      }
      const shortages = resolvedLines
        .filter((rl) => rl.bsaleVariantId !== 453 && rl.bsaleVariantId !== 454)
        .filter((rl) => {
          const available = officeStockMap.get(rl.bsaleVariantId) ?? 0;
          const required = requiredByVariant.get(rl.bsaleVariantId) ?? rl.quantity;
          return available < required;
        })
        .map((rl) => ({
          lineId: rl.lineId,
          shopifyVariantId: rl.shopifyVariantId,
          bsaleVariantId: rl.bsaleVariantId,
          requiredQty: rl.quantity,
          bsaleAvailable: officeStockMap.get(rl.bsaleVariantId) ?? 0,
        }));

      if (shortages.length > 0) {
        const detail = shortages
          .map(
            (s) =>
              `variante BSale ${s.bsaleVariantId} (pedido ${s.requiredQty}, disponible ${s.bsaleAvailable})`,
          )
          .join('; ');
        throw new EmissionDataError(
          'INSUFFICIENT_BSALE_STOCK',
          `Stock insuficiente en BSale (oficina ${profile.officeId}): ${detail}. Resuelve en /sales/review (confirmar físico, cambiar talla o cancelar).`,
          { shortages, officeId: profile.officeId },
        );
      }
    }

    // Flete: el total de Shopify ya lo incluye, las líneas del journal no.
    const grossTotalCents = Math.round(Number(order.grossTotalPen) * 100);
    const freightCents = grossTotalCents - totalCents;
    if (order.documentTypeId === BsaleDocumentType.ENVIO && freightCents > 0) {
      const shipVariantId = await this.resolveShippingVariant(order);
      const freightAmounts = this.calculator.calculateLineAmounts({
        unitPrice: (freightCents / 100).toFixed(2),
        quantity: 1,
        allocatedDiscount: 0,
      });
      details.push({
        variantId: shipVariantId,
        quantity: 1,
        netUnitValue: freightAmounts.netUnitValue,
        discount: freightAmounts.discountPercent,
        taxId: profile.taxId,
      });
      totalCents += Math.round(freightAmounts.finalTotalPen * 100);
    }

    // Invariante de exactitud: el documento debe representar el total cobrado.
    // Los descuentos de checkout no están repartidos en order_lines
    // (allocatedDiscountPen = 0): en ese caso NO se crea ni se compensa nada.
    if (totalCents !== grossTotalCents) {
      throw new EmissionDataError(
        'ORDER_TOTAL_NOT_REPRESENTABLE',
        `El total emitible S/ ${(totalCents / 100).toFixed(2)} no representa el total cobrado por Shopify ` +
          `S/ ${(grossTotalCents / 100).toFixed(2)} (los descuentos de checkout no están repartidos en order_lines).`,
      );
    }

    return {
      documentTypeId,
      details,
      computed,
      totalAmountPen: totalCents / 100,
      emissionDate,
      paymentRecordDate,
    };
  }

  /**
   * Variante de flete: descubierta por NOMBRE de producto en la instancia
   * (shopify_sale.py valida "ENVIO LIMA"/"ENVIO PROVINCIA", stockControl 0);
   * si la instancia no lo tiene de forma unívoca se cae al id configurado en
   * el pedido (453/454) y si no existe ninguno → error honesto sin POST.
   */
  private async resolveShippingVariant(order: EmissionOrder): Promise<number> {
    const stored = Number(order.shippingServiceVariantId);
    if (!stored) {
      throw new EmissionDataError(
        'SHIPPING_VARIANT_MISSING',
        'El pedido es Tipo 50 pero no tiene variante de servicio de flete configurada.',
      );
    }
    if (this.catalogDiscovery) {
      try {
        const kind = stored === ShippingServiceVariant.PROVINCIA ? 'PROVINCIA' : 'LIMA';
        const discovered = await this.catalogDiscovery.resolveShippingServiceVariant(kind);
        if (discovered) return discovered;
      } catch (err: any) {
        this.logger.warn(
          `[EMIT] No se pudo descubrir el flete ${stored === ShippingServiceVariant.PROVINCIA ? 'PROVINCIA' : 'LIMA'} ` +
            `(${String(err?.message || err)}); se usa el id del pedido.`,
        );
      }
    }
    return stored;
  }
}
