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
import { bsaleDocRef } from '../../../domain/bsale-doc-ref';
import { rotateSalesId } from '../../../domain/sales-id-rotation';
import { shippingConversionRejection } from '../../../domain/order-conversion.rules';
import { addShippingToGross } from '../../../domain/shipping-service-totals';
import { SalesOrderLookupService } from './sales-order-lookup.service';
import { BsaleVoidGuardService } from './bsale-void-guard.service';
import { writeTypedState, TypedWriteDb } from '../../dual-write-orders.service';
import { mirrorStateToTypedOrder } from './update-customer-and-emit.use-case';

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

    // T46 (S1, R2.13): UNA sola transacción para el cambio de estado, el
    // espejo tipado y la auditoría — un corte entre ellos ya no puede dejar
    // `orders`/`order_shipments` desincronizados ni la conversión sin su fila
    // de auditoría (antes: espejo y auditoría ejecutados tras el commit).
    return this.data.$transaction(async (tx) => {
      const ops: any[] = [];
      const hasShippingLine =
        Array.isArray(order.lines) && order.lines.some((l: any) => l.isShippingService === true);

      if (hasPositiveShipping && shippingAmountPen !== null && !hasShippingLine) {
        const netUnitValue = Number((shippingAmountPen / 1.18).toFixed(12));
        ops.push(
          tx.orderLine.create({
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
        tx.orderObservation.create({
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
        tx.orderJournal.update({
          where: { id: order.id },
          data: updateData,
        }),
      );

      // Mismo orden que la forma de arreglo: operaciones en secuencia.
      const results: any[] = [];
      for (const op of ops) results.push(await op);
      const updated = results[results.length - 1];

      // T55 (S1): paridad journal → orders DENTRO de la misma transacción
      // (T46): la conversión ya no puede commitearse con `orders` en el
      // estado anterior. Espeja con el mapa compartido la transición que el
      // update de arriba acaba de escribir (la fila tipada vive bajo el
      // salesId leído; la rotación -R1 es del journal).
      await mirrorStateToTypedOrder(tx, order.id, oldSalesId);

      if (typeof (tx as any).$executeRaw === 'function') {
        // Escritura 100% tipada (§4.2): dirección/distrito/provincia →
        // `destination` y courier → `carrier` del satélite; las columnas
        // dropeadas (`customer_address`/`customer_district`/
        // `customer_province`/`shipping_carrier`) ya no se escriben en
        // `orders_journal`. Los campos no provistos conservan el valor vivo
        // (mismo resultado que el COALESCE/CASE del legado de antes).
        // T40 (R2.10): el fallo del espejo SE SUPERFICA al llamador (antes:
        // try/catch best-effort que dejaba `destination`/`carrier` viejos en
        // silencio para siempre). T46 (S1): además corre DENTRO de esta
        // transacción — el espejo se revierte junto al cambio de estado.
        await writeTypedState(tx as unknown as TypedWriteDb, order.id, {
          groups: ['destination', 'carrier'],
          values: {
            ...(shippingCarrier ? { carrier: shippingCarrier } : {}),
            destination: {
              address: trimmedAddress,
              ...(trimmedDistrict ? { district: trimmedDistrict } : {}),
              ...(trimmedProvince ? { province: trimmedProvince } : {}),
            },
          },
        });
      }

      // T46 (S1): auditoría atómica (patrón runWithTransactionalAudit de las
      // acciones de flujo): una conversión ya no puede terminar commiteada
      // SIN su fila de auditoría (antes: try/catch best-effort post-commit).
      await tx.auditLog.create({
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

      return updated;
    });
  }
}
