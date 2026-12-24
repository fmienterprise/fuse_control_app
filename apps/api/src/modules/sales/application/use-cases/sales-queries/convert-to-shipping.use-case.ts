import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { AuthUser, OrderState } from '@fuse/shared-types';
import {
  SALES_SHIPPING_VARIANT_CONFIG_PORT,
  SalesShippingVariantConfigPort,
} from '../../ports/sales-shipping-variant.port';
import { SALES_DATA_PORT, SalesDataPort } from '../../ports/sales-data.port';
import { DualWriteOrdersService } from '../../dual-write-orders.service';
import { bsaleDocRef } from '../../../domain/bsale-doc-ref';
import { rotateSalesId } from '../../../domain/sales-id-rotation';
import { shippingConversionRejection } from '../../../domain/order-conversion.rules';
import { addShippingToGross } from '../../../domain/shipping-service-totals';
import { SalesOrderLookupService } from './sales-order-lookup.service';
import { BsaleVoidGuardService } from './bsale-void-guard.service';

export interface ConvertToShippingBody {
  reason?: string;
  shippingCarrier?: 'olva' | 'shalom';
  shippingAddress?: string;
  shippingDistrict?: string;
  shippingProvince?: string;
  shippingAmountPen?: number | null;
  zone?: 'lima' | 'provincia';
}

/**
 * `POST /sales/orders/:shopifyOrderId/convert-to-shipping` — Conversión de
 * Recojo en Tienda (documento 49) a Envío (documento 50). Si el pedido ya
 * tenía comprobante BSale emitido, exige confirmación de anulación en
 * BSale, rota el salesId (-R1, -R2...) y limpia los datos del comprobante
 * previo para dejarlo listo (VALIDATED) para re-emisión.
 */
@Injectable()
export class ConvertSalesOrderToShippingUseCase {
  constructor(
    @Inject(SALES_DATA_PORT) private readonly data: SalesDataPort,
    private readonly lookup: SalesOrderLookupService,
    private readonly voidGuard: BsaleVoidGuardService,
    @Inject(SALES_SHIPPING_VARIANT_CONFIG_PORT)
    private readonly shippingVariants: SalesShippingVariantConfigPort,
    /** Fase 2 (T4) — espejo orders/order_shipments (opcional: tests legados sin él). */
    @Optional() private readonly dualWrite?: DualWriteOrdersService,
  ) {}

