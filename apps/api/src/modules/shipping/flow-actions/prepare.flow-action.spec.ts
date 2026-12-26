import { PrepareFlowAction } from './prepare.flow-action';
import { argsOf, makeAudit, makeOrder, makePrisma, user } from './sales-flow-actions.harness';

/**
 * Fase 4 (T6) — espejo tipado de prepare: responsable + PREPARED se siguen
 * persistiendo en el legado (lectura kept-on-legacy del read-back) Y se
 * replican a order_shipments (preparedBy/preparedAt/flowState §4.2) con el
 * MISMO valor, en el mismo límite secuencial de hoy (sin tx).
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

  it('persiste responsable + PREPARED en el legado (como hasta hoy) Y en order_shipments con el MISMO valor', async () => {
    const result = await prepare('  Farid  ');

    expect(result.responsibleName).toBe('Farid');
    expect(result.shippingFlowState).toBe('PREPARED');
    // Legado: la escritura SQL plana se conserva idéntica (dual documentado).
    expect(argsOf(prisma.$executeRaw)).toEqual(expect.arrayContaining(['PREPARED', 'Farid']));
    // Tipado: el espejo lleva los MISMOS valores persistidos.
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

  it('el read-back sigue leyendo el legado (fecha/hora REAL persistida) y el estado fiscal no se toca', async () => {
    const result = await prepare('Samir');

    expect(result.responsibleAt).toBeTruthy();
    const legacySql = prisma.$executeRaw.mock.calls
      .map((c: any[]) => c[0].join('?'))
      .join('\n');
    expect(legacySql).not.toMatch(/(^|[\s,])state\s*=/);
    expect(prisma.orderShipment.upsert.mock.calls[0][0].create).not.toHaveProperty('state');
  });
});
