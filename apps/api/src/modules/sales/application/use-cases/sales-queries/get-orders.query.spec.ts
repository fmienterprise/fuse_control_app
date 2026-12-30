import { GetSalesOrdersUseCase } from './get-orders.query';

/**
 * T41 (S1) — Rendimiento API / R2.23 + R2.24 sobre GET /api/sales/orders:
 *
 *  · R2.23 — `orderJournal.findMany` sin `take` cargaba TODOS los pedidos
 *    con TODAS sus líneas en cada request. El orden de exhibición no es
 *    expresable en SQL (correlativo Shopify `#1747` + cadena de fallback de
 *    fecha), así que la paginación SQL correcta cambiaría lo que el usuario
 *    ve: se impone una VENTANA ACOTADA (take) con la misma lectura en
 *    memoria de siempre sobre esa ventana.
 *  · R2.24 — `orderJournal.count()` sin `where` ignoraba los filtros activos
 *    mientras los conteos hermanos sí se filtraban (KPI «Todas» inconsistente
 *    con la lista). El conteo total recibe el MISMO `where` que la consulta
 *    principal; el contrato de respuesta `{metrics, items}` NO cambia.
 */
describe('GetSalesOrdersUseCase — ventana acotada y conteo filtrado (T41 / R2.23+R2.24)', () => {
  const makeRow = (over: Record<string, any> = {}) => ({
    id: 'o-1',
    orderNumber: '#1727',
    source: 'SHOPIFY',
    state: 'RECEIVED',
    salesId: 'SHOPIFY-1727',
    grossTotalPen: '120.00',
    createdAt: new Date('2026-11-21T10:00:00.000Z'),
    lines: [],
    ...over,
  });

  const build = (rows: any[] = [makeRow()]) => {
    const findMany = jest.fn().mockResolvedValue(rows);
    const count = jest.fn().mockResolvedValue(rows.length);
    const data: any = {
      orderJournal: { findMany, count },
      order: { findMany: jest.fn().mockResolvedValue([]) },
    };
    return { uc: new GetSalesOrdersUseCase(data), findMany, count, data };
  };

  it('R2.23 — findMany recibe una ventana acotada (take) con page/limit', async () => {
    const { uc, findMany } = build();

    await uc.execute({ page: '2', limit: '20' });

    const args = findMany.mock.calls[0][0];
    expect(args.take).toBe(500);
    expect(args.orderBy).toEqual({ createdAt: 'desc' });
  });

  it('R2.23 — la ventana se aplica también sin page/limit (el front pagina en el navegador)', async () => {
    const { uc, findMany } = build();

    await uc.execute({});

    expect(findMany.mock.calls[0][0].take).toBe(500);
  });

  it('R2.24 — el conteo total recibe el MISMO where que la consulta principal', async () => {
    const { uc, findMany, count } = build();

    await uc.execute({ state: 'RECEIVED', source: 'BSALE' });

    const mainWhere = findMany.mock.calls[0][0].where;
    expect(mainWhere).toEqual({ state: 'RECEIVED', source: 'BSALE' });
    const totalArgs = count.mock.calls[0][0];
    expect(totalArgs?.where).toEqual(mainWhere);
    // Los conteos por estado hermanos conservan su where de estado (previo).
    expect(count.mock.calls[1][0]).toEqual({ where: { state: 'RECEIVED' } });
    expect(count.mock.calls[4][0]).toEqual({ where: { state: 'REVIEW_REQUIRED' } });
  });

  it('contrato de respuesta intacto: {metrics, items} con las 5 claves de métricas', async () => {
    const { uc } = build([makeRow()]);

    const res = await uc.execute({ state: 'RECEIVED' });

    expect(Object.keys(res)).toEqual(['metrics', 'items']);
    expect(Object.keys(res.metrics)).toEqual([
      'total',
      'received',
      'completed',
      'reconciling',
      'reviewReq',
    ]);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toEqual(
      expect.objectContaining({ id: 'o-1', orderNumber: '#1727' }),
    );
  });

  it('PRESERVE — la paginación en memoria sigue cortando la página pedida sobre el arreglo ordenado', async () => {
    const { uc } = build([
      makeRow({ id: 'o-1', orderNumber: '#1727' }),
      makeRow({ id: 'o-2', orderNumber: '#1726' }),
    ]);

    const res = await uc.execute({ page: '2', limit: '1' });

    expect(res.items).toHaveLength(1);
    expect(res.items[0].id).toBe('o-2');
  });
});
