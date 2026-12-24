import { BadRequestException } from '@nestjs/common';
import { SwitchToShippingFlowAction } from './switch-to-shipping.flow-action';

/**
 * Fase 2 (T4) — switch-to-shipping: el UPDATE del legado y el espejo
 * orders/order_shipments corren en el MISMO tx (dual-write transaccional).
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
    $queryRaw: jest.fn(async () => (order ? [{ ...order }] : [])),
    $executeRaw: jest.fn(async (strings: TemplateStringsArray) => {
      executedSql.push(strings.join('?'));
      return 1;
    }),
    $transaction: jest.fn(async (cb: (tx: any) => Promise<any>) => cb(prisma)),
  };
  const audit: any = { write: jest.fn().mockResolvedValue(undefined) };
  const dualWrite = {
    syncOrder: jest.fn().mockResolvedValue({ ok: true, orderAction: 'updated', shipmentAction: 'updated' }),
  };
  return { prisma, audit, dualWrite, executedSql };
}

describe('SwitchToShippingFlowAction — dual-write en el mismo tx (Fase 2)', () => {
  it('doble escritura: UPDATE legado + syncOrder dentro de la transacción', async () => {
    const { prisma, audit, dualWrite, executedSql } = makeDeps(makeOrder());
    const action = new SwitchToShippingFlowAction(prisma, audit, dualWrite as any);

    const result = await action.execute(
      ORDER_ID,
      { reason: 'Cliente cambió a envío', customerAddress: 'Av. Lima 100' },
      { id: 'u1', role: 'Sa' } as any,
    );

    expect(result.success).toBe(true);
    expect(result.deliveryMode).toBe('shipping_override');
    expect(executedSql.some((sql) => sql.includes('delivery_mode'))).toBe(true);
    // Auditoría transaccional (INSERT audit_logs en el MISMO tx, no audit.write).
    expect(executedSql.some((sql) => sql.includes('INSERT INTO audit_logs'))).toBe(true);
    // Mismo tx: el espejo se escribe con el cliente transaccional.
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith(ORDER_ID, prisma);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('guard (pedido ya anulado) → 400 y SIN dual-write', async () => {
    const { prisma, audit, dualWrite } = makeDeps(makeOrder({ state: 'FAILED' }));
    const action = new SwitchToShippingFlowAction(prisma, audit, dualWrite as any);

    await expect(
      action.execute(ORDER_ID, { reason: 'Cambio cualquiera', customerAddress: 'Av. Lima 100' }),
    ).rejects.toThrow(BadRequestException);
    expect(dualWrite.syncOrder).not.toHaveBeenCalled();
  });
});
