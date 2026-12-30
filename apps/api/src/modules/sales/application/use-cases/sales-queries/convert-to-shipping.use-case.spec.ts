import { ConvertSalesOrderToShippingUseCase } from './convert-to-shipping.use-case';
import { applyUpdateToFixture } from '../../../../shipping/flow-actions/sales-flow-actions.harness';

/**
 * Fase 4 (T6) — espejo tipado de convert-to-shipping: la dirección/distrito/
 * provincia/carrier persistidos en el legado (COALESCE resuelto en origen) se
 * replican al modelo tipado (destination + carrier §4.2) con el MISMO valor.
 */
const ORDER_ID = 'ord-conv-shipping-1';

const makeOrder = (over: Record<string, any> = {}) => ({
  id: ORDER_ID,
  shopifyOrderId: '9004',
  orderNumber: '#1804',
  salesId: 'SHOPIFY-9004',
  documentTypeId: 49,
  bsaleDocumentId: null,
  bsaleSerialNumber: null,
  state: 'VALIDATED',
  errorCode: null,
  customerName: 'Cliente FUSE',
  customerDniRuc: '61137172',
  grossTotalPen: '100.00',
  lines: [],
  customer_address: null,
  customer_district: null,
  customer_province: null,
  shipping_carrier: null,
  ...over,
});

const makeData = (row: any) => ({
  row,
  orderJournal: {
    findFirst: jest.fn().mockResolvedValue(row),
    findUnique: jest.fn().mockResolvedValue(row),
    update: jest.fn().mockImplementation(async (args: any) => ({ ...row, ...args?.data })),
  },
  orderLine: { create: jest.fn().mockResolvedValue({ id: 'line-1' }) },
  orderObservation: { create: jest.fn().mockResolvedValue({ id: 'obs-1' }) },
  auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-1' }) },
  $transaction: jest.fn(async (ops: any[]) => Promise.all(ops)),
  $executeRaw: jest.fn(async (strings: TemplateStringsArray, ...args: any[]) => {
    applyUpdateToFixture(strings.join('?'), args, row);
    return 1;
  }),
  $queryRaw: jest.fn(async () => [{ ...row }]),
  order: {
    findUnique: jest.fn().mockResolvedValue(null),
    update: jest.fn().mockResolvedValue({}),
    upsert: jest
      .fn()
      .mockImplementation(async (args: any) => ({ id: 'typed-conv-ship', ...args?.create })),
  },
  orderShipment: {
    findUnique: jest.fn().mockResolvedValue(null),
    update: jest.fn().mockResolvedValue({}),
    upsert: jest.fn().mockImplementation(async (args: any) => ({ ...args?.create })),
  },
});

describe('ConvertSalesOrderToShippingUseCase — espejo tipado Fase 4 (writeTypedState)', () => {
  it('persiste la dirección en el legado Y replica destination/carrier al modelo tipado', async () => {
    const row = makeOrder();
    const data = makeData(row);
    const lookup = { findByAnyIdentifier: jest.fn().mockResolvedValue(row) };
    const voidGuard = {
      resolveBsaleVoidForChange: jest.fn().mockResolvedValue({ previousDocId: null, info: null }),
    };
    const shippingVariants = { resolveShippingVariantId: jest.fn().mockReturnValue(453) };
    const useCase = new ConvertSalesOrderToShippingUseCase(
      data as any,
      lookup as any,
      voidGuard as any,
      shippingVariants as any,
    );

    const result = await useCase.execute({
      identifier: '9004',
      body: {
        reason: 'Cliente cambió a envío',
        shippingAddress: 'Av. Los Olivos 123',
        shippingDistrict: 'Los Olivos',
        shippingProvince: 'Lima',
        shippingCarrier: 'olva',
      },
      user: { id: 'u1', role: 'Op' } as any,
    });

    expect(result.documentTypeId).toBe(50);
    // Contract §4.2: sin escritura legada — customer_address/shipping_carrier
    // son columnas dropeadas y la conversión vive 100% en el tipado.
    expect(data.$executeRaw).not.toHaveBeenCalled();
    // Tipado: el satélite lleva los MISMOS valores persistidos.
    expect(data.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          carrier: 'olva',
          destination: expect.objectContaining({
            address: 'Av. Los Olivos 123',
            district: 'Los Olivos',
            province: 'Lima',
          }),
        }),
      }),
    );
    expect(data.order.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { salesId: 'SHOPIFY-9004' } }),
    );
  });

  it('T40 (R2.10): un fallo del espejo tipado writeTypedState SE SUPERFICA (no se traga en silencio)', async () => {
    const row = makeOrder();
    const data = makeData(row);
    // La lectura de la fila legada dentro del espejo falla: antes el try/catch
    // best-effort lo tragaba y `order_shipments.carrier`/`destination`
    // quedaban viejos para siempre sin que nadie se enterara.
    data.$queryRaw.mockRejectedValue(new Error('MIRROR_WRITE_FAILED: order_shipments no disponible'));
    const lookup = { findByAnyIdentifier: jest.fn().mockResolvedValue(row) };
    const voidGuard = {
      resolveBsaleVoidForChange: jest.fn().mockResolvedValue({ previousDocId: null, info: null }),
    };
    const shippingVariants = { resolveShippingVariantId: jest.fn().mockReturnValue(453) };
    const useCase = new ConvertSalesOrderToShippingUseCase(
      data as any,
      lookup as any,
      voidGuard as any,
      shippingVariants as any,
    );

    await expect(
      useCase.execute({
        identifier: '9004',
        body: {
          reason: 'Cliente cambió a envío',
          shippingAddress: 'Av. Los Olivos 123',
        },
        user: { id: 'u1', role: 'Op' } as any,
      }),
    ).rejects.toThrow('MIRROR_WRITE_FAILED');
  });
});
