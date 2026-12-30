import { BadRequestException } from '@nestjs/common';
import { PrepareFlowAction } from './prepare.flow-action';
import { makeAudit, makeOrder, makePrisma, user } from './sales-flow-actions.harness';

/**
 * Fase 4 (contract §4.2) — prepare escribe 100% tipado: responsable +
 * PREPARED viven en `order_shipments` (preparedBy/preparedAt/flowState); las
 * columnas `responsibleName`/`responsibleAt`/`shipping_flow_state` son de la
 * lista dropeada y ya no se tocan en `orders_journal`.
 */
describe('PrepareFlowAction — espejo tipado Fase 4 (writeTypedState)', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let audit: any;
  let action: PrepareFlowAction;

  beforeEach(() => {
    prisma = makePrisma(makeOrder({ id: 'uuid-#1725', orderNumber: '#1725', documentTypeId: 49 }));
    audit = makeAudit();
    action = new PrepareFlowAction(prisma, audit);
  });

  const prepare = (name: string) => action.execute('uuid-#1725', { preparedByName: name }, user);

  it('persiste responsable + PREPARED en order_shipments con el MISMO valor (sin tocar el legado)', async () => {
    const result = await prepare('  Farid  ');

    expect(result.responsibleName).toBe('Farid');
    expect(result.shippingFlowState).toBe('PREPARED');
    // Contract §4.2: ninguna sentencia legada escribe las columnas dropeadas.
    const legacySql = prisma.$executeRaw.mock.calls.map((c: any[]) => c[0].join('?')).join('\n');
    expect(legacySql).not.toMatch(/responsibleName|shipping_flow_state/);
    // Tipado: el satélite lleva los MISMOS valores persistidos.
    expect(prisma.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          flowState: 'PREPARED',
          preparedBy: 'Farid',
          preparedAt: expect.any(Date),
        }),
      }),
    );
  });

  it('el read-back lee el modelo tipado (fecha/hora REAL persistida) y el estado fiscal no se toca', async () => {
    const result = await prepare('Samir');

    expect(result.responsibleAt).toBeTruthy();
    expect(result.responsibleName).toBe('Samir');
    const legacySql = prisma.$executeRaw.mock.calls.map((c: any[]) => c[0].join('?')).join('\n');
    expect(legacySql).not.toMatch(/(^|[\s,])state\s*=/);
    expect(prisma.orderShipment.upsert.mock.calls[0][0].create).not.toHaveProperty('state');
  });
});

/**
 * T47 (S1) — guard de estado (patrón emit-guide): un pedido ya despachado
 * (DISPATCHED / DELIVERED_STORE) o con correlativo de despacho BSale (DC01)
 * JAMÁS vuelve a alistarse por API: 400 ORDER_ALREADY_DISPATCHED ANTES de
 * cualquier escritura. Re-alistar un PREPARED sigue siendo idempotente
 * (reintento legítimo del operador, límite del guard).
 */
describe('PrepareFlowAction — T47: pedidos ya despachados (ORDER_ALREADY_DISPATCHED)', () => {
  const closedCases: Array<[string, ReturnType<typeof makeOrder>]> = [
    ['DISPATCHED', makeOrder({ shipping_flow_state: 'DISPATCHED' })],
    ['DELIVERED_STORE', makeOrder({ shipping_flow_state: 'DELIVERED_STORE' })],
    [
      'PREPARED con DC01',
      makeOrder({ shipping_flow_state: 'PREPARED', shipping_dispatch_serial: 'DC01-5251' } as any),
    ],
  ];

  for (const [label, order] of closedCases) {
    it(`T47: prepare sobre pedido ${label} → 400 ORDER_ALREADY_DISPATCHED sin reescribir estado ni auditar`, async () => {
      const prisma = makePrisma(order);
      const audit: any = makeAudit();
      const action = new PrepareFlowAction(prisma, audit);
      const originalFlowState = order.shipping_flow_state;
      const originalSerial = (order as any).shipping_dispatch_serial ?? null;

      const outcome = await action
        .execute(order.id, { preparedByName: 'Farid' }, user)
        .catch((e) => e);

      // Reproducción T47 (RED): hoy la acción termina bien REESCRIBIENDO el
      // estado hacia PREPARED; el guard debe dejar todo en cero.
      expect({
        rejected: outcome instanceof BadRequestException,
        messageHasCode: String((outcome as any)?.message ?? '').includes(
          'ORDER_ALREADY_DISPATCHED',
        ),
        stateWrites:
          prisma.orderShipment.upsert.mock.calls.length +
          prisma.orderShipment.update.mock.calls.length,
        auditWrites: audit.write.mock.calls.length,
      }).toEqual({
        rejected: true,
        messageHasCode: true,
        stateWrites: 0,
        auditWrites: 0,
      });
      // Ni el estado de flujo ni el correlativo DC01 se tocan.
      expect(order.shipping_flow_state).toBe(originalFlowState);
      expect((order as any).shipping_dispatch_serial ?? null).toBe(originalSerial);
    });
  }

  it('T47 (límite): re-alistar un pedido ya PREPARED sigue permitido (reintento idempotente)', async () => {
    const prisma = makePrisma(makeOrder({ shipping_flow_state: 'PREPARED' }));
    const audit: any = makeAudit();
    const action = new PrepareFlowAction(prisma, audit);

    const result = await action.execute('uuid-#1725', { preparedByName: 'Samir' }, user);

    expect(result.shippingFlowState).toBe('PREPARED');
    expect(prisma.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ flowState: 'PREPARED', preparedBy: 'Samir' }),
      }),
    );
  });
});
