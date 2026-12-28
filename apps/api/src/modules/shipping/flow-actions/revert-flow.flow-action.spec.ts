import { BadRequestException } from '@nestjs/common';
import { RevertFlowAction } from './revert-flow.flow-action';
import { applyUpdateToFixture, typedFromFlowOrder } from './sales-flow-actions.harness';

/**
 * revert-flow: la limpieza del flujo es 100% tipada (contract §4.2 — las
 * columnas del SET son dropeadas) dentro de una sola transacción; el guard
 * de pedido ya despachado rechaza con 400 y `orders_journal` solo conserva
 * el pisón de keep-list `updatedAt`.
 */

const ORDER_ID = 'f8eb8791-f285-4007-afbb-c9b56a828c9f';

const makeOrder = (over: Record<string, any> = {}) => ({
  id: ORDER_ID,
  orderNumber: '#1795',
  bsaleSerialNumber: 'TK08-1100',
  documentTypeId: 50,
  bsaleDocumentId: 20290,
  state: 'COMPLETED',
  errorCode: null,
  shipping_flow_state: 'QUOTE_CONFIRMED',
  shipping_carrier: 'olva',
  shipping_guide_number: null,
  shipping_security_code: null,
  shipping_shalom_clave: null,
  shipping_dispatch_serial: null,
  shipping_dispatch_retry: false,
  delivery_mode: 'courier_branch',
  quote_bulto: 'caja_xs',
  quote_zona: 'lima',
  quote_tariff_pen: 'S/ 13.00',
  ...over,
});

function makeDeps(order: any) {
  const executedSql: string[] = [];
  const prisma: any = {
    $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
      if (!order) return [];
      if (strings.join('?').includes('SELECT id')) {
        return [{ ...order, salesId: 'SALES-REVERT' }];
      }
      return [{ ...order }];
    }),
    $executeRaw: jest.fn(async (strings: TemplateStringsArray, ...args: any[]) => {
      const sql = strings.join('?');
      executedSql.push(sql);
      applyUpdateToFixture(sql, args, order);
      return 1;
    }),
    $transaction: jest.fn(async (cb: (tx: any) => Promise<any>) => cb(prisma)),
    // Fase 4: superficie tipada del espejo writeTypedState + puente legado.
    orderJournal: {
      findFirst: jest.fn().mockImplementation(async () =>
        order ? { ...order, salesId: 'SALES-REVERT' } : null,
      ),
    },
    order: {
      findUnique: jest
        .fn()
        .mockImplementation(async () =>
          order
            ? { id: 'typed-revert', ...typedFromFlowOrder(order), salesId: 'SALES-REVERT' }
            : null,
        ),
      update: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockImplementation(async (args: any) => ({
        id: 'typed-revert',
        ...args?.create,
      })),
    },
    orderShipment: {
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockImplementation(async (args: any) => ({ ...args?.create })),
    },
  };
  const audit: any = { write: jest.fn().mockResolvedValue(undefined) };
  return { prisma, audit, executedSql };
}

describe('RevertFlowAction — revierte el flujo de envío en una transacción', () => {
  it('UPDATE legado limpia el flujo dentro de la transacción y devuelve el estado previo', async () => {
    const { prisma, audit, executedSql } = makeDeps(makeOrder());
    const action = new RevertFlowAction(prisma, audit);

    const result = await action.execute(
      ORDER_ID,
      { reason: 'Rótulo vencido en producción' },
      { id: 'u1', role: 'Sa' } as any,
    );

    expect(result.success).toBe(true);
    expect(result.previousFlowState).toBe('QUOTE_CONFIRMED');
    // Contract §4.2: el legado solo recibe el pisón de keep-list `updatedAt`.
    const legacySql = executedSql.join('\n');
    expect(legacySql).not.toMatch(/shipping_flow_state|shipping_carrier|quote_bulto/);
    expect(legacySql).toContain('"updatedAt"');
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    // Fase 4: la MISMA limpieza se replica al modelo tipado dentro del tx.
    expect(prisma.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          flowState: null,
          carrier: null,
          guideNumber: null,
          deliveryMode: 'courier_branch',
          preparedBy: null,
          quote: null,
        }),
      }),
    );
  });

  it('guard (pedido ya despachado) → 400 y no se escribe nada', async () => {
    const { prisma, audit } = makeDeps(
      makeOrder({ shipping_flow_state: 'DISPATCHED', shipping_dispatch_serial: 'DC01-1' }),
    );
    const action = new RevertFlowAction(prisma, audit);

    await expect(
      action.execute(ORDER_ID, { reason: 'Motivo válido de retroceso' }),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(prisma.orderShipment.upsert).not.toHaveBeenCalled();
  });
});
