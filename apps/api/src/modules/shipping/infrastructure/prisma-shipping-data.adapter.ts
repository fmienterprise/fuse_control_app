import { Injectable } from '@nestjs/common';
import { isOrderUuid } from '../domain/order-ref';
import { findOrderInWindow, persistGuideRecord } from '../flow-actions/guide-persistence';
import { writeTypedState } from '../../sales/application/dual-write-orders.service';
import {
  DeliveryBranchChange,
  FraudHoldChange,
  GuideRecordInput,
  ShippingDataPort,
  ShippingOrderRef,
  StagedOlvaLabel,
} from '../application/ports/shipping-data.port';

/**
 * Adaptador Prisma del puerto `ShippingDataPort` (G-04): TODO el SQL de
 * envíos que antes vivía en el controlador vive aquí.
 *
 * Fase 3 (T5/S2): las LECTURAS de columnas add-only salen del modelo tipado
 * `orders` + `order_shipments` y se proyectan a la MISMA forma legada (los
 * consumidores del puerto no cambian ni un byte). Las ESCRITURAS siguen en
 * SQL plano sobre `orders_journal` (el legado es la fuente hasta la Fase 4)
 * y dos lecturas permanecen en el legado a propósito:
 *  · `findShippingDocumentRow` — `shipping_document_url` conserva valores
 *    `data:`/URL courier que el modelo tipado no almacena (DB-02, Fase 4);
 *  · ninguna otra: las lecturas de escritura se hacen antes del espejo.
 */
