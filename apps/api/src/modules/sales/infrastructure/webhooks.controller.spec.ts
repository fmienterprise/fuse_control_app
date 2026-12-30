import { UnauthorizedException } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as crypto from 'node:crypto';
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

/**
 * R2.8 — El HMAC de Shopify se calcula SOBRE LOS BYTES QUE LLEGARON, no sobre
 * una re-serialización de `req.body`. Si el body se re-serializa, cualquier
 * diferencia de bytes (escapes unicode, formato de números) invalida la firma
 * de un pedido YA PAGADO y el webhook lo rechaza en silencio (pérdida de
 * pedidos). El rawBody real solo llega a `req.rawBody` si el bootstrap de Nest
 * lo habilita (`NestFactory.create(AppModule, { rawBody: true })`).
 */
describe('R2.8 — HMAC sobre el rawBody real (no la re-serialización)', () => {
  let controller: WebhooksController;
  let ingest: { execute: jest.Mock };
  const secret = 'spec-webhook-secret';

  // Bytes TAL COMO Shopify los envía: nota con escape unicode literal `\u00e9`.
  const rawBytes = Buffer.from(
    '{"id":6190482190,"name":"#1620","financial_status":"paid","note":"caf\\u00e9","line_items":[]}',
    'utf8',
  );
  const parsedBody = JSON.parse(rawBytes.toString('utf8'));
  // Re-serialización (lo que el fallback `Buffer.from(JSON.stringify(req.body))` produciría).
  const reserialized = Buffer.from(JSON.stringify(parsedBody), 'utf8');

  const hmacOf = (buf: Buffer) =>
    crypto.createHmac('sha256', secret).update(buf).digest('base64');

  const rawRequest = (rawBody: Buffer) => ({ body: parsedBody, rawBody }) as any;

  beforeEach(() => {
    process.env.SHOPIFY_WEBHOOK_SECRET = secret;
    ingest = { execute: jest.fn().mockResolvedValue({ success: true, salesId: 'SHOPIFY-1' }) };
    controller = new WebhooksController(ingest as unknown as IngestPaidOrderUseCase);
  });

  it('el bootstrap de Nest habilita rawBody: true (sin esto req.rawBody nunca llega)', () => {
    const mainTs = readFileSync(join(__dirname, '..', '..', '..', 'main.ts'), 'utf8');
    expect(mainTs).toMatch(/NestFactory\.create\(\s*AppModule,\s*\{[^}]*rawBody:\s*true/);
  });

  it('el rawBody real difiere de la re-serialización (precondición del escenario)', () => {
    // Si estos bytes no difirieran, el test no distinguiría rawBody de re-serialización.
    expect(rawBytes.equals(reserialized)).toBe(false);
    expect(parsedBody.note).toBe('café');
  });

  it('firma VÁLIDA sobre los bytes exactos del rawBody → el pedido se ingiere', async () => {
    const result = await controller.handleOrdersPaid(rawRequest(rawBytes), hmacOf(rawBytes));

    expect(result.status).toBe('OK');
    expect(ingest.execute).toHaveBeenCalledWith(
      expect.objectContaining({ shopifyOrderId: '6190482190' }),
    );
  });

  it('firma calculada sobre la RE-SERIALIZACIÓN (bytes distintos) → 401 y NO ingiere', async () => {
    await expect(
      controller.handleOrdersPaid(rawRequest(rawBytes), hmacOf(reserialized)),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(ingest.execute).not.toHaveBeenCalled();
  });
});