  async execute(input: {
    identifier: string;
    body: ConvertToShippingBody;
    user?: AuthUser;
    ip?: string;
  }) {
    const { identifier: shopifyOrderId, body, user, ip } = input;
    const reqIp = ip;
    const trimmedReason = String(body?.reason ?? '').trim();
    if (!trimmedReason) {
      throw new BadRequestException(
        'REASON_REQUIRED: indica el motivo del cambio de recojo en tienda a envío.',
      );
    }

    const trimmedAddress = String(body?.shippingAddress ?? '').trim();
    if (!trimmedAddress) {
      throw new BadRequestException(
        'SHIPPING_ADDRESS_REQUIRED: la dirección de envío es obligatoria.',
      );
    }

    const order = await this.lookup.findByAnyIdentifier(shopifyOrderId, true);
    if (!order) {
      throw new NotFoundException(`ORDER_NOT_FOUND: no existe la orden ${shopifyOrderId}`);
    }

    const rejection = shippingConversionRejection(order);
    if (rejection) {
      throw new BadRequestException(rejection);
    }

    const voidOutcome = await this.voidGuard.resolveBsaleVoidForChange(order, trimmedReason);

    const actorName = String(user?.fullName || user?.email || user?.role || 'Sistema');
    const actorRole = String(user?.role || 'Op');
    const resolvedAt = new Date().toISOString();
    const shippingCarrier = body?.shippingCarrier ?? null;
    const trimmedDistrict = String(body?.shippingDistrict ?? '').trim() || null;
    const trimmedProvince = String(body?.shippingProvince ?? '').trim() || null;
    const zone = body?.zone === 'provincia' ? 'provincia' : 'lima';
    const parsedShippingAmount =
      body?.shippingAmountPen !== null && body?.shippingAmountPen !== undefined
        ? Number(body.shippingAmountPen)
        : null;
    const hasPositiveShipping =
      parsedShippingAmount !== null &&
      Number.isFinite(parsedShippingAmount) &&
      parsedShippingAmount > 0;
    const shippingAmountPen = hasPositiveShipping ? parsedShippingAmount : null;
    const shippingVariantId = this.shippingVariants.resolveShippingVariantId(zone);

    const previousDocId = voidOutcome.previousDocId;
    const oldSalesId = order.salesId;
    let nextSalesId = oldSalesId;
    if (previousDocId) {
      nextSalesId = rotateSalesId(oldSalesId);
    }

    const ops: any[] = [];
    const hasShippingLine =
      Array.isArray(order.lines) && order.lines.some((l: any) => l.isShippingService === true);

    if (hasPositiveShipping && shippingAmountPen !== null && !hasShippingLine) {
      const netUnitValue = Number((shippingAmountPen / 1.18).toFixed(12));
      ops.push(
        this.data.orderLine.create({
          data: {
            orderJournalId: order.id,
            shopifyVariantId: 'shipping-rt-conversion',
            bsaleVariantId: shippingVariantId,
            quantity: 1,
            shopifyUnitPricePen: shippingAmountPen,
            allocatedDiscountPen: 0,
            bsaleNetUnitValue: netUnitValue,
            bsaleDiscountPercent: 0,
            isShippingService: true,
          },
        }),
      );
    }

    // Simétrico a convertToPickup: si se agrega flete, el total del pedido debe
    // subir para que la emisión represente exactamente el monto cobrado.
    const addedShippingAmountPen =
      hasPositiveShipping && shippingAmountPen !== null && !hasShippingLine
        ? Number(shippingAmountPen.toFixed(2))
        : 0;
    const nextGrossTotalPen = addShippingToGross(order.grossTotalPen, addedShippingAmountPen);

    const shippingNote =
      addedShippingAmountPen > 0
        ? ` · Flete agregado: S/ ${addedShippingAmountPen.toFixed(2)}`
        : '';

    const obsText = `Cambio de RT a Envío (${shippingCarrier || 'courier'}) — ${
      previousDocId ? `reemplaza doc BSale ${bsaleDocRef(order, previousDocId)} anulado · ` : ''
    }Dirección: ${trimmedAddress} · Motivo: ${trimmedReason}${shippingNote}`;

    ops.push(
      this.data.orderObservation.create({
        data: {
          orderId: order.id,
          authorName: actorName,
          authorRole: actorRole,
          kind: 'OTRO',
          text: obsText,
        },
      }),
    );

    const updateData: Record<string, any> = {
      documentTypeId: 50,
      ...(hasPositiveShipping ? { shippingServiceVariantId: shippingVariantId } : {}),
      ...(nextGrossTotalPen !== undefined ? { grossTotalPen: nextGrossTotalPen } : {}),
      ...(previousDocId
        ? {
            salesId: nextSalesId,
            bsaleDocumentId: null,
            bsaleSerialNumber: null,
            state: OrderState.VALIDATED,
            errorCode: null,
          }
        : {}),
      reviewContext: {
        resolution: 'convert_rt_to_shipping',
        voidedBsaleDocumentId: previousDocId,
        bsaleVoid: voidOutcome.info,
        shippingCarrier,
        shippingAddress: trimmedAddress,
        shippingDistrict: trimmedDistrict,
        shippingProvince: trimmedProvince,
        shippingAmountPen,
        addedShippingAmountPen,
        reason: trimmedReason,
        resolvedBy: actorName,
        resolvedAt,
      } as any,
    };

    ops.push(
      this.data.orderJournal.update({
        where: { id: order.id },
        data: updateData,
      }),
    );

    const results = await this.data.$transaction(ops);
    const updated = results[results.length - 1];

    try {
      if (typeof (this.data as any).$executeRaw === 'function') {
        await (this.data as any).$executeRaw`
          UPDATE orders_journal
             SET customer_address = ${trimmedAddress},
                 customer_district = COALESCE(${trimmedDistrict}, customer_district),
                 customer_province = COALESCE(${trimmedProvince}, customer_province),
                 shipping_carrier = COALESCE(${shippingCarrier}, shipping_carrier)
           WHERE id = ${order.id}::uuid
        `;
      }
    } catch {
      // Columnas de envío opcionales
    }

    // Fase 2 (T4) — dual-write: documentTypeId/grossTotalPen/salesId/state/
    // errorCode/reviewContext/customer_address/shipping_carrier → orders.
    await this.dualWrite?.syncOrder(order.id);

    try {
      await this.data.auditLog.create({
        data: {
          userId: user?.id ?? null,
          actorRole,
          actionCode: 'ORDER_CONVERTED_RT_TO_SHIPPING',
          targetRef: order.id,
          payloadDiff: {
            orderNumber: order.orderNumber,
            previousDocumentTypeId: 49,
            nextDocumentTypeId: 50,
            voidedBsaleDocumentId: previousDocId,
            bsaleVoid: voidOutcome.info,
            oldSalesId,
            nextSalesId,
            shippingCarrier,
            shippingAddress: trimmedAddress,
            shippingDistrict: trimmedDistrict,
            shippingProvince: trimmedProvince,
            shippingAmountPen,
            addedShippingAmountPen,
            nextGrossTotalPen,
            observationText: obsText,
            reason: trimmedReason,
            resolvedBy: actorName,
            resolvedAt,
          } as any,
          ipAddress: reqIp || '127.0.0.1',
        },
      });
    } catch {
      // Auditoría best-effort
    }

    return updated;
  }
}
