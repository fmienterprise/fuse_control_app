import { BadRequestException } from '@nestjs/common';
import { RegisterGuideFlowAction } from './register-guide.flow-action';
import { makeAudit, makeOrder, makePrisma, user } from './sales-flow-actions.harness';

/**
 * T44 / T37 (hermano) — defensa en backend: un pedido ya despachado
 * (DISPATCHED / DELIVERED_STORE) o con correlativo de despacho BSale (DC01)
 * JAMÁS acepta el registro MANUAL de guía. El rechazo es 400 ANTES de
 * persistir la guía o auditar el registro — el mismo peligro que el bug
 * T37 (TK08-1118/#1821) cerró para la emisión por API.
 */
describe('RegisterGuideFlowAction — pedido despachado jamás registra guía (T44)', () => {
  let audit: ReturnType<typeof makeAudit>;

  const makeAction = (order: any) => {
    const prisma = makePrisma(order);
    // findOrderInWindow recorre la ventana de 50 pedidos (el doble de este
    // spec no trae findMany por defecto).
    prisma.orderJournal.findMany.mockResolvedValue(order ? [order] : []);
    return {
      prisma,
      action: new RegisterGuideFlowAction(prisma as any, audit as any),
    };
  };

  /** Pedido envío (doc 50) ya cerrado por el flujo (el caso peligroso:
   *  hoy el registro manual lo aceptaría y pisaría la guía vigente). */
  const closedOrder = (overrides: Record<string, any> = {}) => {
    const order = makeOrder({
      id: 'uuid-#1821',
      orderNumber: '#1821',
      documentTypeId: 50,
      shipping_carrier: 'olva',
      ...overrides,
    }) as any;
    return order;
  };

  const expectRejectedDispatched = async (order: any) => {
    const { action, prisma } = makeAction(order);
    const err: any = await action
      .execute('#1821', { guideNumber: '46004330-26' }, user)
      .then(
        () => null,
        (e) => e,
      );
    expect(err).not.toBeNull();
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getStatus()).toBe(400);
    expect(err.message).toContain('ORDER_ALREADY_DISPATCHED');
    // CERO efectos: ni escritura de la guía, ni SQL legado, ni crudo, ni auditoría.
    expect(prisma.orderShipment.upsert).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
  };

  beforeEach(() => {
    audit = makeAudit();
  });

  it('DISPATCHED → 400 ORDER_ALREADY_DISPATCHED sin registrar la guía', async () => {
    await expectRejectedDispatched(closedOrder({ shipping_flow_state: 'DISPATCHED' }));
  });

  it('DELIVERED_STORE → 400 ORDER_ALREADY_DISPATCHED sin registrar la guía', async () => {
    await expectRejectedDispatched(closedOrder({ shipping_flow_state: 'DELIVERED_STORE' }));
  });

  it('con despacho BSale DC01 (aunque el flujo no diga DISPATCHED) → 400 ORDER_ALREADY_DISPATCHED', async () => {
    const order = closedOrder();
    order.shipping_dispatch_serial = 'DC01-5328';
    await expectRejectedDispatched(order);
  });

  it('DISPATCHED con guía ya registrada (caso #1821) → el código es ORDER_ALREADY_DISPATCHED, no un error genérico', async () => {
    await expectRejectedDispatched(
      closedOrder({ shipping_flow_state: 'DISPATCHED', shipping_guide_number: '46004330-26' }),
    );
  });

  it('PRESERVE: un pedido NO despachado registra la guía manual con normalidad', async () => {
    const { action, prisma } = makeAction(
      closedOrder({ shipping_flow_state: 'QUOTE_CONFIRMED', shipping_guide_number: null }),
    );

    const result = await action.execute('#1821', { guideNumber: '46004330-26' }, user);

    expect(result.success).toBe(true);
    expect(result.carrier).toBe('olva');
    expect(result.guideNumber).toBe('46004330-26');
    // Contract §4.2: la escritura es 100% tipada (sin SQL legado).
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(prisma.orderShipment.upsert).toHaveBeenCalledTimes(1);
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: 'GUIDE_REGISTERED_MANUALLY' }),
    );
  });
});
