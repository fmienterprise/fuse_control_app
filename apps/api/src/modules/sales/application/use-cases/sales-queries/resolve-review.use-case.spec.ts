import { ResolveSalesReviewUseCase } from './resolve-review.use-case';

/**
 * T55 (S1) — paridad de estados en las 5 escrituras de estado de
 * `resolve-review` (identidad, remover líneas y emitir, aprobar stock
 * físico, cancelar sin emisión y reemplazar variante): la transición que
 * el caso de uso escribe en `orders_journal` debe espejarse a la fila
 * tipada `orders` (mismo espejo T51 que el repositorio central).
 *
 * El doble mantiene journal y `orders` en ESTADO COMPARTIDO: ambas filas
 * parten iguales (REVIEW_REQUIRED/STOCK_SHORTAGE) y el espejo debe
 * mantenerlas iguales tras la resolución. RED previo observado: el journal
 * avanzaba y `orders` se quedaba en el estado anterior — la divergencia
 * viva reportada en producción (journal=COMPLETED vs orders=RECEIVED).
 */
const ORDER_ID = 'ord-review-1';

const makeOrder = (over: Record<string, any> = {}) => ({
  id: ORDER_ID,
  shopifyOrderId: '7009',
  orderNumber: '#1909',
  salesId: 'SHOPIFY-7009',
  state: 'REVIEW_REQUIRED',
  errorCode: 'STOCK_SHORTAGE',
  bsaleDocumentId: null,
  bsaleSerialNumber: null,
  customerName: 'Cliente FUSE',
  grossTotalPen: '100.00',
  reviewContext: null,
  lines: [
    {
      id: 'line-1',
      shopifyVariantId: 'v1',
      bsaleVariantId: 11,
      quantity: 1,
      shopifyUnitPricePen: '60.00',
      allocatedDiscountPen: 0,
      isShippingService: false,
      productName: 'Polera FUSE',
      size: 'M',
    },
    {
      id: 'line-2',
      shopifyVariantId: 'v2',
      bsaleVariantId: 12,
      quantity: 1,
      shopifyUnitPricePen: '40.00',
      allocatedDiscountPen: 0,
      isShippingService: false,
      productName: 'Gorra FUSE',
      size: 'Única',
    },
  ],
  ...over,
});

/** Doble con estado COMPARTIDO journal↔orders (paridad §4.2). */
const makeParityData = (order: any) => {
  const journalRow = { ...order };
  const ordersRow: any = {
    id: 'typed-parity-review',
    salesId: order.salesId,
    state: order.state,
    errorCode: order.errorCode ?? null,
    customerName: order.customerName ?? null,
    bsaleDocumentId: order.bsaleDocumentId ?? null,
    bsaleSerialNumber: order.bsaleSerialNumber ?? null,
    reviewContext: order.reviewContext ?? null,
  };
  const data: any = {
    orderJournal: {
      findUnique: jest.fn(async (args: any) =>
        args?.where?.id === journalRow.id ? { ...journalRow } : null,
      ),
      update: jest.fn(async (args: any) => {
        Object.assign(journalRow, args?.data);
        return { ...journalRow };
      }),
    },
    order: {
      updateMany: jest.fn(async (args: any) => {
        if (args?.where?.salesId !== ordersRow.salesId) return { count: 0 };
        Object.assign(ordersRow, args.data);
        return { count: 1 };
      }),
    },
    orderLine: {
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockImplementation(async (args: any) => ({ ...args.data })),
    },
    orderObservation: { create: jest.fn().mockResolvedValue({ id: 'obs-1' }) },
    auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-1' }) },
    variantMapping: {
      findMany: jest.fn().mockResolvedValue([
        { shopifyVariantId: 'v3', bsaleVariantId: 33, productName: 'Polo Nueva', size: 'L' },
      ]),
    },
    $transaction: jest.fn(async (ops: any[]) => Promise.all(ops)),
  };
  return { data, journalRow, ordersRow };
};

const lookupFor = (order: any) => ({
  findByAnyIdentifier: jest.fn().mockResolvedValue(order),
});

const makeErp = () => ({ addDocumentComment: jest.fn() });

const makeEmit = () => ({
  execute: jest.fn().mockResolvedValue({ processed: 0, results: [] }),
});

const build = (data: any, lookup: any, erp: any, emit: any) =>
  new ResolveSalesReviewUseCase(data as any, lookup as any, erp as any, emit as any);

const user = { id: 'u-1', email: 'op@fuse.pe', fullName: 'Operador', role: 'Op' } as any;

