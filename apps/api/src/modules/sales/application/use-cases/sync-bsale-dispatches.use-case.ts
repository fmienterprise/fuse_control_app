import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  DISPATCH_SYNC_PORT,
  DispatchSyncPort,
} from '../ports/dispatch-sync.port';
import {
  BsaleShippingReader,
  BsaleShippingRecord,
} from '../../../../shared/adapters/bsale/bsale-shipping.reader';
import { ERP_PORT, IErpPort } from '../../../../shared/ports/erp.port';

import { DispatchRecoverySync } from './sync-bsale-dispatches.recovery';
import { writeTypedState, TypedWriteDb } from '../dual-write-orders.service';
import {
  BSALE_DISPATCH_SYNC_COMPLETED,
  BSALE_DISPATCH_SYNC_REVIEW,
  CREATED_ACTION,
  FINAL_FLOWS,
  OFFICE_ID,
  SyncBsaleDispatchesResult,
  findCompletionRelation,
  identityOf,
  isPartialQuantity,
  isVoidedOrCancelled,
  nameAndAmountMatch,
  nameKey,
  physicalMultiset,
  positiveId,
  sameMultiset,
  targetFlowFor,
} from './sync-bsale-dispatches.rules';

// Re-export byte-compatible: ningún consumidor cambia su import (G-06).
export {
  BSALE_DISPATCH_SYNC_COMPLETED,
  BSALE_DISPATCH_SYNC_REVIEW,
  SyncBsaleDispatchesResult,
} from './sync-bsale-dispatches.rules';
interface AuditedRelation {
  targetRef: string;
  shippingId?: number;
  guideId?: number;
  bsaleDocumentId?: number;
}

/** Cron-safe reverse sync of active BSale dispatches into the local operational flow. */
@Injectable()
export class SyncBsaleDispatchesUseCase {
  private readonly logger = new Logger(SyncBsaleDispatchesUseCase.name);
  private readonly recovery: DispatchRecoverySync;

  constructor(
    @Inject(DISPATCH_SYNC_PORT) private readonly store: DispatchSyncPort,
    private readonly reader: BsaleShippingReader,
    @Optional() @Inject(ERP_PORT) private readonly erp?: IErpPort | null,
  ) {
    this.recovery = new DispatchRecoverySync(
      this.store,
      this.reader,
      this.erp,
      this.logger,
    );
  }

