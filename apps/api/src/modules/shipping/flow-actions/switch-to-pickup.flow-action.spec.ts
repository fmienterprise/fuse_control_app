import { BadRequestException } from '@nestjs/common';
import { SwitchToPickupFlowAction } from './switch-to-pickup.flow-action';
import { applyUpdateToFixture } from './sales-flow-actions.harness';

/**
 * switch-to-pickup: el UPDATE del legado (store_pickup) corre en una sola
 * transacción; el guard de motivo corto rechaza con 400.
 * Fase 4: dentro de la MISMA transacción el cambio se replica al modelo
 * tipado (writeTypedState §4.2) con los valores que el UPDATE persistió.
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
  shipping_flow_state: 'PREPARED',
  shipping_carrier: 'olva',
  shipping_guide_number: null,
  shipping_dispatch_serial: null,
  delivery_mode: 'home_delivery',
  ...over,
});

function makeDeps(order: any) {
  const executedSql: string[] = [];
  const prisma: any = {
    $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
      if (!order) return [];
      if (strings.join('?').includes('SELECT id')) {
        return [{ ...order, salesId: 'SALES-SWITCH-PICKUP' }];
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
    // Fase 4: superficie tipada del espejo writeTypedState.
    order: {
      findUnique: jest
        .fn()
        .mockImplementation(async () =>
          order ? { id: 'typed-switch-pickup', salesId: 'SALES-SWITCH-PICKUP' } : null,
        ),
      update: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockImplementation(async (args: any) => ({
        id: 'typed-switch-pickup',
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

describe('SwitchToPickupFlowAction — cambia el pedido a recojo en tienda', () => {
  it('UPDATE legado fija delivery_mode=store_pickup dentro de la transacción', async () => {
    const { prisma, audit, executedSql } = makeDeps(makeOrder());
    const action = new SwitchToPickupFlowAction(prisma, audit);

    const result = await action.execute(
      ORDER_ID,
      { reason: 'Cliente retira en tienda' },
      { id: 'u1', role: 'Sa' } as any,
    );

    expect(result.success).toBe(true);
    expect(result.deliveryMode).toBe('store_pickup');
    expect(executedSql.some((sql) => sql.includes("delivery_mode = 'store_pickup'"))).toBe(true);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    // Fase 4: el MISMO cambio se replica al modelo tipado dentro del tx.
    expect(prisma.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          deliveryMode: 'store_pickup',
          carrier: 'recojo',
          flowState: null,
          guideNumber: null,
          preparedBy: null,
          destination: null,
        }),
      }),
    );
  });

  it('guard (motivo corto) → 400 y no se escribe nada', async () => {
    const { prisma, audit } = makeDeps(makeOrder());
    const action = new SwitchToPickupFlowAction(prisma, audit);

    await expect(action.execute(ORDER_ID, { reason: 'x' })).rejects.toThrow(BadRequestException);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(prisma.orderShipment.upsert).not.toHaveBeenCalled();
  });
});
