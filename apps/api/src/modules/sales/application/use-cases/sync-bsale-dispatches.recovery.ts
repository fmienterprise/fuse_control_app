/**
 * Fases de recuperación de la sincronización de despachos BSale (S11/T21-T24)
 * — módulo extraído de `sync-bsale-dispatches.use-case.ts` (G-06): backfill
 * de guías DC01 en órdenes finales, recuperación de seriales desde auditoría
 * o documento, y reintento de creación de despacho (T22). Recibe sus
 * dependencias por constructor; el caso de uso delega aquí sin cambiar su
 * superficie pública.
 */
import { Logger, Optional } from '@nestjs/common';
import { DispatchSyncPort, emptySql, sql } from '../ports/dispatch-sync.port';
import {
  BsaleShippingReader,
  BsaleShippingRecord,
} from '../../../../shared/adapters/bsale/bsale-shipping.reader';
import { IErpPort } from '../../../../shared/ports/erp.port';
import { DualWriteOrdersService } from '../dual-write-orders.service';
import {
  BSALE_DISPATCH_SYNC_COMPLETED,
  CREATED_ACTION,
  FAILED_ACTION,
  OFFICE_ID,
  Store,
  SyncBsaleDispatchesResult,
  backfillMatchesOrder,
  findCompletionRelation,
  identityOf,
  nameKey,
  positiveId,
  physicalMultiset,
  recipientTokenMatches,
  sameMultiset,
} from './sync-bsale-dispatches.rules';

export class DispatchRecoverySync {
  constructor(
    private readonly store: DispatchSyncPort,
    private readonly reader: BsaleShippingReader,
    private readonly erp?: IErpPort | null,
    private readonly logger?: Logger,
    /** Fase 2 (T4) — espejo orders/order_shipments (opcional: tests legados sin él). */
    @Optional() private readonly dualWrite?: DualWriteOrdersService,
  ) {}

