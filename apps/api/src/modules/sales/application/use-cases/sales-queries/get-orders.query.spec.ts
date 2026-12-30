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

  it('contrato de respuesta intacto: {metrics, items} con las 5 claves originales + las 2 aditivas aprobadas (T42)', async () => {
    const { uc } = build([makeRow()]);

    const res = await uc.execute({ state: 'RECEIVED' });

    expect(Object.keys(res)).toEqual(['metrics', 'items']);
    // Contrato aprobado: las 5 claves originales byte-compatibles + los 2
    // campos ADITIVOS shippingCount/pickupCount (KPIs de modalidad globales,
    // aprobados en la revisión de T42 — aditivos, no rompen consumidores).
    expect(Object.keys(res.metrics).sort()).toEqual([
      'completed',
      'pickupCount',
      'received',
      'reconciling',
      'reviewReq',
      'shippingCount',
      'total',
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

/**
 * T42 (corrección del padre) — `metrics` de GET /sales/orders gana dos campos
 * AGREGATIVOS `shippingCount`/`pickupCount`: los KPIs de modalidad del
 * overview deben seguir siendo GLOBALES y correctos (con la página acotada a
 * 8 filas ya no podían derivarse del payload). La clasificación es un espejo
 * exacto de la del front (overview): activas = no FAILED+BSALE_VOIDED;
 * recojo = `store_pickup` o doc 49/51 sin override; envío = doc 45/50 o doc
 * 49/51 con override (shipping_override/home_delivery/courier_branch).
 *
 * NOTA DE MERGE: otro worktree hace que `total` reciba el `where` activo
 * (total filtrado). Estos tests afirman que los campos EXISTEN y que igualan
 * la clasificación de los `items` devueltos — no números globales exactos —
 * para que pasen bajo ambas semánticas de `total`.
 */
describe('GetSalesOrdersUseCase — metrics.shippingCount / metrics.pickupCount (T42)', () => {
  const SHIPPING_OVERRIDES = new Set(['shipping_override', 'home_delivery', 'courier_branch']);

  const isPickupDoc = (doc: any) => Number(doc) === 49 || Number(doc) === 51;
  const classifyPickup = (doc: any, mode: string) => {
    if (mode === 'store_pickup') return true;
    if (SHIPPING_OVERRIDES.has(mode)) return false;
    return isPickupDoc(doc);
  };
  const classifyShipping = (doc: any, mode: string) => {
    if (classifyPickup(doc, mode)) return false;
    const docType = Number(doc);
    if (docType === 45 || docType === 50) return true;
    return SHIPPING_OVERRIDES.has(mode) && isPickupDoc(docType);
  };
  const isActive = (o: any) =>
    !(String(o.state ?? '').toUpperCase() === 'FAILED' &&
      String(o.errorCode ?? '').trim().toUpperCase() === 'BSALE_VOIDED');

  /** Espejo de la clasificación que el front aplica sobre los items enriquecidos. */
  const classifyItems = (items: any[]) => ({
    shipping: items.filter((o) => isActive(o) && classifyShipping(o.documentTypeId, String(o.deliveryMode ?? '').trim().toLowerCase())).length,
    pickup: items.filter((o) => isActive(o) && classifyPickup(o.documentTypeId, String(o.deliveryMode ?? '').trim().toLowerCase())).length,
  });

  const journalRow = (over: Record<string, any> = {}) => ({
    id: `row-${over.salesId ?? 'x'}`,
    orderNumber: '#1',
    salesId: 'S1',
    state: 'COMPLETED',
    errorCode: null,
    documentTypeId: 50,
    lines: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    ...over,
  });

  /** doble de SalesDataPort: aplica el filtro `state` del where en findMany. */
  const makeData = (rows: any[], deliveryModeRows: any[] = []) => ({
    orderJournal: {
      findMany: jest.fn().mockImplementation(async (args: any) => {
        const state = args?.where?.state;
        return state ? rows.filter((r) => r.state === state) : [...rows];
      }),
      count: jest.fn().mockResolvedValue(rows.length),
    },
    order: {
      findMany: jest.fn().mockImplementation(async (args: any) => {
        // Mapa de deliveryMode (filtro shipment) vs enriquecimiento de flujo
        // (where salesId.in): en producción ambos traen el MISMO deliveryMode
        // de order_shipments, así que items y conteos clasifican igual.
        if (args?.where?.shipment) return deliveryModeRows;
        if (args?.where?.salesId?.in) {
          const wanted = new Set(args.where.salesId.in);
          return deliveryModeRows.filter((r) => wanted.has(r.salesId));
        }
        return [];
      }),
    },
    // sin variantMapping: el enriquecimiento de homologación queda omitido (guard)
  });

  const deliveryModeRows = [
    { salesId: 'S3', shipment: { deliveryMode: 'shipping_override' } },
    { salesId: 'S4', shipment: { deliveryMode: 'store_pickup' } },
  ];

  it('los KPIs de modalidad existen en metrics y igualan la clasificación de los items', async () => {
    const rows = [
      journalRow({ salesId: 'S1', documentTypeId: 50, state: 'RECEIVED' }), // envío nativo
      journalRow({ salesId: 'S2', documentTypeId: 49 }), // recojo nativo
      journalRow({ salesId: 'S3', documentTypeId: 49 }), // doc49 + override → envío
      journalRow({ salesId: 'S4', documentTypeId: 50 }), // doc50 + store_pickup → recojo
      journalRow({ salesId: 'S5', documentTypeId: 50, state: 'FAILED', errorCode: 'BSALE_VOIDED' }), // anulada → excluida
      journalRow({ salesId: 'S6', documentTypeId: 52 }), // mostrador → ninguna
    ];
    const useCase = new GetSalesOrdersUseCase(makeData(rows, deliveryModeRows) as any);

    const result = await useCase.execute();

    // Los 5 campos originales siguen ahí (compatibilidad byte del contrato).
    for (const key of ['total', 'received', 'completed', 'reconciling', 'reviewReq']) {
      expect(result.metrics).toHaveProperty(key);
    }
    // Los dos campos nuevos existen y son números.
    expect(typeof result.metrics.shippingCount).toBe('number');
    expect(typeof result.metrics.pickupCount).toBe('number');

    // Igualan la clasificación de los items devueltos (no números globales
    // exactos: válidos bajo la semántica actual de total y bajo la filtrada
    // del merge).
    const expected = classifyItems(result.items);
    expect(result.metrics.shippingCount).toBe(expected.shipping);
    expect(result.metrics.pickupCount).toBe(expected.pickup);

    // Sanidad del fixture (sin filtros: clasificación = respuestas conocidas).
    expect(result.metrics.shippingCount).toBe(2); // S1 + S3
    expect(result.metrics.pickupCount).toBe(2); // S2 + S4 (S5 anulada, S6 mostrador)
  });

  it('los conteos respetan el where activo: se componen con un total filtrado (merge)', async () => {
    const rows = [
      journalRow({ salesId: 'S1', documentTypeId: 50, state: 'RECEIVED' }), // envío, pero RECEIVED
      journalRow({ salesId: 'S2', documentTypeId: 49 }), // recojo COMPLETED
      journalRow({ salesId: 'S3', documentTypeId: 49 }), // override → envío COMPLETED
      journalRow({ salesId: 'S4', documentTypeId: 50, state: 'RECEIVED' }), // store_pickup, pero RECEIVED
      journalRow({ salesId: 'S6', documentTypeId: 52 }), // mostrador COMPLETED
    ];
    const useCase = new GetSalesOrdersUseCase(makeData(rows, deliveryModeRows) as any);

    const result = await useCase.execute({ state: 'COMPLETED' });

    const expected = classifyItems(result.items);
    expect(result.metrics.shippingCount).toBe(expected.shipping);
    expect(result.metrics.pickupCount).toBe(expected.pickup);
    // Con where activo solo entran las COMPLETED:1 envío (S3) y1 recojo (S2).
    expect(result.metrics.shippingCount).toBe(1);
    expect(result.metrics.pickupCount).toBe(1);
  });

  it('deliveryMode ausente o sin fila de shipment no rompe la clasificación (fallback doc)', async () => {
    const rows = [
      journalRow({ salesId: 'SX1', documentTypeId: 45 }), // envío nativo sin shipment
      journalRow({ salesId: 'SX2', documentTypeId: 51 }), // recojo nativo sin shipment
    ];
    const useCase = new GetSalesOrdersUseCase(makeData(rows) as any);

    const result = await useCase.execute();

    expect(result.metrics.shippingCount).toBe(1);
    expect(result.metrics.pickupCount).toBe(1);

  });
});
