import { ForbiddenException, BadRequestException } from '@nestjs/common';
import { VoidDispatchAndRevertFlowAction } from './void-dispatch-and-revert.flow-action';
import { applyUpdateToFixture, typedFromFlowOrder } from './sales-flow-actions.harness';

/**
 * void-dispatch-and-revert: anula DC01 en BSale y revierte el flujo en una
 * sola operación; guard de rol (403) y fail-closed cuando BSale rechaza
 * la anulación (400, sin escribir nada). La reversión es 100% tipada
 * (contract §4.2); `orders_journal` solo conserva el pisón de keep-list
 * `updatedAt`.
 */
const ORDER_ID = 'f8eb8791-f285-4007-afbb-c9b56a828c9f';

const makeOrder = (overrides: Record<string, any> = {}) => ({
  id: ORDER_ID,
  orderNumber: '#1795',
  bsaleSerialNumber: 'TK08-1100',
  documentTypeId: 50,
  bsaleDocumentId: 20290,
  state: 'COMPLETED',
  errorCode: null,
  shipping_flow_state: 'DISPATCHED',
  shipping_carrier: 'shalom',
  shipping_guide_number: '109340922',
  shipping_security_code: 'HNK9',
  shipping_shalom_clave: '2212',
  shipping_document_url: 'shipping-docs/guia/4f2c.pdf',
  shipping_emitted_at: new Date('2026-12-21T22:50:54.662Z'),
  shipping_emission_source: 'shalom_pro',
  shipping_ose_id: 'ose-1',
  shipping_dispatch_serial: 'DC01-5251',
  shipping_dispatch_retry: false,
  shipping_tracking_snapshot: { status: 'REGISTERED' },
  quote_bulto: 'caja_xs',
  quote_zona: 'provincia',
  quote_tariff_pen: 'S/ 12.00',
  delivery_mode: 'courier_branch',
  delivery_courier: 'shalom',
  delivery_branch_id: '161',
  delivery_branch_name: 'CHANCAY',
  delivery_branch_address: 'PROL SAN MARTIN 403',
  delivery_branch_department: 'LIMA',
  customer_address: 'PROL SAN MARTIN 403',
  customer_district: 'CHANCAY',
  customer_province: 'LIMA',
  responsibleName: 'FERNANDO',
  responsibleAt: new Date('2026-12-22T00:53:07.734Z'),
  ...overrides,
});

const makeDeps = (order: any, withTransaction = true) => {
  const prisma: any = {
    $queryRaw: jest.fn(async () =>
      order ? [{ ...order, salesId: 'SALES-VOID' }] : [],
    ),
    $executeRaw: jest.fn(async (strings: TemplateStringsArray, ...args: any[]) => {
      applyUpdateToFixture(strings.join('?'), args, order);
      return 1;
    }),
    // Fase 4: superficie tipada del espejo writeTypedState + puente legado.
    orderJournal: {
      findFirst: jest.fn().mockImplementation(async () =>
        order ? { ...order, salesId: 'SALES-VOID' } : null,
      ),
    },
    order: {
      findUnique: jest
        .fn()
        .mockImplementation(async () =>
          order ? { id: 'typed-void', ...typedFromFlowOrder(order), salesId: 'SALES-VOID' } : null,
        ),
      update: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockImplementation(async (args: any) => ({
        id: 'typed-void',
        ...args?.create,
      })),
    },
    orderShipment: {
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockImplementation(async (args: any) => ({ ...args?.create })),
    },
  };
  if (withTransaction) {
    prisma.$transaction = jest.fn(async (cb: (tx: any) => Promise<any>) => cb(prisma));
  }
  const audit: any = { write: jest.fn().mockResolvedValue(undefined) };
  const erp: any = {
    voidDocumentShipping: jest
      .fn()
      .mockResolvedValue({ voidedShippingIds: [11987], alreadyVoided: false }),
  };
  return { prisma, audit, erp };
};

describe('VoidDispatchAndRevertFlowAction — anula DC01 y revierte el flujo (fail-closed)', () => {
  it('anula DC01 en BSale y revierte orders_journal dentro de la transacción', async () => {
    const { prisma, audit, erp } = makeDeps(makeOrder());
    const action = new VoidDispatchAndRevertFlowAction(prisma, audit, erp);

    const res = await action.execute(
      ORDER_ID,
      { reason: 'Paquete nunca salió físicamente de tienda' },
      { id: 'ow1', role: 'Ow' } as any,
    );

    expect(res.success).toBe(true);
    expect(erp.voidDocumentShipping).toHaveBeenCalledTimes(1);
    // Contract §4.2: el legado solo recibe el pisón de keep-list `updatedAt`.
    const legacyWrites = prisma.$executeRaw.mock.calls
      .map((c: any[]) => c[0].join('?'))
      .filter((sql: string) => sql.includes('UPDATE orders_journal'))
      .join('\n');
    expect(legacyWrites).toContain('"updatedAt"');
    expect(legacyWrites).not.toMatch(/shipping_flow_state|shipping_dispatch_serial|quote_bulto/);
    // Fase 4: la MISMA reversión se replica al modelo tipado dentro del tx.
    expect(prisma.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          flowState: null,
          carrier: null,
          guideNumber: null,
          dispatchSerial: null,
          dispatchRetry: false,
          preparedBy: null,
          documentStorageKey: null,
          quote: expect.objectContaining({
            bulto: null,
            zona: null,
            tariffPen: null,
            courier: 'shalom',
          }),
        }),
      }),
    );
  });

  it('rol no autorizado (OPERATOR) → 403 sin llamar a BSale ni escribir nada', async () => {
    const { prisma, audit, erp } = makeDeps(makeOrder());
    const action = new VoidDispatchAndRevertFlowAction(prisma, audit, erp);

    await expect(
      action.execute(ORDER_ID, { reason: 'Despachado por error en almacén' }, {
        id: 'op1',
        role: 'Op',
      } as any),
    ).rejects.toThrow(ForbiddenException);

    expect(erp.voidDocumentShipping).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(prisma.orderShipment.upsert).not.toHaveBeenCalled();
  });

  it('BSale rechaza la anulación → 400 fail-closed sin escribir nada', async () => {
    const { prisma, audit } = makeDeps(makeOrder());
    const erp: any = {
      voidDocumentShipping: jest.fn().mockRejectedValue(new Error('BSALE_HTTP_ERROR: 500')),
    };
    const action = new VoidDispatchAndRevertFlowAction(prisma, audit, erp);

    await expect(
      action.execute(ORDER_ID, { reason: 'Despachado por error en almacén' }, {
        id: 'sa1',
        role: 'Sa',
      } as any),
    ).rejects.toThrow(BadRequestException);

    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(prisma.orderShipment.upsert).not.toHaveBeenCalled();
  });
});
