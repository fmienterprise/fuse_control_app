/**
 * Fases de recuperación de la sincronización de despachos BSale (S11/T21-T24)
 * — módulo extraído de `sync-bsale-dispatches.use-case.ts` (G-06): backfill
 * de guías DC01 en órdenes finales, recuperación de seriales desde auditoría
 * o documento, y reintento de creación de despacho (T22). Recibe sus
 * dependencias por constructor; el caso de uso delega aquí sin cambiar su
 * superficie pública.
 */
import { Logger, Optional } from '@nestjs/common';
import { DispatchSyncPort } from '../ports/dispatch-sync.port';
import { writeTypedState, emptyToNull, TypedWriteDb } from '../dual-write-orders.service';
import {
  BsaleShippingReader,
  BsaleShippingRecord,
} from '../../../../shared/adapters/bsale/bsale-shipping.reader';
import { IErpPort } from '../../../../shared/ports/erp.port';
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
    // Fase 3 (T5/S2): predicados de flujo sobre `order_shipments` (tipado)
    // y columnas declaradas filtradas en Prisma — MISMO WHERE que el SQL
    // plano anterior (incluida la lógica COALESCE(errorCode,'') <> …).
    let ordersNoGuide: any[] = [];
    let ordersHasGuideNoSerial: any[] = [];
    try {
      const journals: any[] = await this.store.orderJournal.findMany({
        where: {
          bsaleDocumentId: { not: null },
          OR: [{ errorCode: null }, { errorCode: { not: 'BSALE_VOIDED' } }],
          state: {
            notIn: ['FAILED', 'ANULADO', 'CANCELED', 'CANCELLED', 'CANCELLED_NO_STOCK'],
          },
        },
        select: {
          id: true,
          salesId: true,
          customerName: true,
          customerDniRuc: true,
          grossTotalPen: true,
          bsaleDocumentId: true,
          shopifyCreatedAt: true,
          paidAt: true,
        },
      });
      const salesIds = (journals ?? [])
        .map((row: any) => row?.salesId)
        .filter((salesId: any) => Boolean(salesId));
      const typedRows =
        salesIds.length > 0
          ? await this.store.order.findMany({
              where: { salesId: { in: salesIds } },
              select: {
                salesId: true,
                shipment: { select: { flowState: true, guideNumber: true, dispatchSerial: true } },
              },
            })
          : [];
      const shipmentBySalesId = new Map<string, any>(
        (typedRows ?? []).map((row: any) => [String(row?.salesId), row?.shipment ?? null]),
      );
      const toRow = (journal: any) => ({
        id: journal.id,
        customerName: journal.customerName,
        customerDniRuc: journal.customerDniRuc,
        grossTotalPen: journal.grossTotalPen,
        bsaleDocumentId: journal.bsaleDocumentId,
        saleAt: journal.shopifyCreatedAt ?? journal.paidAt,
      });
      const isDispatched = (journal: any) =>
        shipmentBySalesId.get(String(journal.salesId))?.flowState === 'DISPATCHED';
      const guideOf = (journal: any) =>
        shipmentBySalesId.get(String(journal.salesId))?.guideNumber ?? null;
      const serialOf = (journal: any) =>
        shipmentBySalesId.get(String(journal.salesId))?.dispatchSerial ?? null;
      // 1) Orders sin guía ni dispatch_serial (caso original)
      ordersNoGuide = (journals ?? [])
        .filter((journal) => isDispatched(journal) && (guideOf(journal) ?? '') === '')
        .map(toRow);
      // 2) T21: Orders CON guía pero SIN dispatch_serial (despacho BSale falló)
      ordersHasGuideNoSerial = (journals ?? [])
        .filter(
          (journal) =>
            isDispatched(journal) &&
            (guideOf(journal) ?? '') !== '' &&
            (serialOf(journal) ?? '') === '',
        )
        .map(toRow);
    } catch {
      // Misma degradación que el SQL plano: sin lectura no hay backfill.
      ordersNoGuide = [];
      ordersHasGuideNoSerial = [];
    }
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
        // CAS tipado (reemplaza al WHERE del UPDATE legado retirado): sus
        // predicados usaban columnas dropeadas (`shipping_guide_number` /
        // `shipping_dispatch_serial` / `shipping_flow_state`), inexistentes
        // en un esquema post-DROP. Misma condición, ahora sobre la fila
        // TIPADA viva.
        const shipment = await this.loadShipmentState(tx, order.id);
        if (!shipment || String(shipment.flowState ?? '') !== 'DISPATCHED') return false;
        const currentGuide = String(shipment.guideNumber ?? '').trim();
        const currentSerial = String(shipment.dispatchSerial ?? '').trim();
        const guideConditionOk = isNoGuide
          ? currentGuide === ''
          : currentGuide !== '' && currentSerial === '';
        if (!guideConditionOk) return false;
        // Escritura 100% tipada (§4.2): COALESCE(NULLIF(…)) sobre la fila
        // tipada viva; el grupo `guide` solo se pide cuando la guía cambia.
        await writeTypedState(tx as unknown as TypedWriteDb, order.id, {
          groups: ['guide', 'dispatch'],
          values: {
            // isNoGuide → la guía nueva; si ya existía se conserva igual que
            // el COALESCE(NULLIF(…)) del legado (valor vigente, sin cambios).
            guideNumber: isNoGuide ? emptyToNull(guide) : currentGuide,
            dispatchSerial: currentSerial || emptyToNull(guide),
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
      // Fase 3 (T5/S2): predicados de flujo sobre `order_shipments` (tipado);
      // columnas declaradas filtradas en Prisma con el MISMO WHERE.
      const journals: any[] = await this.store.orderJournal.findMany({
        where: {
          bsaleDocumentId: { not: null },
          documentTypeId: { in: [45, 49, 50, 51] },
          OR: [{ errorCode: null }, { errorCode: { not: 'BSALE_VOIDED' } }],
          state: {
            notIn: ['FAILED', 'ANULADO', 'CANCELED', 'CANCELLED', 'CANCELLED_NO_STOCK'],
          },
        },
        select: {
          id: true,
          salesId: true,
          orderNumber: true,
          documentTypeId: true,
          bsaleDocumentId: true,
          customerName: true,
        },
      });
      const salesIds = (journals ?? [])
        .map((row: any) => row?.salesId)
        .filter((salesId: any) => Boolean(salesId));
      const typedRows =
        salesIds.length > 0
          ? await this.store.order.findMany({
              where: { salesId: { in: salesIds } },
              select: {
                salesId: true,
                shipment: { select: { flowState: true, dispatchRetry: true, dispatchSerial: true } },
              },
            })
          : [];
      const shipmentBySalesId = new Map<string, any>(
        (typedRows ?? []).map((row: any) => [String(row?.salesId), row?.shipment ?? null]),
      );
      rows = (journals ?? [])
        .filter((journal) => {
          const shipment = shipmentBySalesId.get(String(journal.salesId)) ?? null;
          if (!shipment) return false;
          if (shipment.flowState !== 'DISPATCHED' && shipment.flowState !== 'DELIVERED_STORE') {
            return false;
          }
          // Legado: `shipping_dispatch_retry = FALSE` (columna NOT NULL).
          if ((shipment.dispatchRetry ?? false) === true) return false;
          return (shipment.dispatchSerial ?? '') === '';
        })
        .map((journal) => ({
          id: journal.id,
          orderNumber: journal.orderNumber,
          documentTypeId: journal.documentTypeId,
          bsaleDocumentId: journal.bsaleDocumentId,
          customerName: journal.customerName,
        }));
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
    // Fase 3 (T5/S2): el serial vive en `order_shipments.dispatchSerial`
    // (tipado); se busca el espejo y se cruza al legado por `salesId`.
    const typedMatches = await this.store.order.findMany({
      where: { shipment: { dispatchSerial: serial } },
      select: { salesId: true },
    });
    const salesIds = (typedMatches ?? [])
      .map((row: any) => row?.salesId)
      .filter((salesId: any) => Boolean(salesId));
    if (salesIds.length === 0) return false;
    const journals = await this.store.orderJournal.findMany({
      where: { id: { not: orderId }, salesId: { in: salesIds } },
      select: { id: true },
    });
    return Array.isArray(journals) && journals.length > 0;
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
      // Fase 3 (T5/S2): reintento/flujo/guía/dirección salen del modelo tipado
      // (`order_shipments` + JSONB destination); mismos predicados que el SQL.
      const journals: any[] = await this.store.orderJournal.findMany({
        where: {
          bsaleDocumentId: { not: null },
          documentTypeId: { in: [45, 50] },
          OR: [{ errorCode: null }, { errorCode: { not: 'BSALE_VOIDED' } }],
          state: {
            notIn: ['FAILED', 'ANULADO', 'CANCELED', 'CANCELLED', 'CANCELLED_NO_STOCK'],
          },
        },
        select: {
          id: true,
          salesId: true,
          orderNumber: true,
          documentTypeId: true,
          bsaleDocumentId: true,
          customerName: true,
        },
      });
      const salesIds = (journals ?? [])
        .map((row: any) => row?.salesId)
        .filter((salesId: any) => Boolean(salesId));
      const typedRows =
        salesIds.length > 0
          ? await this.store.order.findMany({
              where: { salesId: { in: salesIds } },
              select: {
                salesId: true,
                shipment: {
                  select: {
                    flowState: true,
                    dispatchRetry: true,
                    dispatchSerial: true,
                    guideNumber: true,
                    destination: true,
                  },
                },
              },
            })
          : [];
      const shipmentBySalesId = new Map<string, any>(
        (typedRows ?? []).map((row: any) => [String(row?.salesId), row?.shipment ?? null]),
      );
      pending = (journals ?? [])
        .filter((journal) => {
          const shipment = shipmentBySalesId.get(String(journal.salesId)) ?? null;
          if (!shipment) return false;
          if (shipment.dispatchRetry !== true) return false;
          if (shipment.flowState !== 'DISPATCHED') return false;
          return (shipment.dispatchSerial ?? '') === '';
        })
        .map((journal) => {
          const shipment = shipmentBySalesId.get(String(journal.salesId)) ?? null;
          const destination = shipment?.destination ?? null;
          return {
            id: journal.id,
            orderNumber: journal.orderNumber,
            documentTypeId: journal.documentTypeId,
            bsaleDocumentId: journal.bsaleDocumentId,
            shipping_guide_number: shipment?.guideNumber ?? null,
            customer_address: destination?.address ?? null,
            customerName: journal.customerName,
          };
        });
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
            // CAS tipado (flujo DISPATCHED) + escritura 100% tipada (§4.2):
            // `shipping_dispatch_serial`/`shipping_dispatch_retry` son
            // dropeadas. Sin CAS no se escribe (el UPDATE legado no aplicaba
            // y el espejo de antes era un no-op sobre valores sin cambiar).
            const shipment = await this.loadShipmentState(tx, order.id);
            if (shipment && String(shipment.flowState ?? '') === 'DISPATCHED') {
              const currentSerial = String(shipment.dispatchSerial ?? '').trim();
              await writeTypedState(tx as unknown as TypedWriteDb, order.id, {
                groups: ['dispatch'],
                values: {
                  dispatchSerial: currentSerial || dispatchSerial,
                  dispatchRetry: false,
                },
              });
            }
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
      // CAS tipado (flujo final) + escritura 100% tipada (§4.2): sin CAS no
      // se escribe (el UPDATE legado no aplicaba → espejo no-op de antes).
      const shipment = await this.loadShipmentState(tx, orderId);
      const flow = String(shipment?.flowState ?? '');
      if (shipment && (flow === 'DISPATCHED' || flow === 'DELIVERED_STORE')) {
        const currentSerial = String(shipment.dispatchSerial ?? '').trim();
        await writeTypedState(tx as unknown as TypedWriteDb, orderId, {
          groups: ['dispatch'],
          values: {
            dispatchSerial: currentSerial || dispatchSerial,
            dispatchRetry: false,
          },
        });
      }
      await this.ensureObservation(tx, orderId, observation);
    });
  }

  /** Estado tipado del satélite (puente legado → `orders` por salesId). */
  private async loadShipmentState(tx: any, orderId: string): Promise<any | null> {
    try {
      const journal = await tx?.orderJournal?.findUnique?.({
        where: { id: orderId },
        select: { salesId: true },
      } as any);
      if (!journal) return null;
      const typed = await tx?.order?.findUnique?.({
        where: { salesId: journal.salesId },
        select: {
          shipment: { select: { flowState: true, guideNumber: true, dispatchSerial: true } },
        },
      });
      return typed?.shipment ?? null;
    } catch {
      return null;
    }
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
