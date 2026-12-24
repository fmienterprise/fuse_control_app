import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { AuditLogWriter } from '../../../shared/infrastructure/audit-log.writer';
import { DualWriteOrdersService } from '../../sales/application/dual-write-orders.service';
import { isOperationalPickup } from '../../../shared/utils/bsale-document-type';
import {
  courierLabel,
  loadSalesFlowOrder,
  SALES_FLOW_STATES,
} from './sales-flow-persistence';
import {
  OLVA_TARIFFS,
  RECOJO_TARIFF,
  SHALOM_TARIFFS,
  officialTariff,
  officialTariffsFor,
} from '../domain/courier-tariffs';

/** Cuerpo de POST /api/sales/orders/:orderId/confirm-quote (T15). */
export interface ConfirmQuoteInput {
  courier?: 'shalom' | 'olva' | 'recojo' | string;
  bulto?: string;
  zona?: string;
  tariffPen?: string | number;
  /** Corrected delivery address persisted for courier guide emission (S4). */
  deliveryAddress?: string;
  /** Olva delivery modality: 'D' (home delivery) or 'O' (Olva Tienda/Agente). */
  olvaDeliveryType?: 'D' | 'O';
  olvaOfficeId?: string;
  olvaOfficeName?: string;
  olvaOfficeAddress?: string;
}

export interface ConfirmQuoteResult {
  success: boolean;
  orderNumber: string;
  shippingFlowState: 'QUOTE_CONFIRMED';
  carrier: string;
  quote: { bulto: string; zona: string; tariffPen: string };
}

const VALID_CARRIERS = new Set(['shalom', 'olva', 'recojo']);
const VALID_ZONAS = new Set(['lima', 'provincia']);
/** Un valor con guion («S/ 13.00 – 18.00», «S/ 9-12») es un RANGO, no un monto. */
const TARIFF_RANGE_RE = /[-–—]/;

/**
 * POST /api/sales/orders/:orderId/confirm-quote
 *
 * Confirma la cotización acordada con el cliente (§2 paso 3 del flujo de
 * envío; en recojo confirma el flete S/ 0.00). Persiste shipping_carrier +
 * los hechos de la cotización (columnas AÑADIDAS quote_*) y deja
 * shipping_flow_state='QUOTE_CONFIRMED'. El estado fiscal NO se toca.
 * Queda auditado QUOTE_CONFIRMED con el payload completo de la cotización.
 */
