import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { isOrderUuid } from '../domain/order-ref';
import { findOrderInWindow, persistGuideRecord } from '../flow-actions/guide-persistence';
import {
  emptyToNull,
  inverseCourierCodes,
  mapCourierCodes,
  writeTypedState,
  TypedWriteDb,
  TypedWriteValues,
} from '../../sales/application/dual-write-orders.service';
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
  constructor(@Inject(PrismaService) private readonly prisma: any) {}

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
    /** Handle de lectura: el `tx` en curso cuando el llamador abrió una transacción (R2.11). */
    db?: any;
  }): Promise<{ legacy: any; typed: any } | null> {
    const db = args.db ?? this.prisma;
    const legacy = await db.orderJournal.findFirst({
      where: args.where,
      ...(args.orderBy ? { orderBy: args.orderBy } : {}),
      select: { salesId: true, ...(args.legacySelect ?? {}) },
    });
    if (!legacy) return null;
    const typed = await db.order.findUnique({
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

  /**
   * T41 (BURRADA #1 / R2.23): con `orderNumber` la lectura se acota al UN
   * pedido (historial de la venta); SIN él conserva la lista completa SIN
   * CAMBIO — el listado de ventas y las páginas de envíos dependen de las
   * listas completas. El puerto declara el método sin parámetros; el
   * parámetro opcional es compatible con la interfaz.
   */
  async fetchQuoteBultoTiers(
    orderNumber?: string,
  ): Promise<Array<{ id: string; quote_bulto: string | null }>> {
    // Fase 3: `quote_bulto` vive en `order_shipments.quote` (JSONB tipado);
    // se devuelve por id LEGADO, que es como lo consume el listado.
    const target = String(orderNumber ?? '').trim();
    const journals: any[] = await this.prisma.orderJournal.findMany({
      ...(target
        ? { where: { OR: [{ orderNumber: target }, { bsaleSerialNumber: target }] } }
        : {}),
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
    // Fase 4/contract §4.2: carrier/guía/OSE/documento salen del satélite
    // tipado (misma forma legada); la referencia histórica que solo vive en
    // `shipping_document_url` (DB-02) se lee como respaldo best-effort.
    try {
      const pair = await this.loadTypedByLegacy({
        where: { id: orderId },
        shipmentSelect: {
          carrier: true,
          guideNumber: true,
          courierOseId: true,
          documentStorageKey: true,
        },
      });
      if (!pair) return null;
      const shipment = pair.typed?.shipment ?? null;
      const documentUrl =
        shipment?.documentStorageKey ?? (await this.loadLegacyDocumentUrl(orderId));
      return {
        shipping_carrier: shipment?.carrier ?? null,
        shipping_guide_number: shipment?.guideNumber ?? null,
        shipping_ose_id: shipment?.courierOseId ?? null,
        shipping_document_url: documentUrl,
      };
    } catch {
      return null;
    }
  }

  /** DB-02 — respaldo de la referencia documental histórica (data:/URL
   * courier sin migrar). Best-effort: ausente en un esquema post-DROP. */
  private async loadLegacyDocumentUrl(orderId: string): Promise<string | null> {
    try {
      const rows: any[] = await this.prisma.$queryRaw`
        SELECT shipping_document_url FROM orders_journal WHERE id = ${orderId}::uuid
      `;
      return rows?.[0]?.shipping_document_url ?? null;
    } catch {
      return null;
    }
  }

  async persistOseId(orderId: string, oseId: number): Promise<void> {
    // Escritura 100% tipada (§4.2): `shipping_ose_id` es columna dropeada.
    await writeTypedState(this.prisma, orderId, {
      groups: ['emission'],
      values: { courierOseId: String(oseId) },
    });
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

  /**
   * T50 (R2.11) — ejecuta `fn` dentro de UNA `$transaction` cuando el
   * cliente la ofrece (forma callback T46, siempre en producción): el par
   * «escritura tipada + pisón legado `updatedAt`» se commitea (o revierte)
   * atómicamente. Dobles de test / entornos sin `$transaction`: ejecución
   * directa, exactamente el comportamiento de siempre (degradación
   * documentada, sin atomicidad).
   */
  private async runInTransaction<T>(fn: (db: any) => Promise<T>): Promise<T> {
    if (typeof (this.prisma as any)?.$transaction === 'function') {
      return (this.prisma as any).$transaction((tx: any) => fn(tx));
    }
    return fn(this.prisma);
  }

  async applyFraudHold(orderId: string, change: FraudHoldChange): Promise<void> {
    // Escritura 100% tipada (§4.2): las 6 columnas `fraud_hold*` son
    // dropeadas; `orders_journal` solo conserva el pisón de keep-list
    // `updatedAt` de siempre. T50 (R2.11): el par tipado+legado corre en UNA
    // transacción (la lectura del meta incluida) — sin corte entre ambas
    // escrituras.
    await this.runInTransaction(async (db) => {
      if (change.held) {
        await writeTypedState(db, orderId, {
          groups: ['fraud'],
          values: {
            isFraudHeld: true,
            // Reemplazo completo (como el UPDATE anterior): retención nueva
            // limpia cualquier liberación previa.
            fraudHoldMeta: {
              reason: emptyToNull(change.reason),
              heldBy: emptyToNull(change.actor),
              heldAt: new Date(),
              releasedBy: null,
              releasedAt: null,
            },
          },
        });
      } else {
        // Liberación: conserva los datos de la retención viva y agrega el
        // liberador/fecha (el legado congelado ya no es la fuente).
        const current = await this.loadTypedFraudMeta(orderId, db);
        await writeTypedState(db, orderId, {
          groups: ['fraud'],
          values: {
            isFraudHeld: false,
            fraudHoldMeta: {
              reason: current?.reason ?? null,
              heldBy: current?.heldBy ?? null,
              heldAt: current?.heldAt ?? null,
              releasedBy: emptyToNull(change.actor),
              releasedAt: new Date(),
            },
          },
        });
      }
      await db.$executeRaw`
        UPDATE orders_journal
           SET "updatedAt" = NOW()
         WHERE id = ${orderId}::uuid
      `;
    });
  }

  /** Meta de retención tipada actual (puente legado → `orders`). */
  private async loadTypedFraudMeta(
    orderId: string,
    db: any = this.prisma,
  ): Promise<Record<string, any> | null> {
    try {
      const pair = await this.loadTypedByLegacy({
        where: { id: orderId },
        orderSelect: { fraudHoldMeta: true },
        db,
      });
      return pair?.typed?.fraudHoldMeta ?? null;
    } catch {
      return null;
    }
  }

  async getFraudHold(orderId: string): Promise<Record<string, any>> {
    // Fase 4/contract §4.2 — LECTURA TIPADA: `fraud_hold*` son columnas
    // dropeadas; el estado vivo es `orders.isFraudHeld` + `fraud_hold_meta`
    // (misma forma legada que consumen fraud-hold.use-case).
    const pair = await this.loadTypedByLegacy({
      where: { id: orderId },
      orderSelect: { isFraudHeld: true, fraudHoldMeta: true },
    });
    if (!pair) return {};
    const meta = pair.typed?.fraudHoldMeta ?? null;
    return {
      fraud_hold: pair.typed?.isFraudHeld === true,
      fraud_hold_reason: meta?.reason ?? null,
      fraud_hold_by: meta?.heldBy ?? null,
      fraud_hold_at: meta?.heldAt ?? null,
      fraud_hold_released_by: meta?.releasedBy ?? null,
      fraud_hold_released_at: meta?.releasedAt ?? null,
    };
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
    // Escritura 100% tipada (§4.2): `shipping_carrier` es columna dropeada.
    // T50 (R2.11): par tipado+legado en UNA transacción.
    await this.runInTransaction(async (db) => {
      await writeTypedState(db, orderId, {
        groups: ['carrier'],
        values: { carrier },
      });
      await db.$executeRaw`
        UPDATE orders_journal
           SET "updatedAt" = NOW()
         WHERE id = ${orderId}::uuid
      `;
    });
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
    // Escritura 100% tipada (§4.2): `shipping_shalom_clave` es columna
    // dropeada. Los códigos se RECALCULAN (§2.2) sobre la seguridad y el
    // courier vivos del satélite — el mismo resultado que producía
    // mapCourierCodes sobre el par legado security/clave recién escrito.
    const shipment = await this.loadTypedShipmentCodes(orderId);
    const codes = mapCourierCodes({
      shipping_security_code: inverseCourierCodes(shipment).security,
      shipping_shalom_clave: shalomClave,
      shipping_carrier: shipment?.carrier ?? null,
    } as any);
    await writeTypedState(this.prisma, orderId, {
      groups: ['codes'],
      values: {
        courierVerificationCode: codes.courierVerificationCode,
        pickupPin: codes.pickupPin,
      },
    });
  }

  /** Fila tipada mínima (carrier + códigos + quote) para recalcular hechos
   * derivados (§2.2) sin depender del legado congelado. */
  private async loadTypedShipmentCodes(orderId: string): Promise<any | null> {
    try {
      const pair = await this.loadTypedByLegacy({
        where: { id: orderId },
        shipmentSelect: { carrier: true, courierVerificationCode: true, pickupPin: true },
      });
      return pair?.typed?.shipment ?? null;
    } catch {
      return null;
    }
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
              ${row.costPen}::numeric,
              ${row.filename},
              ${row.documentUrl})`;
  }

  async persistGuideRecord(record: GuideRecordInput): Promise<void> {
    await persistGuideRecord(this.prisma, record as any);
  }

  async applyDeliveryBranch(orderId: string, branch: DeliveryBranchChange): Promise<void> {
    // Escritura 100% tipada (§4.2): las 6 columnas del UPDATE anterior
    // (`shipping_security_code`/`delivery_*`) son dropeadas.
    const shipment = await this.loadTypedShipmentCodes(orderId);
    const values: TypedWriteValues = {
      deliveryMode: 'courier_branch',
      quote: { courier: 'olva' },
      destination: {
        branch: {
          id: branch.officeId,
          name: branch.officeName || null,
          address: branch.officeAddress || null,
        },
      },
    };
    if (branch.securityCode) {
      // COALESCE(nueva, existente) del legado → se recalcula el par §2.2
      // con la seguridad nueva y la clave/courier vivos.
      const codes = mapCourierCodes({
        shipping_security_code: branch.securityCode,
        shipping_shalom_clave: inverseCourierCodes(shipment).clave,
        shipping_carrier: shipment?.carrier ?? null,
      } as any);
      values.courierVerificationCode = codes.courierVerificationCode;
      values.pickupPin = codes.pickupPin;
    }
    await writeTypedState(this.prisma, orderId, {
      groups: ['codes', 'deliveryMode', 'quote', 'destination'],
      values,
    });
  }

  async applySecurityCode(orderId: string, securityCode: string | null): Promise<void> {
    // Escritura 100% tipada (§4.2): `shipping_security_code` es columna
    // dropeada. Sin código nuevo no hay hecho que cambiar (el COALESCE del
    // legado era un no-op) — se reescribe el par vivo, sin tocar nada.
    const values: TypedWriteValues = {};
    if (securityCode) {
      const shipment = await this.loadTypedShipmentCodes(orderId);
      const codes = mapCourierCodes({
        shipping_security_code: securityCode,
        shipping_shalom_clave: inverseCourierCodes(shipment).clave,
        shipping_carrier: shipment?.carrier ?? null,
      } as any);
      values.courierVerificationCode = codes.courierVerificationCode;
      values.pickupPin = codes.pickupPin;
    }
    await writeTypedState(this.prisma, orderId, { groups: ['codes'], values });
  }

  async applyQuoteTariffIfEmpty(orderId: string, amount: string): Promise<void> {
    // Escritura 100% tipada (§4.2): `quote_tariff_pen` es columna dropeada.
    // La condición «solo si está vacía» se evalúa sobre el BLOQUE tipado
    // vivo (la verdad del modelo); con tarifa ya escrita no se toca nada —
    // el mismo no-op que producía el WHERE sobre el legado.
    const pair = await this.loadTypedByLegacy({
      where: { id: orderId },
      shipmentSelect: { quote: true },
    });
    const tariff = pair?.typed?.shipment?.quote?.tariffPen;
    const isEmpty = tariff === null || tariff === undefined || String(tariff).trim() === '';
    if (!isEmpty) return;
    await writeTypedState(this.prisma, orderId, {
      groups: ['quote'],
      values: { quote: { tariffPen: amount } },
    });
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
    // Escritura 100% tipada (§4.2): `shipping_tracking_snapshot` es columna
    // dropeada; el JSON se persiste igual (parseado, como lo devolvía el
    // re-read del legado). T50 (R2.11): el JSON se valida/parsea ANTES de
    // cualquier escritura (JSON malformado lanza sin abrir transacción y sin
    // dejar escritura parcial) y el par tipado+legado corre en UNA
    // transacción.
    const snapshot = JSON.parse(snapshotJson);
    await this.runInTransaction(async (db) => {
      await writeTypedState(db, orderId, {
        groups: ['tracking'],
        values: { trackingSnapshot: snapshot },
      });
      await db.$executeRaw`
        UPDATE orders_journal
           SET "updatedAt" = NOW()
         WHERE id = ${orderId}::uuid
      `;
    });
  }
}
