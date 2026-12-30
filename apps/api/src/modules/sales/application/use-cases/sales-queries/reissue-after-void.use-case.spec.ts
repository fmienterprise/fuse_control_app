import { ReissueSalesOrderUseCase } from './reissue-after-void.use-case';

/**
 * T40 (R2.17) — reissue-after-void: la auditoría ORDER_REISSUED_AFTER_VOID
 * debe viajar en la MISMA `$transaction` que las escrituras de estado (antes
 * era best-effort POST-commit: una re-emisión fiscal podía quedar sin fila de
 * auditoría). El contenido de la auditoría y el camino de rechazo del void
 * guard se conservan idénticos.
 */
const ORDER_ID = 'ord-reissue-1';

const makeOrder = (over: Record<string, any> = {}) => ({
  id: ORDER_ID,
  shopifyOrderId: '19061292925028',
  orderNumber: '#1747',
  salesId: 'SHOPIFY-19061292925028',
  bsaleDocumentId: 18200,
  state: 'FAILED',
  errorCode: 'BSALE_VOIDED',
  lines: [{ id: 'line-1', shopifyVariantId: '67917263011940', bsaleVariantId: 1555 }],
  ...over,
});

/** Doble con ops identificables por `__op` (convención de sales.controller.spec). */
const makeData = (order: any) => ({
  orderJournal: {
    findFirst: jest.fn().mockResolvedValue(order),
    update: jest.fn((args: any) => ({ __op: 'journal_update', ...args })),
  },
  orderLine: {
    update: jest.fn((args: any) => ({ __op: 'line_update', ...args })),
  },
  orderObservation: {
    create: jest.fn((args: any) => ({ __op: 'obs_create', ...args })),
  },
  auditLog: {
    create: jest.fn((args: any) => ({ __op: 'audit_create', ...args })),
  },
  variantMapping: {
    findMany: jest.fn().mockResolvedValue([]),
  },
  $transaction: jest.fn(async (ops: any[]) => Promise.all(ops)),
});

const build = (data: any, voidGuard: any, emit: any = { execute: jest.fn().mockResolvedValue({ processed: 0, results: [] }) }) =>
  new ReissueSalesOrderUseCase(data as any, voidGuard as any, emit as any);

const user = { id: 'user-uuid-9', role: 'Sa' } as any;

/**
 * T55 (S1) — doble con estado COMPARTIDO journal↔orders para la paridad de
 * estados: ambas filas parten iguales (FAILED/BSALE_VOIDED) y el espejo
 * debe mantenerlas iguales tras la re-emisión.
 */
const makeParityData = (order: any) => {
  const data: any = makeData(order);
  const journalRow = { ...order };
  const ordersRow: any = {
    id: 'typed-parity-reissue',
    salesId: order.salesId,
    state: order.state,
    errorCode: order.errorCode ?? null,
    customerName: order.customerName ?? null,
    bsaleDocumentId: order.bsaleDocumentId ?? null,
    bsaleSerialNumber: order.bsaleSerialNumber ?? null,
    reviewContext: null,
  };
  data.orderJournal.findUnique = jest.fn(async (args: any) =>
    args?.where?.id === journalRow.id ? { ...journalRow } : null,
  );
  const baseUpdate = data.orderJournal.update;
  data.orderJournal.update = jest.fn(async (args: any) => {
    const res = await baseUpdate(args);
    Object.assign(journalRow, args?.data);
    return res;
  });
  data.order = {
    updateMany: jest.fn(async (args: any) => {
      if (args?.where?.salesId !== ordersRow.salesId) return { count: 0 };
      Object.assign(ordersRow, args.data);
      return { count: 1 };
    }),
  };
  return { data, journalRow, ordersRow };
};