@Injectable()
export class ConfirmQuoteFlowAction {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogWriter,
    /** Fase 2 (T4) — espejo orders/order_shipments (opcional: tests legados sin él). */
    @Optional() private readonly dualWrite?: DualWriteOrdersService,
  ) {}

  async execute(
    orderId: string,
    body: ConfirmQuoteInput,
    user?: AuthUser,
  ): Promise<ConfirmQuoteResult> {
    const order = await loadSalesFlowOrder(this.prisma, orderId);

    const courier = String(body?.courier ?? '').trim().toLowerCase();
    const bulto = String(body?.bulto ?? '').trim();
    const zona = String(body?.zona ?? '').trim();
    let tariffPen = String(body?.tariffPen ?? '').trim();
    const deliveryAddress = String(body?.deliveryAddress ?? '').trim();
    const olvaDeliveryType =
      courier === 'olva' && (body?.olvaDeliveryType === 'O' || body?.olvaDeliveryType === 'D')
        ? body.olvaDeliveryType
        : undefined;
    const olvaOfficeId = String(body?.olvaOfficeId ?? '').trim();
    const olvaOfficeName = String(body?.olvaOfficeName ?? '').trim();
    const olvaOfficeAddress = String(body?.olvaOfficeAddress ?? '').trim();

    if (!VALID_CARRIERS.has(courier)) {
      throw new BadRequestException("courier inválido: use 'shalom', 'olva' o 'recojo'.");
    }
    if (!bulto) {
      throw new BadRequestException('bulto es obligatorio para confirmar la cotización.');
    }
    if (!VALID_ZONAS.has(zona)) {
      throw new BadRequestException("zona inválida: use 'lima' o 'provincia'.");
    }

    const isRecojo = isOperationalPickup(order.documentTypeId, order.delivery_mode);
    if (isRecojo && courier !== 'recojo') {
      throw new BadRequestException(
        `${order.orderNumber} es recojo en tienda (documento 49): no tiene courier de paquetería.`,
      );
    }
    if (!isRecojo && courier === 'recojo') {
      throw new BadRequestException(
        `${order.orderNumber} es un envío (documento 50): no puede confirmarse como recojo.`,
      );
    }
    if (courier === 'olva' && olvaDeliveryType === 'O' && !olvaOfficeId) {
      throw new BadRequestException(
        'olvaOfficeId es obligatorio para confirmar una cotización Olva a Tienda/Agente.',
      );
    }

    // F5 hallazgo #2 — la tarifa la posee el backend: se deriva de
    // domain/courier-tariffs (recojo → S/ 0.00); sin `tariffPen` en el body
    // (el front ya no envía montos) manda el valor del servidor. El valor
    // del cliente solo se acepta si es la tarifa oficial exacta o una tarifa
    // oficial publicada del mismo courier/bulto; un monto plano alterado se
    // ignora y gana el del servidor (nunca se confía en el dinero del
    // cliente — precedente resolve-review) y un rango no oficial se
    // rechaza con BadRequest honesto.
    const serverTariff =
      courier === 'recojo' ? RECOJO_TARIFF : officialTariff(courier, bulto, zona);
    if (serverTariff === null) {
      const validBultos =
        courier === 'shalom' ? Object.keys(SHALOM_TARIFFS) : Object.keys(OLVA_TARIFFS);
      throw new BadRequestException(
        `bulto inválido para ${courier}: use ${validBultos.map((b) => `'${b}'`).join(', ')}.`,
      );
    }
    if (!tariffPen) {
      tariffPen = serverTariff;
    } else if (tariffPen !== serverTariff) {
      if (TARIFF_RANGE_RE.test(tariffPen)) {
        const officialValues =
          courier === 'recojo' ? [RECOJO_TARIFF] : officialTariffsFor(courier, bulto);
        if (!officialValues.includes(tariffPen)) {
          throw new BadRequestException(
            `tariffPen inválido: «${tariffPen}» no es una tarifa oficial de ${courier} para ${bulto}; use ${officialValues
              .map((v) => `'${v}'`)
              .join(' o ')}.`,
          );
        }
        // Rango oficial publicado del mismo courier/bulto: se conserva tal cual.
      } else {
        tariffPen = serverTariff;
      }
    }

    const officeAddressFallback =
      courier === 'olva' && olvaDeliveryType === 'O'
        ? [olvaOfficeName, olvaOfficeAddress].filter(Boolean).join(' — ')
        : '';
    const effectiveDeliveryAddress = deliveryAddress || officeAddressFallback;

    if (!isRecojo && !effectiveDeliveryAddress && !String(order.customer_address ?? '').trim()) {
      throw new BadRequestException(
        'deliveryAddress es obligatorio para confirmar una cotización de envío.',
      );
    }

    // Only flow/contact columns — never the terminal fiscal `state`.
    // The single UPDATE also keeps legacy quote callers (without an address)
    // working while requiring the corrected address for new shipping quotes.
    if (courier === 'olva' && olvaDeliveryType === 'O') {
      await this.prisma.$executeRaw`
        UPDATE orders_journal
           SET shipping_carrier = ${courier},
               shipping_flow_state = ${SALES_FLOW_STATES.QUOTE_CONFIRMED},
               quote_bulto = ${bulto},
               quote_zona = ${zona},
               quote_tariff_pen = ${tariffPen},
               customer_address = CASE
                 WHEN ${effectiveDeliveryAddress} <> '' THEN ${effectiveDeliveryAddress}
                 ELSE customer_address
               END,
               delivery_mode = 'courier_branch',
               delivery_courier = 'olva',
               delivery_branch_id = ${olvaOfficeId},
               delivery_branch_name = ${olvaOfficeName || null},
               delivery_branch_address = ${olvaOfficeAddress || null}
         WHERE id = ${orderId}::uuid
      `;
    } else if (courier === 'olva' && olvaDeliveryType === 'D') {
      await this.prisma.$executeRaw`
        UPDATE orders_journal
           SET shipping_carrier = ${courier},
               shipping_flow_state = ${SALES_FLOW_STATES.QUOTE_CONFIRMED},
               quote_bulto = ${bulto},
               quote_zona = ${zona},
               quote_tariff_pen = ${tariffPen},
               customer_address = CASE
                 WHEN ${effectiveDeliveryAddress} <> '' THEN ${effectiveDeliveryAddress}
                 ELSE customer_address
               END,
               delivery_mode = 'home_delivery',
               delivery_courier = 'olva',
               delivery_branch_id = NULL,
               delivery_branch_name = NULL,
               delivery_branch_address = NULL
         WHERE id = ${orderId}::uuid
      `;
    } else {
      await this.prisma.$executeRaw`
        UPDATE orders_journal
           SET shipping_carrier = ${courier},
               shipping_flow_state = ${SALES_FLOW_STATES.QUOTE_CONFIRMED},
               quote_bulto = ${bulto},
               quote_zona = ${zona},
               quote_tariff_pen = ${tariffPen},
               customer_address = CASE
                 WHEN ${deliveryAddress} <> '' THEN ${deliveryAddress}
                 ELSE customer_address
               END
         WHERE id = ${orderId}::uuid
      `;
    }

    // Fase 2 (T4) — dual-write: espejo de la cotización recién persistida.
    await this.dualWrite?.syncOrder(orderId);

    await this.audit.write({
      userId: user?.id ?? null,
      actorRole: user?.role || 'Sistema',
      actionCode: 'QUOTE_CONFIRMED',
      targetRef: order.id,
      payloadDiff: {
        orderNumber: order.orderNumber,
        courier,
        bulto,
        zona,
        tariffPen,
        ...(olvaDeliveryType ? { olvaDeliveryType } : {}),
        ...(olvaDeliveryType === 'O'
          ? { olvaOfficeId, ...(olvaOfficeName ? { olvaOfficeName } : {}) }
          : {}),
        text: `Cotización confirmada — ${courierLabel(courier)} · ${bulto} · ${zona} · ${tariffPen}`,
      },
    });

    return {
      success: true,
      orderNumber: order.orderNumber,
      shippingFlowState: 'QUOTE_CONFIRMED',
      carrier: courier,
      quote: { bulto, zona, tariffPen },
    };
  }
}