  async execute(): Promise<SyncBsaleDispatchesResult> {
    const result: SyncBsaleDispatchesResult = {
      fuseRelations: 0,
      externalShippings: 0,
      closed: 0,
      reviews: 0,
      skipped: 0,
      errors: 0,
      retried: 0,
      recovered: 0,
    };
    const handledShippingIds = new Set<number>();
    const handledGuideIds = new Set<number>();

    // Antes que cualquier cierre o backfill heurístico: relacionar el DC01 que
    // ya existe en BSale con pedidos que quedaron DISPATCHED sin serial.
    await this.recovery.recoverDispatchSerialsFromAudit(result);

    // Run before any new closure so this backfill only touches orders that were
    // already final when the cycle started, never orders closed by this cycle.
    let previousShippings: BsaleShippingRecord[] = [];
    try {
      previousShippings = await this.reader.listRecentActive({
        officeId: OFFICE_ID,
        limit: 50,
        maxPages: 2,
      });
      await this.recovery.backfillGuidesForFinalOrders(previousShippings);
    } catch {
      result.errors += 1;
    }

    let relations: AuditedRelation[] = [];
    try {
      const audits = await this.store.auditLog.findMany({
        where: { actionCode: CREATED_ACTION },
        orderBy: { createdAt: 'desc' },
        take: 500,
      });
      const grouped = new Map<string, AuditedRelation[]>();
      for (const audit of audits) {
        const payload = audit.payloadDiff as any;
        const shippingId = positiveId(payload?.shippingId);
        const guideId = positiveId(payload?.guideId);
        const targetRef = String(audit.targetRef ?? '').trim();
        if (!targetRef || (!shippingId && !guideId)) continue;
        const relation: AuditedRelation = {
          targetRef,
          shippingId,
          guideId,
          bsaleDocumentId: positiveId(payload?.bsaleDocumentId),
        };
        const key = shippingId ? `shipping:${shippingId}` : `guide:${guideId}`;
        grouped.set(key, [...(grouped.get(key) ?? []), relation]);
      }

      for (const [key, group] of grouped) {
        const uniqueRelations = Array.from(
          new Map(group.map((relation) => [relation.targetRef, relation])).values(),
        );
        const sample = uniqueRelations[0];
        if (sample.shippingId) handledShippingIds.add(sample.shippingId);
        if (sample.guideId) handledGuideIds.add(sample.guideId);
        if (uniqueRelations.length !== 1) {
          const shipping = this.reviewShipping(sample.shippingId, sample.guideId);
          await this.recordReview(
            shipping,
            'AMBIGUOUS_FUSE_RELATION',
            uniqueRelations.map((relation) => relation.targetRef),
          );
          result.reviews += 1;
          result.skipped += 1;
          continue;
        }
        relations.push(sample);
      }
    } catch {
      // Without the audited relations, external matching could misclassify FUSE dispatches.
      result.errors += 1;
      return result;
    }

    result.fuseRelations = relations.length;
    for (const relation of relations) {
      try {
        const outcome = await this.processFuseRelation(relation);
        if (outcome === 'closed') result.closed += 1;
        else if (outcome === 'review') result.reviews += 1;
        else result.skipped += 1;
      } catch {
        result.errors += 1;
      }
    }

    const externalShippings = previousShippings;
    result.externalShippings = externalShippings.length;
    let candidatesPromise: Promise<any[]> | null = null;
    const loadCandidates = () => {
      candidatesPromise ??= this.loadExternalCandidates();
      return candidatesPromise;
    };

    for (const shipping of externalShippings) {
      if (handledShippingIds.has(shipping.id) || (shipping.guideId && handledGuideIds.has(shipping.guideId))) {
        result.skipped += 1;
        continue;
      }
      try {
        const outcome = await this.processExternalShipping(shipping, loadCandidates);
        if (outcome === 'closed') result.closed += 1;
        else if (outcome === 'review') result.reviews += 1;
        else result.skipped += 1;
      } catch {
        result.errors += 1;
      }
    }

    await this.recovery.retryPendingBsaleDispatches(result);

    return result;
  }

  private reviewShipping(shippingId?: number, guideId?: number): BsaleShippingRecord {
    return {
      id: shippingId ?? 0,
      guideId: guideId ?? null,
      guideNumber: null,
      officeId: OFFICE_ID,
      state: 0,
      shippingDate: null,
      clientId: null,
      clientCode: null,
      recipient: null,
      guideTotalAmount: null,
      guideSerial: null,
      details: [],
    };
  }

  private async processFuseRelation(
    relation: AuditedRelation,
  ): Promise<'closed' | 'review' | 'skipped'> {
    const order = await this.store.orderJournal.findUnique({
      where: { id: relation.targetRef },
      include: { lines: true },
    });
    if (!order || !targetFlowFor(order) || isVoidedOrCancelled(order)) return 'skipped';
    if (
      relation.bsaleDocumentId &&
      Number(order.bsaleDocumentId) !== Number(relation.bsaleDocumentId)
    ) {
      return 'skipped';
    }
    const expectedBsaleDocumentId = positiveId(
      relation.bsaleDocumentId ?? order.bsaleDocumentId,
    );
    const flow = await this.loadFlowStates([order.id]).then((flows) => flows.get(order.id));
    if (flow && FINAL_FLOWS.has(flow)) return 'skipped';

    const shipping = await this.reader.readByRelation({
      shippingId: relation.shippingId,
      guideId: relation.guideId,
    });
    if (!shipping || shipping.state !== 0) return 'skipped';
    if (shipping.officeId !== null && shipping.officeId !== OFFICE_ID) return 'skipped';
    if (relation.shippingId && shipping.id !== relation.shippingId) return 'skipped';
    if (relation.guideId && shipping.guideId !== relation.guideId) return 'skipped';

    // An exact FUSE relation is sufficient only when expanded details do not
    // prove a different/partial physical dispatch. Empty legacy expansions
    // remain supported; known partial quantities always fail closed.
    if (shipping.details.length > 0) {
      const dispatched = physicalMultiset(shipping.details);
      const required = physicalMultiset(order.lines);
      if (!sameMultiset(dispatched, required)) {
        if (isPartialQuantity(dispatched, required)) {
          await this.recordReview(shipping, 'PARTIAL_QUANTITY_DISPATCH', [order.id]);
        } else {
          await this.recordReview(shipping, 'NO_MATCH', []);
        }
        return 'review';
      }
    }

    const closed = await this.closeOrder(
      order,
      shipping,
      'FUSE_AUDIT',
      relation.shippingId ? 'SHIPPING_ID' : 'GUIDE_ID',
      expectedBsaleDocumentId,
    );
    return closed ? 'closed' : 'skipped';
  }

