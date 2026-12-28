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
