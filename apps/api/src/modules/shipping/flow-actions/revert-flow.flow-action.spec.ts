import { BadRequestException } from '@nestjs/common';
import { RevertFlowAction } from './revert-flow.flow-action';

/**
 * revert-flow: el UPDATE del legado (limpia el flujo) corre en una sola
 * transacción; el guard de pedido ya despachado rechaza con 400.
 * (Fase 4: el dual-write al espejo fue retirado con la feature.)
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
    expect(executedSql.some((sql) => sql.includes('shipping_flow_state = NULL'))).toBe(true);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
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
  });
});
