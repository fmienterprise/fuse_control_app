import { ResolveSalesReviewUseCase } from './resolve-review.use-case';
import { resolveReviewOrderTotal } from './resolve-review-order-total';

describe('resolve-review-order-total (el servidor es el único dueño del total)', () => {
  let useCase: ResolveSalesReviewUseCase;
  let data: any;
  let lookup: any;
  let bsaleErp: any;
  let emit: any;
  let dualWrite: { syncOrder: jest.Mock };

  const order = {
    id: 'ord-1',
    shopifyOrderId: '7001',
    orderNumber: '#1746',
    salesId: 'SHOPIFY-7001',
    state: 'REVIEW_REQUIRED',
    bsaleDocumentId: null as number | null,
    grossTotalPen: '100.00',
    lines: [
      {
        id: 'line-a',
        isShippingService: false,
        shopifyUnitPricePen: 30,
        quantity: 1,
        allocatedDiscountPen: 0,
      },
      {
        id: 'line-b',
        isShippingService: false,
        shopifyUnitPricePen: 40,
        quantity: 1,
        allocatedDiscountPen: 0,
      },
      {
        id: 'line-ship',
        isShippingService: true,
        shopifyUnitPricePen: 10,
        quantity: 1,
        allocatedDiscountPen: 0,
      },
    ],
  };

  const freshOrder = () => ({ ...order, lines: order.lines.map((l) => ({ ...l })) });

  beforeEach(() => {
    data = {
      orderJournal: {
        update: jest.fn(async ({ data: d }: any) => ({
          id: 'ord-1',
          grossTotalPen: d.grossTotalPen,
          reviewContext: d.reviewContext,
        })),
      },
      orderLine: {
        deleteMany: jest.fn(async () => ({ count: 1 })),
      },
      orderObservation: {
        create: jest.fn(async ({ data: d }: any) => ({ id: 'obs-1', ...d })),
      },
      auditLog: {
        create: jest.fn(async () => ({ id: 'audit-1' })),
      },
      variantMapping: {
        findMany: jest.fn(async () => []),
      },
      $transaction: jest.fn(async (ops: Promise<any>[]) => {
        const results: any[] = [];
        for (const op of ops) results.push(await op);
        return results;
      }),
    };
    lookup = {
      findByAnyIdentifier: jest.fn(async () => freshOrder()),
    };
    bsaleErp = { addDocumentComment: jest.fn() };
    emit = { execute: jest.fn() };
    dualWrite = {
      syncOrder: jest
        .fn()
        .mockResolvedValue({ ok: true, orderAction: 'updated', shipmentAction: 'updated' }),
    };
    useCase = new ResolveSalesReviewUseCase(
      data as any,
      lookup as any,
      bsaleErp as any,
      emit as any,
      dualWrite as any,
    );
  });

  it('dual-write (T4): la resolución persistida espeja orders con el id del pedido', async () => {
    await useCase.execute({
      shopifyOrderId: '7001',
      body: {
        resolution: 'remove_lines_and_emit',
        removedLineIds: ['line-b'],
      } as any,
    });

    expect(data.orderJournal.update).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith('ord-1');
  });

  it.each(['0.01', '99999.99'])(
    'ignora el recalculatedTotalPen adulterado del cliente (%s) y persiste el total del servidor',
    async (tampered) => {
      const body = {
        resolution: 'remove_lines_and_emit',
        removedLineIds: ['line-b'],
        recalculatedTotalPen: tampered,
        bsaleComment: 'Producto eliminado por falta de stock',
      };

      const updated = await useCase.execute({
        shopifyOrderId: '7001',
        body: body as any,
        user: { id: 'u1', fullName: 'Ana Pérez', role: 'Op' } as any,
      });

      // Total del servidor: 100.00 − 40.00 (línea B eliminada) = 60.00
      expect(data.orderJournal.update).toHaveBeenCalledTimes(1);
      const updateArg = data.orderJournal.update.mock.calls[0][0];
      expect(updateArg.data.grossTotalPen).toBe('60.00');
      expect(updateArg.data.reviewContext.recalculatedTotalPen).toBe('60.00');
      // La respuesta devuelve el total recalculado por el servidor
      expect(updated.grossTotalPen).toBe('60.00');
      // La auditoría registra el valor del servidor, nunca el del cliente
      expect(data.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            payloadDiff: expect.objectContaining({ recalculatedTotalPen: '60.00' }),
          }),
        }),
      );
      // Las decisiones de línea sí se aplican
      expect(data.orderLine.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: ['line-b'] }, orderJournalId: 'ord-1' },
      });
      // Emisión y comentario de BSale siguen comportándose igual
      expect(emit.execute).toHaveBeenCalledWith(
        expect.objectContaining({ manual: true }),
      );
      expect(data.orderObservation.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            text: 'Producto eliminado por falta de stock',
          }),
        }),
      );
    },
  );

  it('resuelve sin enviar total en el body (el cliente ya no calcula el monto)', async () => {
    const updated = await useCase.execute({
      shopifyOrderId: '7001',
      body: {
        resolution: 'remove_lines_and_emit',
        removedLineIds: ['line-b'],
      } as any,
    });

    expect(updated.grossTotalPen).toBe('60.00');
    expect(data.orderJournal.update.mock.calls[0][0].data.grossTotalPen).toBe('60.00');
  });

  it('resolveReviewOrderTotal normaliza los ids de línea y jamás lee el total del cliente', () => {
    const result = resolveReviewOrderTotal(freshOrder() as any, {
      removedLineIds: [' line-b ', '', '  '],
      recalculatedTotalPen: '9999.99',
    } as any);

    expect(result.removedLineIds).toEqual(['line-b']);
    expect(result.recalculatedTotalPen).toBe('60.00');
  });

  it('las líneas de envío nunca descuentan del total recalculado', () => {
    const result = resolveReviewOrderTotal(freshOrder() as any, {
      removedLineIds: ['line-ship'],
    } as any);

    expect(result.recalculatedTotalPen).toBe('100.00');
  });
});
