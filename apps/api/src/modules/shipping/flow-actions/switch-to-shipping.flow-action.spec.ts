import { BadRequestException } from '@nestjs/common';
import { SwitchToShippingFlowAction } from './switch-to-shipping.flow-action';

/**
 * switch-to-shipping: el UPDATE del legado (delivery_mode=shipping_override)
 * y la auditoría corren en el MISMO tx; el guard de pedido anulado rechaza
 * con 400. (Fase 4: el dual-write al espejo fue retirado con la feature.)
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
  return { prisma, audit, executedSql };
}

describe('SwitchToShippingFlowAction — cambia el pedido a envío con override', () => {
  it('UPDATE legado fija shipping_override y audita en el MISMO tx', async () => {
    const { prisma, audit, executedSql } = makeDeps(makeOrder());
    const action = new SwitchToShippingFlowAction(prisma, audit);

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
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('guard (pedido ya anulado) → 400 y no se escribe nada', async () => {
    const { prisma, audit } = makeDeps(makeOrder({ state: 'FAILED' }));
    const action = new SwitchToShippingFlowAction(prisma, audit);

    await expect(
      action.execute(ORDER_ID, { reason: 'Cambio cualquiera', customerAddress: 'Av. Lima 100' }),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });
});
