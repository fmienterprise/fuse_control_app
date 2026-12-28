import { BadRequestException } from '@nestjs/common';
import { ResolveSalesReviewUseCase } from './resolve-review.use-case';
import { resolveReviewOrderTotal } from './resolve-review-order-total';

describe('resolve-review-order-total (el servidor es el único dueño del total)', () => {
  let useCase: ResolveSalesReviewUseCase;
  let data: any;
  let lookup: any;
  let bsaleErp: any;
  let emit: any;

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
        shopifyVariantId: '67917189087332',
        productName: 'Pant Baggy Ghotwood',
        size: 'M',
      },
      {
        id: 'line-b',
        isShippingService: false,
        shopifyUnitPricePen: 40,
        quantity: 1,
        allocatedDiscountPen: 0,
        shopifyVariantId: '49085207412836',
        productName: 'Hoodie Blackroot Burgundy',
        size: 'S',
      },
      {
        id: 'line-ship',
        isShippingService: true,
        shopifyUnitPricePen: 10,
        quantity: 1,
        allocatedDiscountPen: 0,
        shopifyVariantId: null,
        productName: 'Envío Olva',
        size: null,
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
    useCase = new ResolveSalesReviewUseCase(
      data as any,
      lookup as any,
      bsaleErp as any,
      emit as any,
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
      // A3 (iii): el comentario lo reconstruye el SERVIDOR con su total de
      // centavos; el `bsaleComment` del cliente viaja y se ignora por completo.
      expect(data.orderObservation.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            text: expect.stringContaining('Nuevo total: S/ 60.00'),
          }),
        }),
      );
      const serverComment = data.orderObservation.create.mock.calls[0][0].data.text;
      expect(serverComment).not.toContain('Producto eliminado por falta de stock');
      expect(serverComment).toContain('1x Hoodie Blackroot Burgundy (S)');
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

