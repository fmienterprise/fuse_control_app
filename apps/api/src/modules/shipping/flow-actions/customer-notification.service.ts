import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { AuditLogWriter } from '../../../shared/infrastructure/audit-log.writer';
import { DefaultShopifyGraphqlClient } from '../../../shared/adapters/shopify/shopify-oauth-graphql.client';

export type CustomerNotificationKind = 'READY_FOR_PICKUP' | 'DISPATCHED';
export type CustomerNotificationStatus = 'SENT' | 'FAILED' | 'NOT_APPLICABLE' | 'ALREADY_SENT';

export interface CustomerNotificationResult {
  status: CustomerNotificationStatus;
  reason?: string;
  fulfillmentId?: string;
}

interface NotificationOrder {
  id: string;
  shopifyOrderId?: string | null;
  orderNumber: string;
}

interface DispatchTracking {
  carrier: string;
  guideNumber: string;
  trackingUrl?: string;
}

const FULFILLMENT_ORDERS_QUERY = `
  query CustomerNotificationFulfillmentOrders($id: ID!) {
    order(id: $id) {
      fulfillmentOrders(first: 20) {
        nodes { id status }
      }
    }
  }
`;

const DISPATCH_MUTATION = `
  mutation CustomerNotificationDispatch($fulfillment: FulfillmentInput!, $message: String) {
    fulfillmentCreate(fulfillment: $fulfillment, message: $message) {
      fulfillment { id status }
      userErrors { field message }
    }
  }
`;

/**
 * Texto propio de FUSE dentro del correo de Shopify. La API solo acepta un
 * String de texto plano (sin asunto ni HTML): la plantilla visual sigue
 * siendo la de Shopify; aquí va el mensaje con pedido, courier y guía.
 */
function buildDispatchMessage(orderNumber: string, tracking: DispatchTracking): string {
  const lines = [
    `¡Hola! Tu pedido ${orderNumber} ya fue despachado.`,
    '',
    `Courier: ${tracking.carrier}`,
    `N.º de guía: ${tracking.guideNumber}`,
    ...(tracking.trackingUrl ? [`Seguimiento: ${tracking.trackingUrl}`] : []),
    '',
    'Guarda tu número de guía para seguir tu pedido. Lo recibirás en la dirección registrada en tu compra.',
    '',
    'Gracias por tu compra.',
    '— Equipo FUSE',
  ];
  return lines.join('\n');
}

const PICKUP_MUTATION = `
  mutation CustomerNotificationPickup($input: FulfillmentOrderLineItemsPreparedForPickupInput!) {
    fulfillmentOrderLineItemsPreparedForPickup(input: $input) {
      userErrors { field message }
    }
  }
`;

/** Native Shopify customer email, triggered after the operational action. */
@Injectable()
export class CustomerNotificationService {
  private readonly logger = new Logger(CustomerNotificationService.name);

