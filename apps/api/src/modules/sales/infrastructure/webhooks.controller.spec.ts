import { UnauthorizedException } from '@nestjs/common';
import { WebhooksController } from './webhooks.controller';
import { IngestPaidOrderUseCase } from '../application/use-cases/ingest-paid-order.use-case';

/**
 * HU-004 — Captura REAL de descuentos de checkout en el webhook orders/paid.
 * Sin esto, order_lines.allocatedDiscountPen queda en 0 y los pedidos con
 * descuento terminan en ORDER_TOTAL_NOT_REPRESENTABLE.
 */
describe('WebhooksController (HU-004 — descuentos reales del webhook)', () => {
  let controller: WebhooksController;
  let ingest: { execute: jest.Mock };

  beforeEach(() => {
    // El endpoint exige SHOPIFY_WEBHOOK_SECRET configurado: sin él responde 503
    // (no se puede verificar la firma). El spec lo provee explícitamente.
    process.env.SHOPIFY_WEBHOOK_SECRET = 'spec-webhook-secret';
    ingest = { execute: jest.fn().mockResolvedValue({ success: true, salesId: 'SHOPIFY-1' }) };
    controller = new WebhooksController(ingest as unknown as IngestPaidOrderUseCase);
  });

  const requestWith = (body: any) =>
    ({ body, rawBody: Buffer.from(JSON.stringify(body)) }) as any;

  const payloadWith = (lineItem: any) => ({
    id: 6190482190,
    name: '#1620',
    financial_status: 'paid',
    cancelled_at: null,
    total_price: '96.15',
    line_items: [lineItem],
  });

  it('suma discount_allocations de la línea hacia discountPen', async () => {
    await controller.handleOrdersPaid(
      requestWith(
        payloadWith({
          variant_id: 48879461826660,
          quantity: 1,
          price: '99.00',
          discount_allocations: [{ amount: '2.85' }, { amount: '0.00' }],
        }),
      ),
    );

    expect(ingest.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        lineItems: [expect.objectContaining({ shopifyVariantId: '48879461826660', discountPen: '2.85' })],
      }),
    );
  });

  it('cae a total_discount cuando el webhook no trae discount_allocations', async () => {
    await controller.handleOrdersPaid(
      requestWith(payloadWith({ variant_id: 1, quantity: 1, price: '19.32', total_discount: '19.32' })),
    );

    expect(ingest.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        lineItems: [expect.objectContaining({ discountPen: '19.32' })],
      }),
    );
  });

  it('persiste 0.00 cuando la línea no tiene ningún descuento', async () => {
    await controller.handleOrdersPaid(
      requestWith(payloadWith({ variant_id: 1, quantity: 1, price: '159.00' })),
    );

    expect(ingest.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        lineItems: [expect.objectContaining({ discountPen: '0.00' })],
      }),
    );
  });

  describe('verificación de firma (fail-safe)', () => {
    const originalNodeEnv = process.env.NODE_ENV;

    afterEach(() => {
      if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalNodeEnv;
    });

    it('rechaza con 401 un webhook sin firma cuando NODE_ENV no está definido', async () => {
      delete process.env.NODE_ENV;

      await expect(
        controller.handleOrdersPaid(
          requestWith(payloadWith({ variant_id: 1, quantity: 1, price: '19.32' })),
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(ingest.execute).not.toHaveBeenCalled();
    });

    it('rechaza con 401 un webhook sin firma cuando NODE_ENV tiene un valor desconocido', async () => {
      process.env.NODE_ENV = 'prod';

      await expect(
        controller.handleOrdersPaid(
          requestWith(payloadWith({ variant_id: 1, quantity: 1, price: '19.32' })),
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(ingest.execute).not.toHaveBeenCalled();
    });

    it('verifica la firma también en development si el webhook trae encabezado', async () => {
      process.env.NODE_ENV = 'development';

      await expect(
        controller.handleOrdersPaid(
          requestWith(payloadWith({ variant_id: 1, quantity: 1, price: '19.32' })),
          'firma-invalida',
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(ingest.execute).not.toHaveBeenCalled();
    });
  });

  it('address2 es dirección normal: NO clasifica recojo por su texto', async () => {
    // El cliente ya no escribe «Recojo/Shalom/Olva» en Address2 (solo su
    // referencia: casa, apartamento…). La modalidad sale del título real del
    // método de envío; sin título → fallback ENVIO LIMA de siempre. La
    // dirección se rellena con Address1 y sigue su cálculo con esos datos.
    await controller.handleOrdersPaid(
      requestWith({
        ...payloadWith({ variant_id: 1, quantity: 1, price: '10.00' }),
        shipping_address: {
          address1: 'Av. Las Rosas 123',
          address2: 'Recojo en tienda, casa de rejas negras',
          city: 'Los Olivos',
          province: 'Lima',
        },
      }),
    );

    expect(ingest.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        shippingTitle: 'ENVIO LIMA',
        customerAddress: 'Av. Las Rosas 123',
      }),
    );
  });

  it('card de retiro: pasa título y código de la línea de retiro como señal de recojo', async () => {
    await controller.handleOrdersPaid(
      requestWith({
        ...payloadWith({ variant_id: 1, quantity: 1, price: '357.00' }),
        shipping_lines: [
          { title: 'Calle Manuel Ascencio Segura 307, Lima, PE-LMA', code: 'RETIRO_EN_TIENDA', price: '0.00' },
        ],
      }),
    );

    expect(ingest.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        shippingTitle: 'Calle Manuel Ascencio Segura 307, Lima, PE-LMA',
        shippingCode: 'RETIRO_EN_TIENDA',
      }),
    );
  });

  it('pasa la nota del pedido (note) como shopifyNote', async () => {
    await controller.handleOrdersPaid(
      requestWith({ ...payloadWith({ variant_id: 1, quantity: 1, price: '10.00' }), note: 'Dejar con el vigilante' }),
    );

    expect(ingest.execute).toHaveBeenCalledWith(
      expect.objectContaining({ shopifyNote: 'Dejar con el vigilante' }),
    );
  });
});
