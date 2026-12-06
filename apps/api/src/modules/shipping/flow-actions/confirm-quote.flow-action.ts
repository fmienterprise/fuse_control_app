import { BadRequestException, Injectable } from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { AuditLogWriter } from '../../../shared/infrastructure/audit-log.writer';
import { isPickupDocumentType } from '../../../shared/utils/bsale-document-type';
import {
  courierLabel,
  loadSalesFlowOrder,
  SALES_FLOW_STATES,
} from './sales-flow-persistence';

/** Cuerpo de POST /api/sales/orders/:orderId/confirm-quote (T15). */
export interface ConfirmQuoteInput {
  courier?: 'shalom' | 'olva' | 'recojo' | string;
  bulto?: string;
  zona?: string;
  tariffPen?: string | number;
  /** Corrected delivery address persisted for courier guide emission (S4). */
  deliveryAddress?: string;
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
    const tariffPen = String(body?.tariffPen ?? '').trim();
    const deliveryAddress = String(body?.deliveryAddress ?? '').trim();

    if (!VALID_CARRIERS.has(courier)) {
      throw new BadRequestException("courier inválido: use 'shalom', 'olva' o 'recojo'.");
    }
    if (!bulto) {
      throw new BadRequestException('bulto es obligatorio para confirmar la cotización.');
    }
    if (!VALID_ZONAS.has(zona)) {
      throw new BadRequestException("zona inválida: use 'lima' o 'provincia'.");
    }
    if (!tariffPen) {
      throw new BadRequestException('tariffPen es obligatorio para confirmar la cotización.');
    }

    const isRecojo = isPickupDocumentType(order.documentTypeId);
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
    if (!isRecojo && !deliveryAddress && !String(order.customer_address ?? '').trim()) {
      throw new BadRequestException(
        'deliveryAddress es obligatorio para confirmar una cotización de envío.',
      );
    }

    // Only flow/contact columns — never the terminal fiscal `state`.
    // The single UPDATE also keeps legacy quote callers (without an address)
    // working while requiring the corrected address for new shipping quotes.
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
