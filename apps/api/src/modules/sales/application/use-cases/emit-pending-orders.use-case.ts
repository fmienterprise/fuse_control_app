import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  OrderState,
  CustomerDocumentType,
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
import {
  SALES_CATALOG_DISCOVERY_PORT,
  CatalogDiscoveryPort,
} from '../ports/catalog-discovery.port';
import {
  OrderDestinationSource,
  ORDER_DESTINATION_SOURCE,
} from '../../../shipping/flow-actions/emission-details.provider';
import { AUDIT_LOG_PORT, IAuditLogPort } from '../ports/audit-log.port';
import { OrderIngestionStateMachine } from '../../domain/order-ingestion-state-machine';
import { TaxAndRoundingCalculator } from '../../domain/tax-and-rounding-calculator';
import { DualWriteOrdersService } from '../dual-write-orders.service';

import {
  EMISSION_JOURNAL_REPO,
  EmissionActorContext,
  EmissionDataError,
  EmissionOrder,
  EmissionOutcome,
  EmissionRunResult,
  EMITTABLE_STATES,
  IEmissionJournalRepository,
  classifyEmitFailure,
  errorCodeOf,
  isAuthRejection,
  isSystemicError,
  pathToReviewRequired,
  pathToWriteLock,
} from './emit-pending-orders.contracts';
import {
  EmissionPayloadBuilder,
  buildBsaleDynamicAttributes,
} from './emit-pending-orders.payload';
import { recoverRetryableReviews } from './emit-pending-orders.review-recovery';

// Re-export byte-compatible: ningún consumidor cambia su import (G-06).
export {
  ComputedLineValue, EMISSION_JOURNAL_REPO, EmissionActorContext, EmissionDataError,
  EmissionLine, EmissionOrder, EmissionOutcome, EmissionOutcomeKind, EmissionRunResult,
  IEmissionJournalRepository,
} from './emit-pending-orders.contracts';
export {
  buildBsaleDynamicAttributes,
  buildEmissionObservationComment,
} from './emit-pending-orders.payload';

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
  private readonly payloadBuilder: EmissionPayloadBuilder;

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
    /**
     * Fase 2 (T4) — espejo orders/order_shipments. Opcional al final para no
     * romper las construcciones manuales legadas (specs que no lo pasan).
     */
    @Optional()
    private readonly dualWrite?: DualWriteOrdersService,
  ) {
    this.payloadBuilder = new EmissionPayloadBuilder(
      this.calculator,
      this.repo,
      this.logger,
      this.catalogDiscovery,
      this.contactSource,
    );
  }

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
    const recovered = await recoverRetryableReviews(
      {
        repo: this.repo,
        stateMachine: this.stateMachine,
        emitConfig: this.emitConfig,
        logger: this.logger,
      },
      ctx,
    );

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
    await this.payloadBuilder.fillMissingContacts(orders);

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
      // Fase 2 (T4) — dual-write: tras TODAS las escrituras de esta orden
      // (contactos §7.8 + transiciones de estado) se espeja el legado.
      await this.dualWrite?.syncOrder(order.id);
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
      const build = await this.payloadBuilder.buildPayload(order, profile, officeStockMap);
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
      const comment = await this.payloadBuilder.readEmissionComment(order);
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
}
