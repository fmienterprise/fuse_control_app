import { BadRequestException } from '@nestjs/common';
import { RevertFlowAction } from './revert-flow.flow-action';

/**
 * Fase 2 (T4) — revert-flow: el UPDATE del legado y el espejo
 * orders/order_shipments corren en el MISMO tx (dual-write transaccional).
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
    $queryRaw: jest.fn(async () => (order ? [{ ...order }] : [])),
    $executeRaw: jest.fn(async (strings: TemplateStringsArray) => {
      executedSql.push(strings.join('?'));
      return 1;
    }),
    $transaction: jest.fn(async (cb: (tx: any) => Promise<any>) => cb(prisma)),
  };
  const audit: any = { write: jest.fn().mockResolvedValue(undefined) };
  const dualWrite = {
    syncOrder: jest.fn().mockResolvedValue({ ok: true, orderAction: 'updated', shipmentAction: 'cleared' }),
  };
  return { prisma, audit, dualWrite, executedSql };
}

describe('RevertFlowAction — dual-write en el mismo tx (Fase 2)', () => {
  it('doble escritura: UPDATE legado (limpia flujo) + syncOrder dentro de la transacción', async () => {
    const { prisma, audit, dualWrite, executedSql } = makeDeps(makeOrder());
    const action = new RevertFlowAction(prisma, audit, dualWrite as any);

    const result = await action.execute(
      ORDER_ID,
      { reason: 'Rótulo vencido en producción' },
      { id: 'u1', role: 'Sa' } as any,
    );

    expect(result.success).toBe(true);
    expect(result.previousFlowState).toBe('QUOTE_CONFIRMED');
    expect(executedSql.some((sql) => sql.includes('shipping_flow_state = NULL'))).toBe(true);
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith(ORDER_ID, prisma);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('guard (pedido ya despachado) → 400 y SIN dual-write', async () => {
    const { prisma, audit, dualWrite } = makeDeps(
      makeOrder({ shipping_flow_state: 'DISPATCHED', shipping_dispatch_serial: 'DC01-1' }),
    );
    const action = new RevertFlowAction(prisma, audit, dualWrite as any);

    await expect(
      action.execute(ORDER_ID, { reason: 'Motivo válido de retroceso' }),
    ).rejects.toThrow(BadRequestException);
    expect(dualWrite.syncOrder).not.toHaveBeenCalled();
  });
});
