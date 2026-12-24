import { Injectable } from '@nestjs/common';
import { isOrderUuid } from '../domain/order-ref';
import { findOrderInWindow, persistGuideRecord } from '../flow-actions/guide-persistence';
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
 * envíos que antes vivía en el controlador vive aquí, byte a byte igual
 * (las columnas `shipping_*`/`fraud_hold` son ADD-ONLY con SQL plano).
 */
@Injectable()
export class PrismaShippingDataAdapter implements ShippingDataPort {
  /** En producción: PrismaService; en specs: dobles de prueba con $queryRaw/$executeRaw. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(private readonly prisma: any) {}

  async findOrderWindow(orderNumber: string): Promise<{ order: any; idx: number }> {
    return findOrderInWindow(this.prisma, orderNumber);
  }

  async fetchQuoteBultoTiers(): Promise<Array<{ id: string; quote_bulto: string | null }>> {
    return await this.prisma.$queryRaw`
      SELECT id, quote_bulto FROM orders_journal
    `;
  }

  async findShipmentTrackingRow(orderNumber: string): Promise<any | null> {
    let rows: any[] = [];
    try {
      rows = await this.prisma.$queryRaw`
        SELECT shipping_carrier, shipping_guide_number, shipping_ose_id, shipping_tracking_snapshot
          FROM orders_journal
         WHERE "orderNumber" = ${orderNumber}
            OR "bsaleSerialNumber" = ${orderNumber}
         ORDER BY "createdAt" DESC
         LIMIT 1
      `;
    } catch {
      try {
        rows = await this.prisma.$queryRaw`
          SELECT shipping_carrier, shipping_guide_number, shipping_ose_id
            FROM orders_journal
           WHERE "orderNumber" = ${orderNumber}
              OR "bsaleSerialNumber" = ${orderNumber}
           ORDER BY "createdAt" DESC
           LIMIT 1
        `;
      } catch {
        rows = [];
      }
    }
    return rows?.[0] ?? null;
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
  }

  async findOrderRef(idOrOrderNumber: string): Promise<ShippingOrderRef | null> {
    const id = idOrOrderNumber;
    const rows: any[] = isOrderUuid(id)
      ? await this.prisma.$queryRaw`
          SELECT id, "orderNumber" FROM orders_journal WHERE id = ${id}::uuid
        `
      : await this.prisma.$queryRaw`
          SELECT id, "orderNumber" FROM orders_journal WHERE "orderNumber" = ${id}
        `;
    return rows?.[0] ?? null;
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
  }

  async getFraudHold(orderId: string): Promise<Record<string, any>> {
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
    const rows: any[] = isOrderUuid(id)
      ? await this.prisma.$queryRaw`
          SELECT id, "orderNumber", "documentTypeId", delivery_mode, shipping_carrier, shipping_guide_number
            FROM orders_journal
           WHERE id = ${id}::uuid
        `
      : await this.prisma.$queryRaw`
          SELECT id, "orderNumber", "documentTypeId", delivery_mode, shipping_carrier, shipping_guide_number
            FROM orders_journal
           WHERE "orderNumber" = ${id}
        `;
    return rows?.[0] ?? null;
  }

  async setShippingCarrier(orderId: string, carrier: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE orders_journal
         SET shipping_carrier = ${carrier},
             "updatedAt" = NOW()
       WHERE id = ${orderId}::uuid
    `;
  }

  async findClaveOrder(orderNumber: string): Promise<any | null> {
    const rows: any[] = await this.prisma.$queryRaw`
      SELECT id, "orderNumber", shipping_carrier, shipping_guide_number, shipping_security_code,
             "customerDniRuc", "customer_phone", "shipping_emitted_at", "delivery_branch_id"
        FROM orders_journal
       WHERE "orderNumber" = ${orderNumber}
          OR "bsaleSerialNumber" = ${orderNumber}
       ORDER BY "createdAt" DESC
       LIMIT 1
    `;
    return rows?.[0] ?? null;
  }

  async setShalomClave(orderId: string, shalomClave: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE orders_journal
         SET shipping_shalom_clave = ${shalomClave}
       WHERE id = ${orderId}::uuid
    `;
  }

  async findPrefillRow(orderId: string): Promise<any | null> {
    let extraRow: any = null;
    try {
      if (typeof (this.prisma as any)?.$queryRaw === 'function') {
        const rows: any[] = await this.prisma.$queryRaw`
          SELECT shipping_guide_number, customer_address, customer_district, customer_province, customer_phone, quote_bulto,
                 delivery_mode, delivery_branch_id, delivery_branch_name, delivery_branch_address, shipping_security_code
            FROM orders_journal
           WHERE id = ${orderId}::uuid
        `;
        extraRow = rows?.[0] ?? null;
      }
    } catch {
      extraRow = null;
    }
    return extraRow;
  }

  async findPhoneCandidateOrders(
    excludeOrderId: string,
    phoneLast9: string,
    limit: number,
  ): Promise<Array<{ id: string; orderNumber: string }>> {
    const rows: any[] = await this.prisma.$queryRaw`
      SELECT id, "orderNumber" FROM orders_journal
       WHERE id <> ${excludeOrderId}::uuid
         AND shipping_guide_number IS NULL
         AND state <> 'FAILED'
         AND right(regexp_replace(COALESCE("customer_phone", ''), '[^0-9]', '', 'g'), 9) = ${phoneLast9}
       ORDER BY "createdAt" DESC
       LIMIT ${limit}`;
    return (rows ?? []) as Array<{ id: string; orderNumber: string }>;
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
  }

  async applySecurityCode(orderId: string, securityCode: string | null): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE orders_journal
         SET shipping_security_code = COALESCE(${securityCode}, shipping_security_code)
       WHERE id = ${orderId}::uuid
    `;
  }

  async applyQuoteTariffIfEmpty(orderId: string, amount: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE orders_journal
         SET quote_tariff_pen = ${amount}
       WHERE id = ${orderId}::uuid
         AND (quote_tariff_pen IS NULL OR TRIM(quote_tariff_pen) = '')
    `;
  }

  async findGuideRow(orderId: string): Promise<any | null> {
    let guideRow: any = null;
    try {
      const rows: any[] = await this.prisma.$queryRaw`
        SELECT shipping_guide_number, shipping_carrier
          FROM orders_journal
         WHERE id = ${orderId}::uuid
      `;
      guideRow = rows?.[0] ?? null;
    } catch {
      guideRow = null;
    }
    return guideRow;
  }

  async saveTrackingSnapshot(orderId: string, snapshotJson: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE orders_journal
         SET shipping_tracking_snapshot = ${snapshotJson}::jsonb,
             "updatedAt" = NOW()
       WHERE id = ${orderId}::uuid
    `;
  }
}