@Injectable()
export class PrismaShippingDataAdapter implements ShippingDataPort {
  /** En producción: PrismaService; en specs: dobles de prueba con $queryRaw/$executeRaw. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(private readonly prisma: any) {}

  /**
   * Fase 3 (T5/S2) — inverso de `mapCourierCodes` (dual-write-orders.service):
   * el modelo tipado consolida `shipping_security_code` + `shipping_shalom_clave`
   * en `courierVerificationCode`/`pickupPin`.
   */
  private static inverseCourierCodes(shipment: any): {
    security: string | null;
    clave: string | null;
  } {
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
   * Fase 3 — puente legacy → modelo tipado: `orders_journal.id` (uuid) es una
   * llave distinta de `orders.id` (uuid nuevo); el cruce se hace por `salesId`.
   * Devuelve la fila legada (columnas DECLARADAS en Prisma) y su fila tipada
   * `orders` + satélite `order_shipments` (null si el espejo aún no existe).
   */
  private async loadTypedByLegacy(args: {
    where: any;
    orderBy?: any;
    legacySelect?: Record<string, boolean>;
    orderSelect?: Record<string, boolean>;
    shipmentSelect?: Record<string, boolean>;
  }): Promise<{ legacy: any; typed: any } | null> {
    const legacy = await this.prisma.orderJournal.findFirst({
      where: args.where,
      ...(args.orderBy ? { orderBy: args.orderBy } : {}),
      select: { salesId: true, ...(args.legacySelect ?? {}) },
    });
    if (!legacy) return null;
    const typed = await this.prisma.order.findUnique({
      where: { salesId: legacy.salesId },
      select: {
        ...(args.orderSelect ?? {}),
        ...(args.shipmentSelect
          ? { shipment: { select: args.shipmentSelect } }
          : {}),
      },
    });
    return { legacy, typed: typed ?? null };
  }

  async findOrderWindow(orderNumber: string): Promise<{ order: any; idx: number }> {
    return findOrderInWindow(this.prisma, orderNumber);
  }

  async fetchQuoteBultoTiers(): Promise<Array<{ id: string; quote_bulto: string | null }>> {
    // Fase 3: `quote_bulto` vive en `order_shipments.quote` (JSONB tipado);
    // se devuelve por id LEGADO, que es como lo consume el listado.
    const journals: any[] = await this.prisma.orderJournal.findMany({
      select: { id: true, salesId: true },
    });
    const salesIds = journals.map((row) => row?.salesId).filter(Boolean);
    const typedRows: any[] =
      salesIds.length > 0
        ? await this.prisma.order.findMany({
            where: { salesId: { in: salesIds } },
            select: { salesId: true, shipment: { select: { quote: true } } },
          })
        : [];
    const bultoBySalesId = new Map<string, string | null>(
      typedRows.map((row) => [String(row.salesId), row?.shipment?.quote?.bulto ?? null]),
    );
    return journals.map((row) => ({
      id: row.id,
      quote_bulto: bultoBySalesId.get(String(row.salesId)) ?? null,
    }));
  }

  async findShipmentTrackingRow(orderNumber: string): Promise<any | null> {
    // Fase 3: carrier/guía/OSE/snapshot viven en `order_shipments` (tipado).
    // El fallback por columna ausente ya no aplica: el modelo lo declara.
    try {
      const pair = await this.loadTypedByLegacy({
        where: { OR: [{ orderNumber }, { bsaleSerialNumber: orderNumber }] },
        orderBy: { createdAt: 'desc' },
        shipmentSelect: {
          carrier: true,
          guideNumber: true,
          courierOseId: true,
          trackingSnapshot: true,
        },
      });
      if (!pair) return null;
      const shipment = pair.typed?.shipment ?? null;
      return {
        shipping_carrier: shipment?.carrier ?? null,
        shipping_guide_number: shipment?.guideNumber ?? null,
        shipping_ose_id: shipment?.courierOseId ?? null,
        shipping_tracking_snapshot: shipment?.trackingSnapshot ?? null,
      };
    } catch {
      // Misma degradación que el fallback anterior: sin fila → pedido_no_encontrado.
      return null;
    }
  }

  async findShippingDocumentRow(orderId: string): Promise<any | null> {
    let row: any = null;
    try {
      const rows: any[] = await this.prisma.$queryRaw`
        SELECT shipping_carrier, shipping_guide_number, shipping_ose_id, shipping_document_url
          FROM orders_journal
         WHERE id = ${orderId}::uuid
      `;
      row = rows?.[0] ?? null;
    } catch {
      row = null;
    }
    return row;
  }

  async persistOseId(orderId: string, oseId: number): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE orders_journal SET shipping_ose_id = ${String(oseId)} WHERE id = ${orderId}::uuid
    `;
    // Fase 4: el MISMO OSE id en el modelo tipado (espejo §4.2).
    await writeTypedState(this.prisma, orderId, { groups: ['emission'] });
  }

  async findOrderRef(idOrOrderNumber: string): Promise<ShippingOrderRef | null> {
    const id = idOrOrderNumber;
    // Fase 3: id y número de pedido son columnas DECLARADAS → Prisma tipado.
    const row = isOrderUuid(id)
      ? await this.prisma.orderJournal.findFirst({
          where: { id },
          select: { id: true, orderNumber: true },
        })
      : await this.prisma.orderJournal.findFirst({
          where: { orderNumber: id },
          select: { id: true, orderNumber: true },
        });
    return row ?? null;
  }

  async applyFraudHold(orderId: string, change: FraudHoldChange): Promise<void> {
    if (change.held) {
      await this.prisma.$executeRaw`
        UPDATE orders_journal
           SET fraud_hold = TRUE,
               fraud_hold_reason = ${change.reason},
               fraud_hold_by = ${change.actor},
               fraud_hold_at = NOW(),
               fraud_hold_released_by = NULL,
               fraud_hold_released_at = NULL,
               "updatedAt" = NOW()
         WHERE id = ${orderId}::uuid
      `;
    } else {
      await this.prisma.$executeRaw`
        UPDATE orders_journal
           SET fraud_hold = FALSE,
               fraud_hold_released_by = ${change.actor},
               fraud_hold_released_at = NOW(),
               "updatedAt" = NOW()
         WHERE id = ${orderId}::uuid
      `;
    }
    // Fase 4: el MISMO estado de retención en el modelo tipado
    // (orders.isFraudHeld + fraud_hold_meta §4.2).
    await writeTypedState(this.prisma, orderId, { groups: ['fraud'] });
  }

  async getFraudHold(orderId: string): Promise<Record<string, any>> {
    // Fase 3 — LECTURA QUE PERMANECE EN EL LEGADO: `fraud-hold.use-case`
    // ejecuta `applyFraudHold` (UPDATE orders_journal) y DESPUÉS lee el
    // estado persistido ANTES del espejo (`dualWrite.syncOrder` corre al
    // final); leer el modelo tipado aquí devolvería el estado PREVIO a la
    // escritura (mismo motivo que las lecturas de vuelta de prepare/emit-guide).
    const persistedRows: any[] = await this.prisma.$queryRaw`
      SELECT fraud_hold, fraud_hold_reason, fraud_hold_by, fraud_hold_at,
             fraud_hold_released_by, fraud_hold_released_at
        FROM orders_journal
       WHERE id = ${orderId}::uuid
    `;
    return persistedRows?.[0] ?? {};
  }

  async findCarrierSwitchRow(idOrOrderNumber: string): Promise<any | null> {
    const id = idOrOrderNumber;
    // Fase 3: delivery_mode/shipping_carrier/shipping_guide_number viven en
    // `order_shipments` (tipado); id/número/doc siguen en el legado declarado.
    const pair = await this.loadTypedByLegacy({
      where: isOrderUuid(id) ? { id } : { orderNumber: id },
      legacySelect: { id: true, orderNumber: true, documentTypeId: true },
      shipmentSelect: { carrier: true, guideNumber: true, deliveryMode: true },
    });
    if (!pair) return null;
    const shipment = pair.typed?.shipment ?? null;
    return {
      id: pair.legacy.id,
      orderNumber: pair.legacy.orderNumber,
      documentTypeId: pair.legacy.documentTypeId,
      delivery_mode: shipment?.deliveryMode ?? null,
      shipping_carrier: shipment?.carrier ?? null,
      shipping_guide_number: shipment?.guideNumber ?? null,
    };
  }

  async setShippingCarrier(orderId: string, carrier: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE orders_journal
         SET shipping_carrier = ${carrier},
             "updatedAt" = NOW()
       WHERE id = ${orderId}::uuid
    `;
    await writeTypedState(this.prisma, orderId, { groups: ['carrier'] });
  }

