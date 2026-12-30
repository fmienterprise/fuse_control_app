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

const makeData = (row: any) => {
  const data: any = {
    row,
    orderJournal: {
      findFirst: jest.fn().mockResolvedValue(row),
      findUnique: jest.fn().mockResolvedValue(row),
      update: jest.fn().mockImplementation(async (args: any) => ({ ...row, ...args?.data })),
    },
    orderLine: { create: jest.fn().mockResolvedValue({ id: 'line-1' }) },
    orderObservation: { create: jest.fn().mockResolvedValue({ id: 'obs-1' }) },
    auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-1' }) },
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
  };
  // Forma dual de `$transaction` (T46): arreglo de operaciones (forma
  // histórica) y callback con handle de transacción (convert atómico). El
  // handle es el MISMO doble, de modo que las aserciones existentes siguen
  // observando cada tienda.
  data.$transaction = jest.fn(async (arg: any) =>
    typeof arg === 'function' ? arg(data) : Promise.all(arg),
  );
  return data;
};

/**
 * T46 (S1, R2.13) — observador de atomicidad: registra cada escritura con
 * la bandera de «transacción abierta» en el instante de la llamada, para
 * probar que el espejo `writeTypedState` y la auditoría ocurren DENTRO de
 * la misma transacción que el cambio de estado (no después del commit).
 */
function instrumentAtomicity(data: any) {
  const events: Array<{ op: string; inTx: boolean }> = [];
  let inTx = false;
  const watch = (obj: any, key: string, op: string) => {
    const original = obj[key];
    obj[key] = jest.fn((...args: any[]) => {
      events.push({ op, inTx });
      return original.apply(obj, args);
    });
  };
  watch(data.orderJournal, 'update', 'orderJournal.update');
  watch(data.order, 'upsert', 'order.upsert');
  watch(data.orderShipment, 'upsert', 'orderShipment.upsert');
  watch(data.auditLog, 'create', 'auditLog.create');
  const runArray = data.$transaction;
  data.$transaction = jest.fn(async (arg: any) => {
    inTx = true;
    try {
      return typeof arg === 'function' ? await arg(data) : await runArray(arg);
    } finally {
      inTx = false;
    }
  });
  return { events };
}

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

  it('T46 (S1): el espejo writeTypedState corre DENTRO de la misma transacción que el cambio de estado (R2.13)', async () => {
    const row = makeOrder();
    const data = makeData(row);
    const { events } = instrumentAtomicity(data);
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

    await useCase.execute({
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

    const idxUpdate = events.findIndex((e) => e.op === 'orderJournal.update');
    expect(idxUpdate).toBeGreaterThanOrEqual(0);
    // El espejo ocurre DESPUÉS del cambio de estado (lee la fila ya escrita)…
    expect(events.findIndex((e) => e.op === 'order.upsert')).toBeGreaterThan(idxUpdate);
    // …y CON la transacción abierta: un corte entre el cambio de estado y el
    // espejo ya no puede dejar `orders`/`order_shipments` desincronizados.
    const mirror = events.filter((e) => e.op === 'order.upsert' || e.op === 'orderShipment.upsert');
    expect(mirror).toEqual([
      { op: 'order.upsert', inTx: true },
      { op: 'orderShipment.upsert', inTx: true },
    ]);
  });

  it('T46 (S1): la auditoría de convert se registra DENTRO de la misma transacción (no best-effort posterior)', async () => {
    const row = makeOrder();
    const data = makeData(row);
    const { events } = instrumentAtomicity(data);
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

    await useCase.execute({
      identifier: '9004',
      body: {
        reason: 'Cliente cambió a envío',
        shippingAddress: 'Av. Los Olivos 123',
        shippingCarrier: 'olva',
      },
      user: { id: 'u1', role: 'Op' } as any,
    });

    // Exactamente una fila de auditoría, emitida con la transacción abierta
    // y después del cambio de estado (antes: try/catch best-effort post-commit).
    expect(events.filter((e) => e.op === 'auditLog.create')).toEqual([
      { op: 'auditLog.create', inTx: true },
    ]);
    expect(events.findIndex((e) => e.op === 'auditLog.create')).toBeGreaterThan(
      events.findIndex((e) => e.op === 'orderJournal.update'),
    );
  });
});
