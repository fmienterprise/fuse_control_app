import { CustomerNotificationService } from './customer-notification.service';

function harness(auditRows: any[] = []) {
  const prisma = {
    auditLog: {
      findMany: jest.fn().mockResolvedValue(auditRows),
    },
  };
  const audit = { write: jest.fn().mockResolvedValue(undefined) };
  const shopify = { graphql: jest.fn() };
  const service = new CustomerNotificationService(prisma as any, audit as any);
  // El cliente Shopify es campo de clase (no parámetro de constructor):
  // Nest no puede inyectar un tercer parámetro que no es provider del módulo.
  (service as any).shopify = shopify;
  return { service, prisma, audit, shopify };
}

const order = { id: 'order-1', orderNumber: '#1801', shopifyOrderId: '19061292925028' };

describe('CustomerNotificationService', () => {
  it('dispatches every open fulfillment order with tracking and notifyCustomer=true', async () => {
    const { service, shopify, audit } = harness();
    shopify.graphql
      .mockResolvedValueOnce({
        data: { order: { fulfillmentOrders: { nodes: [{ id: 'fo-open', status: 'OPEN' }, { id: 'fo-closed', status: 'FULFILLED' }] } } },
      })
      .mockResolvedValueOnce({ data: { fulfillmentCreate: { fulfillment: { id: 'fulfillment-1' }, userErrors: [] } } });

    const result = await service.notifyDispatched(order, {
      carrier: 'Olva Courier',
      guideNumber: '3311666',
      trackingUrl: 'https://tracking.olvacourier.com/?q=3311666',
    });

    expect(result).toEqual({ status: 'SENT', fulfillmentId: 'fulfillment-1' });
    // Plantilla propia: Shopify solo acepta un `message` de texto en fulfillmentCreate;
    // debe llevar pedido, courier, guía y enlace de seguimiento.
    const dispatchVars = shopify.graphql.mock.calls[1][1];
    expect(dispatchVars.message).toContain('#1801');
    expect(dispatchVars.message).toContain('Olva Courier');
    expect(dispatchVars.message).toContain('3311666');
    expect(dispatchVars.message).toContain('https://tracking.olvacourier.com/?q=3311666');
    expect(shopify.graphql).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('fulfillmentCreate'),
      expect.objectContaining({
        fulfillment: expect.objectContaining({
          lineItemsByFulfillmentOrder: [{ fulfillmentOrderId: 'fo-open' }],
          notifyCustomer: true,
          trackingInfo: {
            company: 'Olva Courier',
            number: '3311666',
            url: 'https://tracking.olvacourier.com/?q=3311666',
          },
        }),
      }),
    );
    expect(audit.write).toHaveBeenCalledWith(expect.objectContaining({
      actionCode: 'SHOPIFY_CUSTOMER_NOTIFICATION',
      payloadDiff: expect.objectContaining({ kind: 'DISPATCHED', status: 'SENT' }),
    }));
  });

  it('marks pickup lines prepared: Shopify sends the Ready For Pickup email', async () => {
    const { service, shopify } = harness();
    shopify.graphql
      .mockResolvedValueOnce({ data: { order: { fulfillmentOrders: { nodes: [{ id: 'fo-pickup', status: 'OPEN' }] } } } })
      .mockResolvedValueOnce({ data: { fulfillmentOrderLineItemsPreparedForPickup: { userErrors: [] } } });

    const result = await service.notifyReadyForPickup(order);

    expect(result.status).toBe('SENT');
    expect(shopify.graphql).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('fulfillmentOrderLineItemsPreparedForPickup'),
      { input: { lineItemsByFulfillmentOrder: [{ fulfillmentOrderId: 'fo-pickup' }] } },
    );
  });

  it('returns FAILED with Shopify userErrors instead of pretending the email was sent', async () => {
    const { service, shopify, audit } = harness();
    shopify.graphql
      .mockResolvedValueOnce({ data: { order: { fulfillmentOrders: { nodes: [{ id: 'fo-open', status: 'OPEN' }] } } } })
      .mockResolvedValueOnce({ data: { fulfillmentCreate: { fulfillment: null, userErrors: [{ message: 'permission denied' }] } } });

    const result = await service.notifyDispatched(order, { carrier: 'Shalom', guideNumber: '123' });

    expect(result.status).toBe('FAILED');
    expect(result.reason).toContain('permission denied');
    expect(audit.write).toHaveBeenCalledWith(expect.objectContaining({
      payloadDiff: expect.objectContaining({ status: 'FAILED' }),
    }));
  });

  it('does not invent a notification for a BSale-only order without Shopify checkout', async () => {
    const { service, shopify } = harness();

    const result = await service.notifyReadyForPickup({ ...order, shopifyOrderId: null });

    expect(result).toEqual({ status: 'NOT_APPLICABLE', reason: 'SIN_SHOPIFY_ORDER' });
    expect(shopify.graphql).not.toHaveBeenCalled();
  });

  it('usa solo el token OAuth de la app (nunca el SHOPIFY_ADMIN_TOKEN fijo)', async () => {
    const prisma = { auditLog: { findMany: jest.fn().mockResolvedValue([]) } };
    const audit = { write: jest.fn().mockResolvedValue(undefined) };
    const service = new CustomerNotificationService(prisma as any, audit as any);
    // El SHOPIFY_ADMIN_TOKEN fijo quedó inválido al reinstalar la app y el
    // cliente no cae a OAuth: el servicio debe pedir allowAdminToken=false
    // (mismo patrón que el poller de ventas, ya probado en producción).
    expect((service as any).shopify.defaultOptions.allowAdminToken).toBe(false);
  });

  it('does not send the same successful milestone twice', async () => {
    const { service, shopify } = harness([
      { payloadDiff: { kind: 'DISPATCHED', status: 'SENT' } },
    ]);

    const result = await service.notifyDispatched(order, { carrier: 'Shalom', guideNumber: '123' });

    expect(result).toEqual({ status: 'ALREADY_SENT' });
    expect(shopify.graphql).not.toHaveBeenCalled();
  });
});