  async findClaveOrder(orderNumber: string): Promise<any | null> {
    // Fase 3: guía/código/PIN/emisión/branch y teléfono salen del modelo
    // tipado; DNI/RUC y el id legado siguen en columnas declaradas.
    const pair = await this.loadTypedByLegacy({
      where: { OR: [{ orderNumber }, { bsaleSerialNumber: orderNumber }] },
      orderBy: { createdAt: 'desc' },
      legacySelect: { id: true, orderNumber: true, customerDniRuc: true },
      orderSelect: { customerPhone: true },
      shipmentSelect: {
        carrier: true,
        guideNumber: true,
        courierVerificationCode: true,
        pickupPin: true,
        emittedAt: true,
        destination: true,
      },
    });
    if (!pair) return null;
    const shipment = pair.typed?.shipment ?? null;
    const codes = PrismaShippingDataAdapter.inverseCourierCodes(shipment);
    const branch = shipment?.destination?.branch ?? null;
    return {
      id: pair.legacy.id,
      orderNumber: pair.legacy.orderNumber,
      shipping_carrier: shipment?.carrier ?? null,
      shipping_guide_number: shipment?.guideNumber ?? null,
      shipping_security_code: codes.security,
      customerDniRuc: pair.legacy.customerDniRuc,
      customer_phone: pair.typed?.customerPhone ?? null,
      shipping_emitted_at: shipment?.emittedAt ?? null,
      delivery_branch_id: branch?.id ?? null,
    };
  }

