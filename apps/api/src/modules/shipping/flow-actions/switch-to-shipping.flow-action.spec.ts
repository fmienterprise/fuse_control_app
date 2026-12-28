import { BadRequestException } from '@nestjs/common';
import { SwitchToShippingFlowAction } from './switch-to-shipping.flow-action';
import { applyUpdateToFixture, typedFromFlowOrder } from './sales-flow-actions.harness';

/**
 * switch-to-shipping: el cambio es 100% tipado (contract §4.2 — las
 * columnas del SET son dropeadas) y la auditoría corre en el MISMO tx; el
 * guard de pedido anulado rechaza con 400 y `orders_journal` solo conserva
 * el pisón de keep-list `updatedAt`.
 */

const ORDER_ID = 'f8eb8791-f285-4007-afbb-c9b56a828c9f';

const makeOrder = (over: Record<string, any> = {}) => ({
  id: ORDER_ID,
  orderNumber: '#1795',
  bsaleSerialNumber: 'TK08-1100',
  documentTypeId: 49,
  bsaleDocumentId: 20290,
  state: 'COMPLETED',
  errorCode: null,
  shipping_flow_state: 'PREPARED',
  shipping_dispatch_serial: null,
  delivery_mode: null,
  customer_address: null,
  customer_district: null,
  customer_province: null,
  ...over,
});

function makeDeps(order: any) {
  const executedSql: string[] = [];
  const prisma: any = {
    $queryRaw: jest.fn(async () =>
      order ? [{ ...order, salesId: 'SALES-SWITCH-SHIPPING' }] : [],
    ),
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
        order ? { ...order, salesId: 'SALES-SWITCH-SHIPPING' } : null,
      ),
    },
    order: {
      findUnique: jest
        .fn()
        .mockImplementation(async () =>
          order
            ? {
                id: 'typed-switch-shipping',
                ...typedFromFlowOrder(order),
                salesId: 'SALES-SWITCH-SHIPPING',
              }
            : null,
        ),
      update: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockImplementation(async (args: any) => ({
        id: 'typed-switch-shipping',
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

describe('SwitchToShippingFlowAction — cambia el pedido a envío con override', () => {
  it('fija shipping_override en el modelo tipado y audita en el MISMO tx (legado intacto)', async () => {
    const { prisma, audit, executedSql } = makeDeps(makeOrder());
    const action = new SwitchToShippingFlowAction(prisma, audit);

    const result = await action.execute(
      ORDER_ID,
      { reason: 'Cliente cambió a envío', customerAddress: 'Av. Lima 100' },
      { id: 'u1', role: 'Sa' } as any,
    );

    expect(result.success).toBe(true);
    expect(result.deliveryMode).toBe('shipping_override');
    // Contract §4.2: el legado solo recibe el pisón de keep-list `updatedAt`.
    const legacyWrites = executedSql
      .filter((sql) => sql.includes('UPDATE orders_journal'))
      .join('\n');
    expect(legacyWrites).not.toMatch(/delivery_mode|shipping_flow_state|customer_address/);
    expect(legacyWrites).toContain('"updatedAt"');
    // Auditoría transaccional (INSERT audit_logs en el MISMO tx, no audit.write).
    expect(executedSql.some((sql) => sql.includes('INSERT INTO audit_logs'))).toBe(true);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    // Fase 4: el MISMO cambio se replica al modelo tipado dentro del tx.
    expect(prisma.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          deliveryMode: 'shipping_override',
          carrier: null,
          flowState: null,
          destination: expect.objectContaining({
            address: 'Av. Lima 100',
            district: null,
            province: null,
            branch: null,
          }),
        }),
      }),
    );
  });

  it('guard (pedido ya anulado) → 400 y no se escribe nada', async () => {
    const { prisma, audit } = makeDeps(makeOrder({ state: 'FAILED' }));
    const action = new SwitchToShippingFlowAction(prisma, audit);

    await expect(
      action.execute(ORDER_ID, { reason: 'Cambio cualquiera', customerAddress: 'Av. Lima 100' }),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(prisma.orderShipment.upsert).not.toHaveBeenCalled();
  });
});
