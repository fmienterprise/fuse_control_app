import { ShippingQueryAdapter } from '../../sales/infrastructure/shipping-query.adapter';
import { ShipmentMapperService } from './shipment-mapper.service';

/**
 * T45 (S1) — BURRADA #1 (remate + revisión): las lecturas que barrían tablas
 * completas en cada carga del historial de la venta
 * (`order-observations.service history()` → `SHIPPING_QUERY_PORT`
 * (`ShippingQueryAdapter`) → `ShipmentMapperService.listShipments(orderNumber)`):
 *
 *  1. `loadRealGuideEvents` — el `$queryRaw` sobre `audit_logs` no tenía
 *     LIMIT (barrido completo). La primera corrección (LIMIT global 200 ASC)
 *     fue una REGRESIÓN de corrección: con más de 200 eventos de guía, las
 *     órdenes más recientes perdían sus eventos (el burrada era rendimiento,
 *     no los datos). Fix correcto: acotar por `"targetRef" IN (…)` a los ids
 *     de las órdenes que se van a devolver — cada pedido recibe TODOS sus
 *     eventos y la lectura queda acotada al resultado (≤200 pedidos).
 *  2. `loadDeliveryChoices` — leía TODAS las filas de `orders_journal` y
 *     TODAS las tipadas `orders` aunque el pipeline ya estuviera acotado al
 *     UN pedido (el `orderNumber` que history() resuelve y pasa).
 *
 * Sin orderNumber (listado de ventas / páginas de envíos) las elecciones de
 * entrega conservan su forma COMPLETA previa sin cambio.
 */

const makeJournalOrder = (orderNumber: string, salesId: string) => ({
  id: `uuid-${orderNumber}`,
  salesId,
  orderNumber,
  bsaleSerialNumber: orderNumber,
  source: 'SHOPIFY',
  state: 'COMPLETED',
  documentTypeId: 50,
  shippingServiceVariantId: 453,
  customerName: 'Cliente Historial',
  customerDniRuc: '72471355',
  grossTotalPen: 126.65,
  createdAt: new Date('2026-12-01T10:00:00Z'),
  updatedAt: new Date('2026-12-01T10:05:00Z'),
});

const typedRow = (salesId: string, shipment: any = null) => ({
  salesId,
  isFraudHeld: false,
  fraudHoldMeta: null,
  customerPhone: null,
  shipment,
});

/** Guía persistida del pedido del historial (#1727). */
const guideShipment = {
  flowState: 'GUIDE_EMITTED',
  carrier: 'olva',
  guideNumber: '3287402-26',
  courierVerificationCode: null,
  pickupPin: null,
  destination: null,
  quote: null,
};

/** 250 eventos de guía ANTIGUOS de otras órdenes (no del listado). */
const olderForeignEvents = () =>
  Array.from({ length: 250 }, (_, i) => ({
    targetRef: `uuid-otra-${i}`,
    actionCode: 'GUIDE_EMITTED',
    createdAt: new Date(Date.UTC(2026, 0, 1) + i * 60_000),
    guideNumber: `G-${i}`,
  }));

/** El evento MÁS RECIENTE: la emisión real de #1727. */
const targetGuideEvent = {
  targetRef: 'uuid-#1727',
  actionCode: 'GUIDE_EMITTED',
  createdAt: new Date('2026-12-01T12:00:00Z'),
  guideNumber: '3287402-26',
};

/**
 * Prisma mock con dispatch por argumentos:
 *  - ventana del listado (`take`) → filas completas de la ventana;
 *  - lectura de elecciones de entrega (sin `take`) → con `where` (fix) solo
 *    el pedido acotado, sin `where` (estado previo) la lista completa;
 *  - `$queryRaw` fiel al SQL: aplica el filtro `targetRef IN (…)` si la
 *    consulta lleva parámetros de alcance (`Prisma.join` → Sql con `.values`),
 *    luego `ORDER BY createdAt ASC` y el `LIMIT` si el SQL lo declara.
 */