  async setShalomClave(orderId: string, shalomClave: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE orders_journal
         SET shipping_shalom_clave = ${shalomClave}
       WHERE id = ${orderId}::uuid
    `;
    // Fase 4: la clave vive en pickupPin (códigos courier §2.2).
    await writeTypedState(this.prisma, orderId, { groups: ['codes'] });
  }

  async findPrefillRow(orderId: string): Promise<any | null> {
    try {
      if (typeof this.prisma?.orderJournal?.findFirst !== 'function') return null;
      // Fase 3: prefill de la extensión Olva desde el modelo tipado (guía,
      // contacto, cotización, modalidad, oficina y PIN), misma forma legada.
      const pair = await this.loadTypedByLegacy({
        where: { id: orderId },
        orderSelect: { customerPhone: true },
        shipmentSelect: {
          guideNumber: true,
          deliveryMode: true,
          courierVerificationCode: true,
          pickupPin: true,
          destination: true,
          quote: true,
        },
      });
      if (!pair) return null;
      const shipment = pair.typed?.shipment ?? null;
      const destination = shipment?.destination ?? null;
      const quote = shipment?.quote ?? null;
      const codes = PrismaShippingDataAdapter.inverseCourierCodes(shipment);
      const branch = destination?.branch ?? null;
      return {
        shipping_guide_number: shipment?.guideNumber ?? null,
        customer_address: destination?.address ?? null,
        customer_district: destination?.district ?? null,
        customer_province: destination?.province ?? null,
        customer_phone: pair.typed?.customerPhone ?? null,
        quote_bulto: quote?.bulto ?? null,
        delivery_mode: shipment?.deliveryMode ?? null,
        delivery_branch_id: branch?.id ?? null,
        delivery_branch_name: branch?.name ?? null,
        delivery_branch_address: branch?.address ?? null,
        shipping_security_code: codes.security,
      };
    } catch {
      return null;
    }
  }

  async findPhoneCandidateOrders(
    excludeOrderId: string,
    phoneLast9: string,
    limit: number,
  ): Promise<Array<{ id: string; orderNumber: string }>> {
    // Fase 3: el filtro SQL con `regexp_replace`/`right()` no es expresable en
    // Prisma; se cargan los candidatos tipados (teléfono en `orders`, guía en
    // `order_shipments`) y se normaliza el teléfono en JS con el MISMO criterio
    // (solo dígitos, últimos 9), conservando orden y límite.
    const journals: any[] = await this.prisma.orderJournal.findMany({
      where: { id: { not: excludeOrderId }, state: { not: 'FAILED' } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, orderNumber: true, salesId: true },
    });
    if (journals.length === 0) return [];
    const salesIds = journals
      .map((row) => row?.salesId)
      .filter((salesId) => Boolean(salesId));
    const [orders, shipments]: [any[], any[]] =
      salesIds.length > 0
        ? await Promise.all([
            this.prisma.order.findMany({
              where: { salesId: { in: salesIds } },
              select: { salesId: true, customerPhone: true },
            }),
            this.prisma.orderShipment.findMany({
              where: { order: { salesId: { in: salesIds } } },
              select: {
                guideNumber: true,
                order: { select: { salesId: true } },
              },
            }),
          ])
        : [[], []];
    const phoneBySalesId = new Map<string, string | null>(
      orders.map((row) => [String(row.salesId), row.customerPhone ?? null]),
    );
    const guidedSalesIds = new Set<string>(
      shipments
        .filter((row) => row?.guideNumber != null)
        .map((row) => String(row?.order?.salesId)),
    );
    const digitsOnly = (value: unknown): string => String(value ?? '').replace(/[^0-9]/g, '');
    const out: Array<{ id: string; orderNumber: string }> = [];
    for (const journal of journals) {
      if (!journal?.salesId || guidedSalesIds.has(String(journal.salesId))) continue;
      if (digitsOnly(phoneBySalesId.get(String(journal.salesId))).slice(-9) !== phoneLast9) continue;
      out.push({ id: journal.id, orderNumber: journal.orderNumber });
      if (out.length >= limit) break;
    }
    return out;
  }

  async stageOlvaLabel(row: StagedOlvaLabel): Promise<void> {
    await this.prisma.$executeRaw`
      INSERT INTO olva_label_staging
        (guide_number, order_hint, receiver_document, receiver_phone, receiver_name,
         cost_pen, filename, document_url)
      VALUES (${row.guideNumber}, ${row.orderHint}, ${row.receiverDocument || null},
              ${row.receiverPhone || null}, ${row.receiverName || null},
              ${row.costPen},
              ${row.filename},
              ${row.documentUrl})`;
  }

  async persistGuideRecord(record: GuideRecordInput): Promise<void> {
    await persistGuideRecord(this.prisma, record as any);
  }

  async applyDeliveryBranch(orderId: string, branch: DeliveryBranchChange): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE orders_journal
         SET shipping_security_code = COALESCE(${branch.securityCode}, shipping_security_code),
             delivery_mode = 'courier_branch',
             delivery_courier = 'olva',
             delivery_branch_id = ${branch.officeId},
             delivery_branch_name = ${branch.officeName || null},
             delivery_branch_address = ${branch.officeAddress || null}
       WHERE id = ${orderId}::uuid
    `;
    await writeTypedState(this.prisma, orderId, {
      groups: ['codes', 'deliveryMode', 'quote', 'destination'],
    });
  }

  async applySecurityCode(orderId: string, securityCode: string | null): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE orders_journal
         SET shipping_security_code = COALESCE(${securityCode}, shipping_security_code)
       WHERE id = ${orderId}::uuid
    `;
    await writeTypedState(this.prisma, orderId, { groups: ['codes'] });
  }

  async applyQuoteTariffIfEmpty(orderId: string, amount: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE orders_journal
         SET quote_tariff_pen = ${amount}
       WHERE id = ${orderId}::uuid
         AND (quote_tariff_pen IS NULL OR TRIM(quote_tariff_pen) = '')
    `;
    // Espejo desde el legado: si el WHERE no aplicó, el valor legado sigue si
    // siendo el tipado se relee idéntico (nunca pisa una tarifa ya escrita).
    await writeTypedState(this.prisma, orderId, { groups: ['quote'] });
  }

  async findGuideRow(orderId: string): Promise<any | null> {
    try {
      if (typeof this.prisma?.orderJournal?.findFirst !== 'function') return null;
      // Fase 3: guía y courier viven en `order_shipments` (tipado).
      const pair = await this.loadTypedByLegacy({
        where: { id: orderId },
        shipmentSelect: { guideNumber: true, carrier: true },
      });
      if (!pair) return null;
      const shipment = pair.typed?.shipment ?? null;
      return {
        shipping_guide_number: shipment?.guideNumber ?? null,
        shipping_carrier: shipment?.carrier ?? null,
      };
    } catch {
      return null;
    }
  }

  async saveTrackingSnapshot(orderId: string, snapshotJson: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE orders_journal
         SET shipping_tracking_snapshot = ${snapshotJson}::jsonb,
             "updatedAt" = NOW()
       WHERE id = ${orderId}::uuid
    `;
    await writeTypedState(this.prisma, orderId, { groups: ['tracking'] });
  }
}