/** Aserción común de paridad: journal y orders quedan IGUALES. */
const expectParity = (
  journalRow: any,
  ordersRow: any,
  data: any,
  expectedState: string,
  expectedError: string | null,
) => {
  expect(journalRow.state).toBe(expectedState);
  expect(journalRow.errorCode).toBe(expectedError);
  // RED previo: `orders` se quedaba en REVIEW_REQUIRED/STOCK_SHORTAGE.
  expect(ordersRow.state).toBe(expectedState);
  expect(ordersRow.errorCode).toBe(expectedError);
  expect(ordersRow.state).toBe(journalRow.state);
  expect(ordersRow.errorCode).toBe(journalRow.errorCode);
  expect(data.order.updateMany).toHaveBeenCalledTimes(1);
  expect(data.order.updateMany).toHaveBeenCalledWith({
    where: { salesId: 'SHOPIFY-7009' },
    data: expect.objectContaining({ state: expectedState, errorCode: expectedError }),
  });
};

describe('ResolveSalesReviewUseCase — paridad de estados journal↔orders (T55 S1)', () => {
  it('identity: la transición a VALIDATED queda espejada en orders', async () => {
    const order = makeOrder();
    const { data, journalRow, ordersRow } = makeParityData(order);
    const useCase = build(data, lookupFor(order), makeErp(), makeEmit());

    const updated: any = await useCase.execute({
      shopifyOrderId: '7009',
      body: { resolution: 'identity', confirmedDniRuc: '72849102', confirmedName: 'María Ríos' },
      user,
      ip: '10.0.0.9',
    });

    // El caso de uso devuelve la MISMA fila del journal (contrato intacto)…
    expect(updated.state).toBe('VALIDATED');
    expect(updated.customerName).toBe('María Ríos');
    expectParity(journalRow, ordersRow, data, 'VALIDATED', null);
  });

  it('remove_lines_and_emit: la transición a VALIDATED queda espejada en orders', async () => {
    const order = makeOrder();
    const { data, journalRow, ordersRow } = makeParityData(order);
    const useCase = build(data, lookupFor(order), makeErp(), makeEmit());

    await useCase.execute({
      shopifyOrderId: '7009',
      body: { action: 'remove_lines_and_emit', removedLineIds: ['line-1'] },
      user,
      ip: '10.0.0.9',
    });

    expect(data.orderLine.deleteMany).toHaveBeenCalledTimes(1);
    expectParity(journalRow, ordersRow, data, 'VALIDATED', null);
  });

  it('approve_physical_stock: la transición a VALIDATED + reviewContext queda espejada en orders', async () => {
    const order = makeOrder();
    const { data, journalRow, ordersRow } = makeParityData(order);
    const useCase = build(data, lookupFor(order), makeErp(), makeEmit());

    await useCase.execute({
      shopifyOrderId: '7009',
      body: { resolution: 'approve_physical_stock', note: 'conteo físico OK' },
      user,
      ip: '10.0.0.9',
    });

    expectParity(journalRow, ordersRow, data, 'VALIDATED', null);
    expect(ordersRow.reviewContext).toEqual(journalRow.reviewContext);
    expect(ordersRow.reviewContext).toEqual(
      expect.objectContaining({ stockOverrideApproved: true }),
    );
  });

  it('cancel_without_emission: FAILED/CANCELLED_NO_STOCK queda espejado en orders', async () => {
    const order = makeOrder();
    const { data, journalRow, ordersRow } = makeParityData(order);
    const emit = makeEmit();
    const useCase = build(data, lookupFor(order), makeErp(), emit);

    await useCase.execute({
      shopifyOrderId: '7009',
      body: { resolution: 'cancel_without_emission', note: 'sin stock' },
      user,
      ip: '10.0.0.9',
    });

    expectParity(journalRow, ordersRow, data, 'FAILED', 'CANCELLED_NO_STOCK');
    expect(data.auditLog.create).toHaveBeenCalledTimes(1);
    expect(emit.execute).not.toHaveBeenCalled();
  });

  it('replace_variant: la transición a VALIDATED queda espejada en orders', async () => {
    const order = makeOrder();
    const { data, journalRow, ordersRow } = makeParityData(order);
    const useCase = build(data, lookupFor(order), makeErp(), makeEmit());

    await useCase.execute({
      shopifyOrderId: '7009',
      body: {
        resolution: 'replace_variant',
        replacements: [{ lineId: 'line-1', newShopifyVariantId: 'v3' }],
      },
      user,
      ip: '10.0.0.9',
    });

    expect(data.orderLine.update).toHaveBeenCalledTimes(1);
    expectParity(journalRow, ordersRow, data, 'VALIDATED', null);
  });
});