const buildHarness = (
  opts: { window?: any[]; auditRows?: any[]; typedRows?: any[] } = {},
) => {
  const orderA = makeJournalOrder('#1727', 'SALES-#1727');
  const orderB = makeJournalOrder('#9999', 'SALES-#9999');
  const journalRowA = { id: orderA.id, salesId: orderA.salesId };
  const journalRowB = { id: orderB.id, salesId: orderB.salesId };
  const windowRows = opts.window ?? [orderA, orderB];
  const auditRows = opts.auditRows ?? [];
  const typedRows = opts.typedRows ?? [
    typedRow('SALES-#1727'),
    typedRow('SALES-#9999'),
  ];
  const sqlCalls: any[][] = [];
  const prisma = {
    orderJournal: {
      findMany: jest.fn((args: any) => {
        if (args?.take) return Promise.resolve(windowRows);
        if (args?.where) return Promise.resolve([journalRowA]);
        return Promise.resolve([journalRowA, journalRowB]);
      }),
      findFirst: jest.fn().mockResolvedValue(null),
    },
    order: {
      findMany: jest.fn().mockResolvedValue(typedRows),
    },
    $queryRaw: jest.fn((strings: TemplateStringsArray, ...values: any[]) => {
      const sql = strings.join(' ');
      sqlCalls.push([sql, ...values]);
      if (!sql.includes('audit_logs')) return [];
      let rows = [...auditRows];
      // Alcance parametrizado: `Prisma.join(refs)` llega como Sql (.values).
      const scope = values.find(
        (v) => v && typeof v === 'object' && Array.isArray(v.values),
      );
      if (scope) {
        const refs: string[] = scope.values.map((v: unknown) => String(v));
        rows = rows.filter((row) => refs.includes(String(row.targetRef)));
      }
      rows.sort(
        (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
      );
      const limit = sql.match(/LIMIT\s+(\d+)/i);
      if (limit) rows = rows.slice(0, Number(limit[1]));
      return rows;
    }),
  } as any;
  const service = new ShipmentMapperService(prisma);
  const adapter = new ShippingQueryAdapter(service);
  const auditCall = (): any[] =>
    sqlCalls.find(([sql]) => sql.includes('audit_logs')) ?? [];
  const deliveryJournalRead = () =>
    prisma.orderJournal.findMany.mock.calls
      .map((call: any[]) => call[0])
      .find((args: any) => args?.take === undefined);
  const deliveryTypedRead = () =>
    prisma.order.findMany.mock.calls
      .map((call: any[]) => call[0])
      .find(
        (args: any) => args?.select?.shipment?.select?.deliveryMode !== undefined,
      );
  return {
    prisma,
    service,
    adapter,
    auditCall,
    deliveryJournalRead,
    deliveryTypedRead,
  };
};

describe('T45 — burrada #1: shipment-mapper acotado en la cadena del historial', () => {
  it('(a) REGRESIÓN: el LIMIT global ASC perdía el evento de guía más reciente — el timeline lo conserva', async () => {
    const { service, auditCall } = buildHarness({
      auditRows: [...olderForeignEvents(), targetGuideEvent],
      typedRows: [
        typedRow('SALES-#1727', guideShipment),
        typedRow('SALES-#9999'),
      ],
    });

    const res = await service.listShipments();

    const item = res.items.find((i: any) => i.orderNumber === '#1727');
    expect(item.guideNumber).toBe('3287402-26');
    // El defecto: con el LIMIT global 200 ASC el evento de #1727 (el más
    // reciente de 251) quedaba fuera de la ventana → timeline vacío.
    expect(item.timeline).toHaveLength(1);
    expect(item.timeline[0].detail).toContain('3287402-26');
    // La consulta viaja acotada a los targetRef del listado (parámetro).
    const [sql, ...values] = auditCall();
    expect(sql).toMatch(/"targetRef"\s+IN\s*\(/);
    const scope = values.find(
      (v) => v && typeof v === 'object' && Array.isArray(v.values),
    );
    expect([...scope.values].sort()).toEqual(['uuid-#1727', 'uuid-#9999']);
  });

  it('(a-2) la cadena del historial recibe TODOS los eventos de su pedido aunque haya 250 globales más antiguos', async () => {
    const { adapter, auditCall } = buildHarness({
      auditRows: [...olderForeignEvents(), targetGuideEvent],
      typedRows: [
        typedRow('SALES-#1727', guideShipment),
        typedRow('SALES-#9999'),
      ],
    });

    const res = await adapter.listShipments('#1727');

    expect(res.items).toHaveLength(1);
    expect(res.items[0].timeline).toHaveLength(1);
    const [sql, ...values] = auditCall();
    expect(sql).toMatch(/"targetRef"\s+IN\s*\(/);
    const scope = values.find(
      (v) => v && typeof v === 'object' && Array.isArray(v.values),
    );
    expect(scope.values).toEqual(['uuid-#1727']);
  });

  it('(1) boundedness: audit_logs acotado por targetRef parametrizado, SIN ventana global, con ORDER BY "createdAt" ASC', async () => {
    const { service, auditCall } = buildHarness({
      auditRows: [targetGuideEvent],
    });

    await service.listShipments();

    const [sql, ...values] = auditCall();
    expect(sql).toContain('FROM audit_logs');
    expect(sql).toMatch(/ORDER BY\s+"createdAt"\s+ASC/i);
    // Alcance parametrizado (Prisma.join), no interpolado en el string.
    expect(sql).toMatch(/"targetRef"\s+IN\s*\(/);
    const scope = values.find(
      (v) => v && typeof v === 'object' && Array.isArray(v.values),
    );
    expect(scope).toBeDefined();
    expect([...scope.values].sort()).toEqual(['uuid-#1727', 'uuid-#9999']);
    // Elegido en la revisión: SIN LIMIT global. Un LIMIT sobre el conjunto
    // acotado aún podía perder los eventos más recientes (re-emisiones > 1
    // evento/pedido); el alcance IN es a la vez correcto y acotado.
    expect(sql).not.toMatch(/LIMIT\s+\d+/i);
  });

  it('(1-bis) sin órdenes que mapear → cero consulta a audit_logs', async () => {
    const { prisma, service } = buildHarness({ window: [] });

    const res = await service.listShipments();

    expect(res).toEqual({ total: 0, items: [] });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('(2) la cadena del historial (ShippingQueryAdapter → listShipments) acota loadDeliveryChoices al orderNumber', async () => {
    const { prisma, adapter, deliveryJournalRead, deliveryTypedRead } =
      buildHarness();

    await adapter.listShipments('#1727');

    // Defecto: la lectura de elecciones venía SIN where (todas las filas).
    expect(deliveryJournalRead()).toEqual({
      where: { OR: [{ orderNumber: '#1727' }, { bsaleSerialNumber: '#1727' }] },
      select: { id: true, salesId: true },
    });
    // La lectura tipada hereda el alcance vía los salesId del journal acotado.
    expect(deliveryTypedRead().where).toEqual({
      salesId: { in: ['SALES-#1727'] },
    });
    // El listado (ventana) sigue completo: el acotado es solo de elecciones.
    const windowRead = prisma.orderJournal.findMany.mock.calls
      .map((call: any[]) => call[0])
      .find((args: any) => args?.take === 200);
    expect(windowRead).toBeDefined();
  });

  it('(PRESERVE) sin orderNumber → elecciones con lectura COMPLETA sin where (listados previos sin cambio)', async () => {
    const { adapter, deliveryJournalRead, deliveryTypedRead } = buildHarness();

    await adapter.listShipments(undefined);

    expect(deliveryJournalRead()).toEqual({ select: { id: true, salesId: true } });
    expect(deliveryTypedRead().where).toEqual({
      salesId: { in: ['SALES-#1727', 'SALES-#9999'] },
    });
  });
});