describe('ReissueSalesOrderUseCase — auditoría transaccional (T40 R2.17)', () => {
  it('T55 (S1): la transición a VALIDATED de la re-emisión queda espejada en orders (paridad journal↔orders)', async () => {
    const row = makeOrder();
    const { data, journalRow, ordersRow } = makeParityData(row);
    const voidGuard = {
      resolveBsaleVoidForChange: jest.fn().mockResolvedValue({ previousDocId: 18200, info: null }),
    };
    const useCase = build(data, voidGuard);

    await useCase.execute({
      identifier: '19061292925028',
      body: { reason: 'Prenda perdida; cliente cambia de producto' },
      user,
      ip: '10.0.0.8',
    });

    // El journal SÍ ejecutó la transición (VALIDATED + salesId rotado)…
    expect(journalRow.state).toBe('VALIDATED');
    expect(journalRow.salesId).toBe('SHOPIFY-19061292925028-R1');
    // …y el tipado debe quedar IGUAL. RED previo: `orders` seguía en
    // FAILED/BSALE_VOIDED (la divergencia viva de producción).
    expect(ordersRow.state).toBe('VALIDATED');
    expect(ordersRow.errorCode).toBe(journalRow.errorCode);
    expect(ordersRow.state).toBe(journalRow.state);
    expect(data.order.updateMany).toHaveBeenCalledTimes(1);
    expect(data.order.updateMany).toHaveBeenCalledWith({
      where: { salesId: 'SHOPIFY-19061292925028' },
      data: expect.objectContaining({ state: 'VALIDATED', errorCode: null }),
    });
  });

  it('escribe ORDER_REISSUED_AFTER_VOID en la MISMA $transaction que las escrituras de estado', async () => {
    const row = makeOrder();
    const data = makeData(row);
    const voidGuard = {
      resolveBsaleVoidForChange: jest.fn().mockResolvedValue({ previousDocId: 18200, info: null }),
    };
    const useCase = build(data, voidGuard);

    await useCase.execute({
      identifier: '19061292925028',
      body: { reason: 'Prenda perdida; cliente cambia de producto' },
      user,
      ip: '10.0.0.8',
    });

    expect(data.$transaction).toHaveBeenCalledTimes(1);
    const ops = data.$transaction.mock.calls[0][0] as any[];
    // Estado Y auditoría son ops del MISMO arreglo transaccional.
    expect(ops.some((op) => op?.__op === 'journal_update')).toBe(true);
    expect(ops.some((op) => op?.__op === 'audit_create')).toBe(true);
    expect(ops.some((op) => op?.__op === 'obs_create')).toBe(true);
    // La auditoría no se escribe fuera de la transacción: una sola invocación,
    // construida como op del tx.
    expect(data.auditLog.create).toHaveBeenCalledTimes(1);
    // El resultado devuelto sigue siendo la fila de la orden actualizada.
    expect(ops[ops.length - 1]?.__op).toBe('journal_update');
  });

  it('conserva el contenido de la auditoría ORDER_REISSUED_AFTER_VOID (happy path idéntico)', async () => {
    const row = makeOrder();
    const data = makeData(row);
    const voidGuard = {
      resolveBsaleVoidForChange: jest.fn().mockResolvedValue({ previousDocId: 18200, info: null }),
    };
    const useCase = build(data, voidGuard);

    const result = await useCase.execute({
      identifier: '19061292925028',
      body: { reason: 'Prenda perdida; cliente cambia de producto' },
      user,
      ip: '10.0.0.8',
    });

    expect(data.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'user-uuid-9',
        actorRole: 'Sa',
        actionCode: 'ORDER_REISSUED_AFTER_VOID',
        targetRef: ORDER_ID,
        ipAddress: '10.0.0.8',
        payloadDiff: expect.objectContaining({
          orderNumber: '#1747',
          voidedBsaleDocumentId: 18200,
          oldSalesId: 'SHOPIFY-19061292925028',
          nextSalesId: 'SHOPIFY-19061292925028-R1',
          reason: 'Prenda perdida; cliente cambia de producto',
          resolvedBy: 'Sa',
        }),
      }),
    });
    // La rotación de salesId y la observación siguen intactas.
    expect(data.orderJournal.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: ORDER_ID },
        data: expect.objectContaining({
          salesId: 'SHOPIFY-19061292925028-R1',
          state: 'VALIDATED',
        }),
      }),
    );
    expect(result.order.data.salesId).toBe('SHOPIFY-19061292925028-R1');
  });

  it('si la verificación de anulación falla: sin $transaction, sin auditoría y sin mutación (comportamiento previo)', async () => {
    const row = makeOrder();
    const data = makeData(row);
    const voidGuard = {
      resolveBsaleVoidForChange: jest
        .fn()
        .mockRejectedValue(new Error('BSALE_VOID_VERIFICATION_UNAVAILABLE: red caída')),
    };
    const useCase = build(data, voidGuard);

    await expect(
      useCase.execute({
        identifier: '19061292925028',
        body: { reason: 'Pérdida física' },
        user,
      }),
    ).rejects.toThrow(/BSALE_VOID_VERIFICATION_UNAVAILABLE/);

    expect(data.$transaction).not.toHaveBeenCalled();
    expect(data.auditLog.create).not.toHaveBeenCalled();
    expect(data.orderJournal.update).not.toHaveBeenCalled();
    expect(data.orderObservation.create).not.toHaveBeenCalled();
  });
});
