import { BadRequestException } from '@nestjs/common';
import { DeliverStoreFlowAction } from './deliver-store.flow-action';
import { makeAudit, makeOrder, makePrisma, user } from './sales-flow-actions.harness';

/**
 * Fase 4 (contract §4.2) — deliver-store escribe 100% tipado:
 * `order_shipments.flow_state` lleva el hecho; `shipping_flow_state` es
 * columna dropeada y ya no se toca en `orders_journal` (se crea la fila
 * tipada si no existe — semántica idempotente del backfill §4.2).
 */
describe('DeliverStoreFlowAction — espejo tipado Fase 4 (writeTypedState)', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let audit: any;
  let action: DeliverStoreFlowAction;

  beforeEach(() => {
    prisma = makePrisma(
      makeOrder({ id: 'uuid-#1725', orderNumber: '#1725', documentTypeId: 49 }),
    );
    audit = makeAudit();
    action = new DeliverStoreFlowAction(prisma, audit);
  });

  const deliver = () =>
    action.execute('uuid-#1725', { dniVerified: true, confirmed: true }, user);

  it('persiste shipping_flow_state en order_shipments con el MISMO valor (sin tocar el legado)', async () => {
    const result = await deliver();

    expect(result.shippingFlowState).toBe('DELIVERED_STORE');
    // Contract §4.2: ninguna sentencia legada escribe la columna dropeada.
    const legacySql = prisma.$executeRaw.mock.calls.map((c: any[]) => c[0].join('?')).join('\n');
    expect(legacySql).not.toMatch(/shipping_flow_state/);
    // Tipado: el satélite lleva el mismo valor persistido.
    expect(prisma.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { orderId: expect.any(String) },
        create: expect.objectContaining({ flowState: 'DELIVERED_STORE' }),
      }),
    );
  });

  it('crea la fila orders ausente con el mapa §4.2 (semántica idempotente del backfill)', async () => {
    prisma.order.findUnique.mockResolvedValue(null);
    prisma.orderShipment.findUnique.mockResolvedValue(null);

    await deliver();

    expect(prisma.order.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { salesId: 'SALES-FLOW' },
        create: expect.objectContaining({ salesId: 'SALES-FLOW', orderNumber: '#1725' }),
      }),
    );
    expect(prisma.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ flowState: 'DELIVERED_STORE' }),
      }),
    );
  });

  it('no toca el estado fiscal (state) en ninguna de las dos escrituras', async () => {
    await deliver();

    const legacySql = prisma.$executeRaw.mock.calls.map((c: any[]) => c[0].join('?')).join('\n');
    expect(legacySql).not.toMatch(/(^|[\s,])state\s*=/);
    const shipmentCreate = prisma.orderShipment.upsert.mock.calls[0][0].create;
    expect(shipmentCreate).not.toHaveProperty('state');
  });
});

/**
 * T47 (S1) — guard de estado (patrón emit-guide): una entrega en mostrador
 * ya registrada (DELIVERED_STORE) o un pedido con despacho (DISPATCHED /
 * correlativo DC01) JAMÁS se vuelve a entregar por API: 400
 * ORDER_ALREADY_DISPATCHED ANTES de reescribir el estado y ANTES de
 * duplicar el comentario en BSale («una entrega en tienda nunca duplica el
 * comentario/estado»).
 */
describe('DeliverStoreFlowAction — T47: entrega ya registrada (ORDER_ALREADY_DISPATCHED)', () => {
  const closedFixture = (over: Record<string, any>) => makeOrder(over as any);

  const closedCases: Array<[string, ReturnType<typeof makeOrder>]> = [
    ['DELIVERED_STORE', closedFixture({ shipping_flow_state: 'DELIVERED_STORE' })],
    ['DISPATCHED', closedFixture({ shipping_flow_state: 'DISPATCHED' })],
    ['PREPARED con DC01', closedFixture({ shipping_flow_state: 'PREPARED', shipping_dispatch_serial: 'DC01-5251' })],
  ];

  for (const [label, order] of closedCases) {
    it(`T47: deliver-store sobre pedido ${label} → 400 sin reescribir estado ni duplicar el comentario BSale`, async () => {
      const prisma = makePrisma(order);
      const audit: any = makeAudit();
      const erp: any = {
        addDocumentComment: jest.fn().mockResolvedValue(undefined),
        createDocumentShipping: jest.fn().mockResolvedValue({
          shippingId: 4242,
          guideNumber: null,
          guideSerial: 'DC01-1',
        }),
      };
      const action = new DeliverStoreFlowAction(prisma, audit, erp);
      const originalFlowState = order.shipping_flow_state;
      const originalSerial = (order as any).shipping_dispatch_serial ?? null;

      const outcome = await action
        .execute(order.id, { dniVerified: true, confirmed: true }, user)
        .catch((e) => e);

      // Reproducción T47 (RED): hoy la re-entrega SÍ vuelve a llegar a la ERP
      // (comentario duplicado) y SÍ reescribe el estado; el guard debe dejar
      // todo en cero.
      expect({
        rejected: outcome instanceof BadRequestException,
        messageHasCode: String((outcome as any)?.message ?? '').includes(
          'ORDER_ALREADY_DISPATCHED',
        ),
        erpShippingCalls: erp.createDocumentShipping.mock.calls.length,
        erpCommentCalls: erp.addDocumentComment.mock.calls.length,
        stateWrites:
          prisma.orderShipment.upsert.mock.calls.length +
          prisma.orderShipment.update.mock.calls.length,
        auditWrites: audit.write.mock.calls.length,
      }).toEqual({
        rejected: true,
        messageHasCode: true,
        erpShippingCalls: 0,
        erpCommentCalls: 0,
        stateWrites: 0,
        auditWrites: 0,
      });
      // Ni el estado de flujo ni el correlativo DC01 se tocan.
      expect(order.shipping_flow_state).toBe(originalFlowState);
      expect((order as any).shipping_dispatch_serial ?? null).toBe(originalSerial);
    });
  }
});