  private async processExternalShipping(
    shipping: BsaleShippingRecord,
    loadCandidates: () => Promise<any[]>,
  ): Promise<'closed' | 'review' | 'skipped'> {
    if (shipping.state !== 0 || shipping.officeId !== OFFICE_ID) return 'skipped';
    if (await findCompletionRelation(shipping, this.store)) return 'skipped';

    const clientIdentity = identityOf(shipping.clientCode);
    const hasFallbackIdentity =
      !shipping.clientId &&
      !String(shipping.clientCode ?? '').trim() &&
      Boolean(nameKey(shipping.recipient)) &&
      shipping.guideTotalAmount !== null;
    const shippingTime = shipping.shippingDate?.getTime() ?? Number.NaN;
    if (
      (!clientIdentity && !hasFallbackIdentity) ||
      !Number.isFinite(shippingTime) ||
      shippingTime > Date.now() + 5 * 60 * 1000
    ) {
      await this.recordReview(shipping, 'NO_MATCH', []);
      return 'review';
    }

    const candidates = (await loadCandidates()).filter((order) => {
      if (order.__syncClosed || isVoidedOrCancelled(order)) return false;
      const saleTime = new Date(order.paidAt).getTime();
      const sameClient = clientIdentity
        ? identityOf(order.customerDniRuc) === clientIdentity
        : nameAndAmountMatch(order, shipping);
      return (
        sameClient &&
        Number.isFinite(saleTime) &&
        saleTime <= shippingTime
      );
    });
    const complete = candidates.filter((order) =>
      sameMultiset(physicalMultiset(shipping.details), physicalMultiset(order.lines)),
    );

    if (complete.length === 1) {
      const closed = await this.closeOrder(
        complete[0],
        shipping,
        'BSALE_EXTERNAL',
        'UNIQUE_COMPLETE_MATCH',
        positiveId(complete[0].bsaleDocumentId),
      );
      if (closed) {
        complete[0].__syncClosed = true;
        return 'closed';
      }
      return 'skipped';
    }
    if (complete.length > 1) {
      await this.recordReview(
        shipping,
        'AMBIGUOUS_MATCH',
        complete.map((order) => order.id),
      );
      return 'review';
    }

    const partial = candidates.filter((order) =>
      isPartialQuantity(physicalMultiset(shipping.details), physicalMultiset(order.lines)),
    );
    if (partial.length > 0) {
      await this.recordReview(
        shipping,
        'PARTIAL_QUANTITY_DISPATCH',
        partial.map((order) => order.id),
      );
    } else {
      await this.recordReview(shipping, 'NO_MATCH', []);
    }
    return 'review';
  }

  private async loadExternalCandidates(): Promise<any[]> {
    const orders = await this.store.orderJournal.findMany({
      where: {
        documentTypeId: { in: [45, 49, 50, 51] },
        bsaleDocumentId: { not: null },
        state: { not: 'FAILED' },
        errorCode: { not: 'BSALE_VOIDED' },
      },
      include: { lines: true },
    });
    const eligible = orders.filter(
      (order) => positiveId(order.bsaleDocumentId) && !isVoidedOrCancelled(order),
    );
    const flows = await this.loadFlowStates(eligible.map((order) => order.id));
    return eligible.filter((order) => {
      const flow = flows.get(order.id);
      return !flow || !FINAL_FLOWS.has(flow);
    });
  }

