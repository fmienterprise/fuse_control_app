import { DeliverStoreFlowAction } from './deliver-store.flow-action';
import { argsOf, makeAudit, makeOrder, makePrisma, user } from './sales-flow-actions.harness';

/**
 * Fase 4 (T6) — espejo tipado de deliver-store: la ruta sigue escribiendo
 * `shipping_flow_state` en el legado (lectura kept-on-legacy) Y lo replica a
 * `order_shipments.flow_state` con el MISMO valor, creando la fila tipada si
 * no existe (semántica idempotente del backfill §4.2).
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

  it('persiste shipping_flow_state en el legado (como hasta hoy) Y en order_shipments con el MISMO valor', async () => {
    const result = await deliver();

    expect(result.shippingFlowState).toBe('DELIVERED_STORE');
    // Legado: la escritura SQL plana se conserva idéntica (dual documentado).
    expect(argsOf(prisma.$executeRaw)).toEqual(expect.arrayContaining(['DELIVERED_STORE']));
    // Tipado: el espejo lleva el mismo valor persistido.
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
