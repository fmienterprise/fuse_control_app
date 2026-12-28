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