  private async loadFlowStates(orderIds: string[]): Promise<Map<string, string | null>> {
    if (orderIds.length === 0) return new Map();
    // Fase 3 (T5/S2): el estado de flujo vive en `order_shipments.flowState`
    // (modelo tipado); el puente con los ids legados es por `salesId`.
    const journals = await this.store.orderJournal.findMany({
      where: { id: { in: orderIds } },
      select: { id: true, salesId: true },
    });
    const salesIds = (journals ?? [])
      .map((row: any) => row?.salesId)
      .filter((salesId: any) => Boolean(salesId));
    const typedRows =
      salesIds.length > 0
        ? await this.store.order.findMany({
            where: { salesId: { in: salesIds } },
            select: { salesId: true, shipment: { select: { flowState: true } } },
          })
        : [];
    const flowBySalesId = new Map<string, string | null>(
      (typedRows ?? []).map((row: any) => [
        String(row?.salesId),
        row?.shipment?.flowState ?? null,
      ]),
    );
    return new Map(
      (journals ?? []).map((row: any) => [
        String(row.id),
        flowBySalesId.get(String(row.salesId)) ?? null,
      ]),
    );
  }

  private async closeOrder(
    order: any,
    shipping: BsaleShippingRecord,
    source: 'FUSE_AUDIT' | 'BSALE_EXTERNAL',
    matchedBy: 'SHIPPING_ID' | 'GUIDE_ID' | 'UNIQUE_COMPLETE_MATCH',
    expectedBsaleDocumentId?: number,
  ): Promise<boolean> {
    const initialFlow = targetFlowFor(order);
    if (!initialFlow || isVoidedOrCancelled(order)) return false;
    const expectedDocumentId = expectedBsaleDocumentId ?? null;
    const guideSerial = String(shipping.guideSerial ?? shipping.guideNumber ?? '').trim() || null;

    const closed = await this.store.transaction(
      async (tx) => {
        if (source === 'BSALE_EXTERNAL' && (await findCompletionRelation(shipping, tx))) {
          return false;
        }
        // Fase 4/contract §4.2: el CAS del UPDATE legado retirado (sus
        // predicados mezclaban keep-list y columnas dropeadas, inexistentes
        // en un esquema post-DROP) se evalúa sobre las DOS caras: keep-list
        // (`state`/`errorCode`/`bsaleDocumentId`) y estado de flujo tipado.
        const identity = (await tx.orderJournal.findUnique({
          where: { id: order.id },
          select: { state: true, errorCode: true, bsaleDocumentId: true },
        } as any)) as any;
        if (!identity) return false;
        if (
          expectedDocumentId !== null &&
          Number(identity.bsaleDocumentId) !== expectedDocumentId
        ) {
          return false;
        }
        if (String(identity.errorCode ?? '') === 'BSALE_VOIDED') return false;
        if (
          ['FAILED', 'ANULADO', 'CANCELED', 'CANCELLED', 'CANCELLED_NO_STOCK'].includes(
            String(identity.state ?? ''),
          )
        ) {
          return false;
        }
        const typedState = await tx.order.findUnique({
          where: { salesId: order.salesId },
          select: {
            shipment: {
              select: {
                flowState: true,
                guideNumber: true,
                dispatchSerial: true,
                deliveryMode: true,
              },
            },
          },
        });
        const shipment = typedState?.shipment ?? null;
        const currentFlow = String(shipment?.flowState ?? '');
        if (currentFlow === 'DISPATCHED' || currentFlow === 'DELIVERED_STORE') return false;
        let nextFlow = initialFlow;
        if (
          order?.delivery_mode === undefined &&
          order?.deliveryMode === undefined &&
          shipment?.deliveryMode
        ) {
          // Fase 3: delivery_mode vive en `order_shipments` (tipado); esta
          // lectura ocurre ANTES de la escritura del propio tx.
          nextFlow = targetFlowFor({ ...order, delivery_mode: shipment.deliveryMode }) ?? initialFlow;
        }
        const existingGuide = String(shipment?.guideNumber ?? '').trim();
        const existingSerial = String(shipment?.dispatchSerial ?? '').trim();
        // Escritura 100% tipada (§4.2): COALESCE(NULLIF(…)) sobre la fila
        // TIPADA viva (misma semántica que producía el SQL sobre el legado).
        await writeTypedState(tx as unknown as TypedWriteDb, order.id, {
          groups: ['flowState', 'guide', 'dispatch'],
          values: {
            flowState: nextFlow,
            guideNumber: existingGuide || guideSerial,
            dispatchSerial: existingSerial || guideSerial,
            dispatchRetry: false,
          },
        });

        await tx.auditLog.create({
          data: {
            userId: null,
            actorRole: 'Sistema',
            actionCode: BSALE_DISPATCH_SYNC_COMPLETED,
            targetRef: order.id,
            payloadDiff: {
              shippingId: shipping.id,
              guideId: shipping.guideId,
              guideNumber: shipping.guideNumber,
              bsaleDocumentId: expectedBsaleDocumentId ?? order.bsaleDocumentId ?? null,
              shippingFlowState: nextFlow,
              source,
              matchedBy,
              candidateIds: [order.id],
            },
            ipAddress: '127.0.0.1',
          },
        });
        await this.recovery.ensureObservation(
          tx,
          order.id,
          `Despacho BSale #${shipping.id} verificado por cron; flujo actualizado a ${nextFlow}.`,
        );
        return true;
      },
      { isolationLevel: 'Serializable' },
    );
    return closed;
  }