  /**
   * Orders already closed (DISPATCHED) before the cron could see their guide
   * keep an empty guide number. Link it when exactly one BSale dispatch matches
   * by client+items or recipient name + guide amount. Never changes the flow state.
   *
   * T21: También cubre orders DISPATCHED (doc 45/50) con guía pero SIN dispatch_serial
   * (caso #1744: despachado en FUSE, guía courier persistida, pero BSale dispatch falló).
   */
  async backfillGuidesForFinalOrders(shippings: BsaleShippingRecord[]): Promise<number> {
    // 1) Orders sin guía ni dispatch_serial (caso original)
    const ordersNoGuide: any[] = await this.store.queryRaw`
      SELECT id, "customerName", "customerDniRuc", "grossTotalPen", "bsaleDocumentId",
             COALESCE("shopifyCreatedAt", "paidAt") AS "saleAt"
        FROM orders_journal
       WHERE shipping_flow_state = 'DISPATCHED'
         AND (shipping_guide_number IS NULL OR shipping_guide_number = '')
         AND "bsaleDocumentId" IS NOT NULL
         AND COALESCE("errorCode", '') <> 'BSALE_VOIDED'
         AND state::text NOT IN ('FAILED', 'ANULADO', 'CANCELED', 'CANCELLED', 'CANCELLED_NO_STOCK')
    `;
    // 2) T21: Orders CON guía pero SIN dispatch_serial (despacho BSale falló)
    const ordersHasGuideNoSerial: any[] = await this.store.queryRaw`
      SELECT id, "customerName", "customerDniRuc", "grossTotalPen", "bsaleDocumentId",
             COALESCE("shopifyCreatedAt", "paidAt") AS "saleAt"
        FROM orders_journal
       WHERE shipping_flow_state = 'DISPATCHED'
         AND shipping_guide_number IS NOT NULL
         AND shipping_guide_number <> ''
         AND (shipping_dispatch_serial IS NULL OR shipping_dispatch_serial = '')
         AND "bsaleDocumentId" IS NOT NULL
         AND COALESCE("errorCode", '') <> 'BSALE_VOIDED'
         AND state::text NOT IN ('FAILED', 'ANULADO', 'CANCELED', 'CANCELLED', 'CANCELLED_NO_STOCK')
    `;
    const usable = shippings.filter(
      (shipping) => shipping.state === 0 && shipping.officeId === OFFICE_ID && shipping.guideSerial,
    );
    const taggedOrders = [
      ...ordersNoGuide.map((order) => ({ order, isNoGuide: true })),
      ...ordersHasGuideNoSerial.map((order) => ({ order, isNoGuide: false })),
    ];
    if (taggedOrders.length === 0 || usable.length === 0) return 0;

    const orderLinesById = new Map<string, any[]>();
    if (
      usable.some((s) => Boolean(identityOf(s.clientCode)) && s.details.length > 0) &&
      typeof this.store.orderJournal?.findMany === 'function'
    ) {
      const targetIds = taggedOrders.map((entry) => entry.order.id);
      const rows = await this.store.orderJournal.findMany({
        where: { id: { in: targetIds } },
        select: { id: true, lines: true },
      });
      for (const row of rows ?? []) {
        if (row?.id && Array.isArray((row as any).lines)) {
          orderLinesById.set(String(row.id), (row as any).lines);
        }
      }
    }

    const matches = new Map<
      string,
      Array<{ shipping: BsaleShippingRecord; matchedBy: 'CLIENT_AND_ITEMS' | 'RECIPIENT_AND_AMOUNT' }>
    >();
    for (const { order } of taggedOrders) {
      const saleTime = new Date(order.saleAt).getTime();
      const lines = orderLinesById.get(String(order.id)) ?? order.lines;
      const found: Array<{
        shipping: BsaleShippingRecord;
        matchedBy: 'CLIENT_AND_ITEMS' | 'RECIPIENT_AND_AMOUNT';
      }> = [];
      for (const shipping of usable) {
        const time = shipping.shippingDate?.getTime() ?? Number.NaN;
        if (!Number.isFinite(saleTime) || !Number.isFinite(time) || saleTime > time) continue;
        const match = backfillMatchesOrder(order, shipping, lines);
        if (match.matched) {
          found.push({ shipping, matchedBy: match.matchedBy });
        }
      }
      matches.set(order.id, found);
    }
    const claims = new Map<number, number>();
    for (const found of matches.values()) {
      for (const item of found) {
        claims.set(item.shipping.id, (claims.get(item.shipping.id) ?? 0) + 1);
      }
    }

    let linked = 0;
    for (const { order, isNoGuide } of taggedOrders) {
      const found = matches.get(order.id) ?? [];
      if (found.length !== 1 || (claims.get(found[0].shipping.id) ?? 0) !== 1) continue;
      const { shipping, matchedBy } = found[0];
      if (await findCompletionRelation(shipping, this.store)) continue;
      const guide = String(shipping.guideSerial);
      const done = await this.store.transaction(async (tx) => {
        const updated = await tx.executeRaw`
          UPDATE orders_journal
             SET ${isNoGuide ? sql`shipping_guide_number = ${guide},` : emptySql}
                 shipping_dispatch_serial = COALESCE(NULLIF(shipping_dispatch_serial, ''), ${guide}),
                 shipping_dispatch_retry = FALSE
           WHERE id = ${order.id}::uuid
            ${isNoGuide
              ? sql`AND (shipping_guide_number IS NULL OR shipping_guide_number = '')`
              : sql`AND shipping_guide_number IS NOT NULL AND shipping_guide_number <> '' AND (shipping_dispatch_serial IS NULL OR shipping_dispatch_serial = '')`}
            AND shipping_flow_state = 'DISPATCHED'
        `;
        if (updated !== 1) return false;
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
              guideSerial: guide,
              bsaleDocumentId: order.bsaleDocumentId,
              source: 'BSALE_EXTERNAL',
              matchedBy,
              candidateIds: [order.id],
              flowUnchanged: true,
            },
            ipAddress: '127.0.0.1',
          },
        });
        await this.ensureObservation(
          tx,
          order.id,
          `Guía de despacho BSale ${guide} (despacho #${shipping.id}) vinculada por sincronización BSale.`,
        );
        return true;
      });
      if (done) {
        linked += 1;
        // Fase 2 (T4) — el tx del puerto YA hizo commit: el espejo corre con el
        // cliente por defecto (fire-and-report), solo si la guía quedó vinculada.
        await this.dualWrite?.syncOrder(order.id);
      }
    }
    return linked;
  }

  /**
   * Relaciona el despacho BSale (DC01) que YA existe con pedidos que quedaron
   * en flujo final (`DISPATCHED` con courier o `DELIVERED_STORE` en recojo)
   * sin `shipping_dispatch_serial` y sin reintento pendiente.
   *
   * Dos vías, ambas fail-closed y sin crear despachos ni cambiar el flujo:
   *  1. Relación exacta auditada (`BSALE_SHIPPING_CREATED`: documento →
   *     shippingId) del despacho que FUSE creó.
   *  2. Sin auditoría (el alta falló en FUSE y el personal despachó a mano en
   *     BSale): candidato ÚNICO cuyos ítems y total coinciden con el documento
   *     BSale; si hay varios, solo se desempata por el nombre del destinatario.
   */
  async recoverDispatchSerialsFromAudit(
    result: SyncBsaleDispatchesResult,
  ): Promise<void> {
    let rows: any[] = [];
    try {
      rows = await this.store.queryRaw`
        SELECT id, "orderNumber", "documentTypeId", "bsaleDocumentId", "customerName"
          FROM orders_journal
         WHERE shipping_flow_state IN ('DISPATCHED', 'DELIVERED_STORE')
           AND shipping_dispatch_retry = FALSE
           AND (shipping_dispatch_serial IS NULL OR shipping_dispatch_serial = '')
           AND "bsaleDocumentId" IS NOT NULL
           AND "documentTypeId" IN (45, 49, 50, 51)
           AND COALESCE("errorCode", '') <> 'BSALE_VOIDED'
           AND state::text NOT IN ('FAILED', 'ANULADO', 'CANCELED', 'CANCELLED', 'CANCELLED_NO_STOCK')
      `;
    } catch {
      result.errors += 1;
      return;
    }

    let recentShippings: BsaleShippingRecord[] | null = null;

    for (const order of rows) {
      if (String((order as any).shipping_dispatch_serial ?? '').trim()) continue;
      const bsaleDocumentId = positiveId(order.bsaleDocumentId);
      if (!bsaleDocumentId) continue;

      try {
        // Se compara contra el DOCUMENTO BSale (fuente de verdad), no contra
        // las líneas locales: los pedidos originados en Shopify pueden no
        // tener persistido el id de variante BSale.
        const facts = await this.reader.readDocumentDispatchFacts(bsaleDocumentId);
        const documented = physicalMultiset(facts?.details ?? []);
        if (!documented) continue;

        const createdAudits = await this.store.auditLog.findMany({
          where: { actionCode: CREATED_ACTION, targetRef: order.id },
          orderBy: { createdAt: 'desc' },
          take: 20,
        });
        const matchedAudit = createdAudits.find((row) => {
          const payload = row.payloadDiff as any;
          const docMatch =
            !payload?.bsaleDocumentId || Number(payload.bsaleDocumentId) === bsaleDocumentId;
          return docMatch && (positiveId(payload?.shippingId) || positiveId(payload?.guideId));
        });

        let shipping: BsaleShippingRecord | null = null;
        let via = 'AUDIT';
        if (matchedAudit) {
          const payload = matchedAudit.payloadDiff as any;
          shipping = await this.reader.readByRelation({
            shippingId: positiveId(payload?.shippingId),
            guideId: positiveId(payload?.guideId),
          });
        } else {
          via = 'DOCUMENT_MATCH';
          recentShippings ??= await this.reader.listRecentActive({
            officeId: OFFICE_ID,
            limit: 50,
            maxPages: 6,
          });
          shipping = await this.matchDispatchByDocument(
            order,
            documented,
            facts?.totalAmount ?? null,
            recentShippings,
          );
        }

        if (!shipping || shipping.state !== 0) continue;
        if (shipping.officeId !== null && shipping.officeId !== OFFICE_ID) continue;
        if (!sameMultiset(physicalMultiset(shipping.details), documented)) continue;

        const serial = String(shipping.guideSerial ?? shipping.guideNumber ?? '').trim() || null;
        if (!serial || (await this.serialBelongsToAnotherOrder(order.id, serial))) continue;

        await this.persistRetriedDispatchSerial(
          order.id,
          serial,
          `Despacho BSale ${serial} relacionado con el pedido (${via}): el despacho ya existía en BSale y el correlativo faltaba en FUSE Control.`,
        );
        result.recovered += 1;
      } catch {
        result.errors += 1;
      }
    }
  }

  /** Un solo despacho con los mismos ítems y total del documento; si hay
   * varios, solo el nombre del destinatario puede desempatar. */
  private matchDispatchByDocument(
    order: any,
    documented: Map<number, number>,
    documentTotal: number | null,
    shippings: BsaleShippingRecord[],
  ): BsaleShippingRecord | null {
    if (documentTotal === null) return null;
    const customerTokens = new Set(nameKey(order.customerName).split(' ').filter(Boolean));
    // Un despacho con el nombre de OTRA persona nunca se vincula aunque los
    // ítems y el total coincidan: así se evita repetir el caso del DC01 de un
    // tercero asignado al pedido equivocado.
    const recipientMatches = (shipping: BsaleShippingRecord): boolean => {
      const recipientKey = nameKey(shipping.recipient);
      if (!recipientKey) return false;
      if (recipientKey === 'cliente fuse') return true;
      if (customerTokens.size === 0) return false;
      const recipientTokens = new Set(recipientKey.split(' '));
      for (const token of customerTokens) {
        if (!recipientTokenMatches(token, recipientTokens)) return false;
      }
      return true;
    };
    const sameDocument = shippings.filter(
      (shipping) =>
        shipping.state === 0 &&
        shipping.guideSerial &&
        shipping.guideTotalAmount !== null &&
        Math.abs(shipping.guideTotalAmount - documentTotal) < 0.01 &&
        sameMultiset(physicalMultiset(shipping.details), documented) &&
        recipientMatches(shipping),
    );
    // Más de un despacho compatible con el mismo cliente sigue siendo
    // ambiguo: no se adivina cuál corresponde.
    return sameDocument.length === 1 ? sameDocument[0] : null;
  }

  private async serialBelongsToAnotherOrder(orderId: string, serial: string): Promise<boolean> {
    const rows = await this.store.queryRaw`
      SELECT id FROM orders_journal
       WHERE shipping_dispatch_serial = ${serial}
         AND id <> ${orderId}::uuid
       LIMIT 1
    `;
    return Array.isArray(rows) && rows.length > 0;
  }

  /**
   * T22 — Consumidor de `shipping_dispatch_retry = TRUE`: reintenta la creación
   * del despacho BSale (DC01) para pedidos despachados cuyo despacho BSale falló,
   * y limpia `shipping_dispatch_retry = FALSE` una vez que `DC01` queda persistido.
   */
  async retryPendingBsaleDispatches(result: SyncBsaleDispatchesResult): Promise<void> {
    if (typeof this.erp?.createDocumentShipping !== 'function') return;

    let pending: any[] = [];
    try {
      pending = await this.store.queryRaw`
        SELECT id, "orderNumber", "documentTypeId", "bsaleDocumentId",
               shipping_guide_number, customer_address, "customerName"
          FROM orders_journal
         WHERE shipping_dispatch_retry = TRUE
           AND shipping_flow_state = 'DISPATCHED'
           AND (shipping_dispatch_serial IS NULL OR shipping_dispatch_serial = '')
           AND "bsaleDocumentId" IS NOT NULL
           AND "documentTypeId" IN (45, 50)
           AND COALESCE("errorCode", '') <> 'BSALE_VOIDED'
           AND state::text NOT IN ('FAILED', 'ANULADO', 'CANCELED', 'CANCELLED', 'CANCELLED_NO_STOCK')
      `;
    } catch {
      result.errors += 1;
      return;
    }

    for (const order of pending) {
      const bsaleDocumentId = positiveId(order.bsaleDocumentId);
      if (!bsaleDocumentId) continue;

      try {
        // Si ya existe BSALE_SHIPPING_CREATED para este documento, recuperar el DC01
        // desde BSale en vez de crear un segundo despacho duplicado.
        const existingCreated = await this.store.auditLog.findMany({
          where: { actionCode: CREATED_ACTION, targetRef: order.id },
          orderBy: { createdAt: 'desc' },
          take: 20,
        });
        const matchedAudit = existingCreated.find((row) => {
          const payload = row.payloadDiff as any;
          const docMatch =
            !payload?.bsaleDocumentId || Number(payload.bsaleDocumentId) === bsaleDocumentId;
          return docMatch && (positiveId(payload?.shippingId) || positiveId(payload?.guideId));
        });

        if (matchedAudit) {
          const payload = matchedAudit.payloadDiff as any;
          const existingShipping = await this.reader.readByRelation({
            shippingId: positiveId(payload?.shippingId),
            guideId: positiveId(payload?.guideId),
          });
          const recoveredSerial = String(existingShipping?.guideSerial ?? '').trim() || null;
          if (existingShipping && existingShipping.state === 0 && recoveredSerial) {
            await this.persistRetriedDispatchSerial(order.id, recoveredSerial);
            result.retried += 1;
          }
          continue;
        }

        const guide = String(order.shipping_guide_number ?? '').trim() || 'sin guía';
        const observation = `DESPACHADO (reintento) — Guía ${guide}`;
        const shippingRes = await this.erp.createDocumentShipping({
          bsaleDocumentId,
          recipient: order.customerName ?? undefined,
          address: order.customer_address ?? undefined,
          observation,
        });
        const dispatchSerial = String(shippingRes?.guideSerial ?? '').trim() || null;

        await this.store.transaction(async (tx) => {
          if (dispatchSerial) {
            await tx.executeRaw`
              UPDATE orders_journal
                 SET shipping_dispatch_serial = COALESCE(NULLIF(shipping_dispatch_serial, ''), ${dispatchSerial}),
                     shipping_dispatch_retry = FALSE
               WHERE id = ${order.id}::uuid
                 AND shipping_flow_state = 'DISPATCHED'
            `;
            await this.ensureObservation(
              tx,
              order.id,
              `Despacho BSale ${dispatchSerial} creado en reintento automático.`,
            );
          }
          await tx.auditLog.create({
            data: {
              userId: null,
              actorRole: 'Sistema',
              actionCode: CREATED_ACTION,
              targetRef: order.id,
              payloadDiff: {
                bsaleDocumentId,
                shippingId: shippingRes.shippingId,
                guideNumber: shippingRes.guideNumber ?? null,
                dispatchSerial,
                retried: true,
                text: observation,
              },
              ipAddress: '127.0.0.1',
            },
          });
        });
        // Fase 2 (T4) — el tx del puerto YA hizo commit: el espejo corre con el
        // cliente por defecto (fire-and-report).
        await this.dualWrite?.syncOrder(order.id);
        result.retried += 1;
      } catch (err: any) {
        const reason = String(err?.message || err);
        this.logger.warn(
          `[BSALE_SHIPPING_RETRY] Reintento fallido para doc ${bsaleDocumentId} (pedido ${order.id}): ${reason}`,
        );
        result.errors += 1;
        await this.store.auditLog.create({
          data: {
            userId: null,
            actorRole: 'Sistema',
            actionCode: FAILED_ACTION,
            targetRef: order.id,
            payloadDiff: {
              bsaleDocumentId,
              reason,
              dispatchRetry: true,
              retried: true,
            },
            ipAddress: '127.0.0.1',
          },
        });
      }
    }
  }

  private async persistRetriedDispatchSerial(
    orderId: string,
    dispatchSerial: string,
    observation = `Despacho BSale ${dispatchSerial} recuperado y vinculado en reintento automático.`,
  ): Promise<void> {
    await this.store.transaction(async (tx) => {
      await tx.executeRaw`
        UPDATE orders_journal
           SET shipping_dispatch_serial = COALESCE(NULLIF(shipping_dispatch_serial, ''), ${dispatchSerial}),
               shipping_dispatch_retry = FALSE
         WHERE id = ${orderId}::uuid
           AND shipping_flow_state IN ('DISPATCHED', 'DELIVERED_STORE')
      `;
      await this.ensureObservation(tx, orderId, observation);
    });
    // Fase 2 (T4) — el tx del puerto YA hizo commit: el espejo corre con el
    // cliente por defecto (fire-and-report).
    await this.dualWrite?.syncOrder(orderId);
  }

  async ensureObservation(store: Store, orderId: string, text: string): Promise<void> {
    const existing = await store.orderObservation.findFirst({
      where: { orderId, text },
      select: { id: true },
    });
    if (existing) return;
    await store.orderObservation.create({
      data: {
        orderId,
        authorName: 'FUSE Cron',
        authorRole: 'Sistema',
        kind: 'OTRO',
        text,
      },
    });
  }
}