  // Cliente Shopify construido aquí, NO inyectado por constructor: Nest solo
  // resuelve parámetros que son providers del módulo, y un tercer parámetro
  // con valor por defecto hacía caer el arranque del API entero
  // (UnknownDependenciesException al resolver CustomerNotificationService).
  private readonly shopify = new DefaultShopifyGraphqlClient({
    apiVersion: '2026-10',
    // Solo OAuth de la app (client_credentials): el SHOPIFY_ADMIN_TOKEN fijo
    // quedó inválido al reinstalar/actualizar permisos y el cliente no cae
    // a OAuth si ese token falla (mismo patrón que el poller de ventas).
    allowAdminToken: false,
    scopes: [
      ...String(process.env.SHOPIFY_REQUIRED_SCOPES ?? 'read_orders').split(','),
      'read_merchant_managed_fulfillment_orders',
      'write_merchant_managed_fulfillment_orders',
    ],
  });

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogWriter,
  ) {}

  async notifyReadyForPickup(order: NotificationOrder): Promise<CustomerNotificationResult> {
    if (!order.shopifyOrderId) return this.record(order, 'READY_FOR_PICKUP', { status: 'NOT_APPLICABLE', reason: 'SIN_SHOPIFY_ORDER' });
    return this.run(order, 'READY_FOR_PICKUP', async (fulfillmentOrderIds) => {
      const response = await this.shopify.graphql(PICKUP_MUTATION, {
        input: { lineItemsByFulfillmentOrder: fulfillmentOrderIds.map((fulfillmentOrderId) => ({ fulfillmentOrderId })) },
      });
      this.assertGraphqlSuccess(response, 'fulfillmentOrderLineItemsPreparedForPickup');
      return { status: 'SENT' } as CustomerNotificationResult;
    });
  }

  async notifyDispatched(order: NotificationOrder, tracking: DispatchTracking): Promise<CustomerNotificationResult> {
    if (!order.shopifyOrderId) return this.record(order, 'DISPATCHED', { status: 'NOT_APPLICABLE', reason: 'SIN_SHOPIFY_ORDER' });
    return this.run(order, 'DISPATCHED', async (fulfillmentOrderIds) => {
      const response = await this.shopify.graphql(DISPATCH_MUTATION, {
        message: buildDispatchMessage(order.orderNumber, tracking),
        fulfillment: {
          lineItemsByFulfillmentOrder: fulfillmentOrderIds.map((fulfillmentOrderId) => ({ fulfillmentOrderId })),
          trackingInfo: {
            company: tracking.carrier,
            number: tracking.guideNumber,
            ...(tracking.trackingUrl ? { url: tracking.trackingUrl } : {}),
          },
          notifyCustomer: true,
        },
      });
      const payload = this.assertGraphqlSuccess(response, 'fulfillmentCreate');
      return {
        status: 'SENT',
        fulfillmentId: payload?.fulfillment?.id ?? undefined,
      } as CustomerNotificationResult;
    }, tracking);
  }

  private async run(
    order: NotificationOrder,
    kind: CustomerNotificationKind,
    action: (fulfillmentOrderIds: string[]) => Promise<CustomerNotificationResult>,
    tracking?: DispatchTracking,
  ): Promise<CustomerNotificationResult> {
    if (await this.alreadySent(order.id, kind)) {
      return { status: 'ALREADY_SENT' };
    }
    try {
      const response = await this.shopify.graphql(FULFILLMENT_ORDERS_QUERY, {
        id: `gid://shopify/Order/${order.shopifyOrderId}`,
      });
      if (response.errors?.length) throw new Error(JSON.stringify(response.errors));
      const nodes = response.data?.order?.fulfillmentOrders?.nodes ?? [];
      const ids = nodes
        .filter((node: any) => ['OPEN', 'IN_PROGRESS'].includes(String(node.status)))
        .map((node: any) => String(node.id));
      if (ids.length === 0) throw new Error('NO_OPEN_FULFILLMENT_ORDERS');
      const result = await action(ids);
      return this.record(order, kind, result, tracking);
    } catch (err: any) {
      const reason = String(err?.message || err);
      this.logger.warn(`[CUSTOMER_NOTIFICATION] ${kind} ${order.orderNumber}: ${reason}`);
      return this.record(order, kind, { status: 'FAILED', reason }, tracking);
    }
  }

  private assertGraphqlSuccess(response: any, mutationName: string): any {
    if (response.errors?.length) throw new Error(JSON.stringify(response.errors));
    const payload = response.data?.[mutationName];
    const userErrors = payload?.userErrors ?? [];
    if (userErrors.length > 0) throw new Error(JSON.stringify(userErrors));
    return payload;
  }

  private async alreadySent(orderId: string, kind: CustomerNotificationKind): Promise<boolean> {
    const rows = await this.prisma.auditLog.findMany({
      where: { actionCode: 'SHOPIFY_CUSTOMER_NOTIFICATION', targetRef: orderId },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
    return rows.some((row) => {
      const payload = row.payloadDiff as any;
      return payload?.kind === kind && payload?.status === 'SENT';
    });
  }

  private async record(
    order: NotificationOrder,
    kind: CustomerNotificationKind,
    result: CustomerNotificationResult,
    tracking?: DispatchTracking,
  ): Promise<CustomerNotificationResult> {
    try {
      await this.audit.write({
        userId: null,
        actorRole: 'Sistema',
        actionCode: 'SHOPIFY_CUSTOMER_NOTIFICATION',
        targetRef: order.id,
        payloadDiff: {
          kind,
          orderNumber: order.orderNumber,
          ...result,
          ...(tracking
            ? { carrier: tracking.carrier, guideNumber: tracking.guideNumber, trackingUrl: tracking.trackingUrl ?? null }
            : {}),
        },
        ipAddress: '127.0.0.1',
      });
    } catch {
      // Notification result remains honest even if audit storage is unavailable.
    }
    return result;
  }
}