  private async recordReview(
    shipping: BsaleShippingRecord,
    reason: 'AMBIGUOUS_FUSE_RELATION' | 'AMBIGUOUS_MATCH' | 'PARTIAL_QUANTITY_DISPATCH' | 'NO_MATCH',
    candidateIds: string[],
  ): Promise<boolean> {
    const ids = Array.from(new Set(candidateIds)).sort();
    const targetRef = shipping.id > 0
      ? `BSALE-SHIPPING-${shipping.id}`
      : `BSALE-GUIDE-${shipping.guideId ?? 'UNKNOWN'}`;
    const lockKey = `${BSALE_DISPATCH_SYNC_REVIEW}:${targetRef}`;

    return this.store.transaction(async (tx) => {
      // One lock per review transaction, keyed consistently by action+shipping.
      // It serializes dedup across cron processes and is released at commit/rollback.
      await tx.executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
      const previous = await tx.auditLog.findMany({
        where: { actionCode: BSALE_DISPATCH_SYNC_REVIEW, targetRef },
        orderBy: { createdAt: 'desc' },
        take: 20,
      });
      const duplicate = previous.some((row) => {
        const payload = row.payloadDiff as any;
        return (
          payload?.reason === reason &&
          JSON.stringify(payload?.candidateIds ?? []) === JSON.stringify(ids)
        );
      });
      if (duplicate) return false;

      await tx.auditLog.create({
        data: {
          userId: null,
          actorRole: 'Sistema',
          actionCode: BSALE_DISPATCH_SYNC_REVIEW,
          targetRef,
          payloadDiff: {
            shippingId: shipping.id > 0 ? shipping.id : null,
            guideId: shipping.guideId,
            guideNumber: shipping.guideNumber,
            reason,
            candidateIds: ids,
            officeId: OFFICE_ID,
          },
          ipAddress: '127.0.0.1',
        },
      });

      if (ids.length > 0) {
        const text =
          reason === 'PARTIAL_QUANTITY_DISPATCH'
            ? `Despacho BSale parcial #${shipping.id}: requiere revisión; no se actualizó el flujo. Candidatos: ${ids.join(', ')}.`
            : `Despacho BSale #${shipping.id}: coincidencia no única; requiere revisión y no se actualizó el flujo. Candidatos: ${ids.join(', ')}.`;
        for (const orderId of ids) {
          await this.recovery.ensureObservation(tx, orderId, text);
        }
      }
      return true;
    });
  }
}