describe('resolve-review.use-case — cierres A3 (identidad, líneas y comentario)', () => {
  let useCase: ResolveSalesReviewUseCase;
  let data: any;
  let lookup: any;
  let bsaleErp: any;
  let emit: any;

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
        shopifyVariantId: '67917189087332',
        productName: 'Pant Baggy Ghotwood',
        size: 'M',
      },
      {
        id: 'line-b',
        isShippingService: false,
        shopifyUnitPricePen: 40,
        quantity: 1,
        allocatedDiscountPen: 0,
        shopifyVariantId: '49085207412836',
        productName: 'Hoodie Blackroot Burgundy',
        size: 'S',
      },
      {
        id: 'line-ship',
        isShippingService: true,
        shopifyUnitPricePen: 10,
        quantity: 1,
        allocatedDiscountPen: 0,
        shopifyVariantId: null,
        productName: 'Envío Olva',
        size: null,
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
          state: d.state,
          customerDniRuc: d.customerDniRuc,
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
    useCase = new ResolveSalesReviewUseCase(
      data as any,
      lookup as any,
      bsaleErp as any,
      emit as any,
    );
  });

  it('A3(i): identity con DNI/RUC inválido o vacío → 400 CLIENT_DNI_INVALID y NO actualiza', async () => {
    for (const bad of ['123', '   ', '', undefined]) {
      await expect(
        useCase.execute({
          shopifyOrderId: '7001',
          body: { resolution: 'identity', confirmedDniRuc: bad } as any,
        }),
      ).rejects.toThrow('CLIENT_DNI_INVALID');
    }

    expect(data.orderJournal.update).not.toHaveBeenCalled();
    expect(lookup.findByAnyIdentifier).not.toHaveBeenCalled();
  });

  it('A3(i): identity sobre una orden YA emitida (bsaleDocumentId) → 400 ORDER_ALREADY_EMITTED y NO actualiza', async () => {
    lookup.findByAnyIdentifier.mockResolvedValue({
      ...freshOrder(),
      bsaleDocumentId: 65930,
    });

    await expect(
      useCase.execute({
        shopifyOrderId: '7001',
        body: { resolution: 'identity', confirmedDniRuc: '28124510' } as any,
      }),
    ).rejects.toThrow('ORDER_ALREADY_EMITTED');

    expect(data.orderJournal.update).not.toHaveBeenCalled();
  });

  it('A3(i): identity válido → VALIDATED con el DNI normalizado (comportamiento conservado)', async () => {
    const updated = await useCase.execute({
      shopifyOrderId: '7001',
      body: { resolution: 'identity', confirmedDniRuc: ' 28124510 ' } as any,
    });

    expect(data.orderJournal.update).toHaveBeenCalledWith({
      where: { id: 'ord-1' },
      data: expect.objectContaining({
        state: 'VALIDATED',
        customerDniRuc: '28124510',
      }),
    });
    expect(updated.state).toBe('VALIDATED');
  });

  it('A3(ii): remove_lines_and_emit sin ninguna línea marcada → 400 MISSING_REMOVALS sin tocar datos', async () => {
    await expect(
      useCase.execute({
        shopifyOrderId: '7001',
        body: { resolution: 'remove_lines_and_emit', removedLineIds: [] } as any,
      }),
    ).rejects.toThrow('MISSING_REMOVALS');
    await expect(
      useCase.execute({
        shopifyOrderId: '7001',
        body: { resolution: 'remove_lines_and_emit' } as any,
      }),
    ).rejects.toThrow('MISSING_REMOVALS');

    expect(data.orderLine.deleteMany).not.toHaveBeenCalled();
    expect(data.orderJournal.update).not.toHaveBeenCalled();
    expect(emit.execute).not.toHaveBeenCalled();
  });

  it('A3(ii): remove_lines_and_emit que elimina TODOS los productos (queda 0) → 400 ALL_LINES_REMOVED sin tocar datos', async () => {
    await expect(
      useCase.execute({
        shopifyOrderId: '7001',
        body: {
          resolution: 'remove_lines_and_emit',
          removedLineIds: ['line-a', 'line-b'],
        } as any,
      }),
    ).rejects.toThrow('ALL_LINES_REMOVED');

    expect(data.orderLine.deleteMany).not.toHaveBeenCalled();
    expect(data.orderJournal.update).not.toHaveBeenCalled();
    expect(data.orderObservation.create).not.toHaveBeenCalled();
    expect(emit.execute).not.toHaveBeenCalled();
  });

  it('A3(iii): el comentario de BSale se reconstruye en el SERVIDOR con la matemática de centavos', async () => {
    await useCase.execute({
      shopifyOrderId: '7001',
      body: {
        resolution: 'remove_lines_and_emit',
        removedLineIds: ['line-b'],
        // Adulteraciones del cliente: jamás deben llegar al comentario
        recalculatedTotalPen: '99999.99',
        bsaleComment: 'Nuevo total: S/ 99999.99',
        note: 'Ajuste acordado con la clienta',
      } as any,
      user: { id: 'u1', fullName: 'Ana Pérez', role: 'Op' } as any,
    });

    // El total persistido sigue siendo el del servidor: 100.00 − 40.00 = 60.00
    const updateArg = data.orderJournal.update.mock.calls[0][0];
    expect(updateArg.data.grossTotalPen).toBe('60.00');

    // El comentario reconstruido lleva el dígito del SERVIDOR y la nota:
    const created = data.orderObservation.create.mock.calls[0][0].data;
    expect(created.text).toBe(
      'Viene de Shopify #1746 — producto(s) eliminado(s) por falta de stock: ' +
        '1x Hoodie Blackroot Burgundy (S). Nuevo total: S/ 60.00 — Ajuste acordado con la clienta',
    );
    expect(created.text).not.toContain('99999.99');
    expect(updateArg.data.reviewContext.bsaleComment).toBe(created.text);

    // Si la orden ya tiene comprobante, el MISMO comentario va a BSale
    expect(bsaleErp.addDocumentComment).not.toHaveBeenCalled();
    expect(emit.execute).toHaveBeenCalledWith(expect.objectContaining({ manual: true }));
  });
});
