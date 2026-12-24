import * as fs from 'fs';
import * as path from 'path';
import { DispatchSyncPort } from '../ports/dispatch-sync.port';
import {
  BSALE_DISPATCH_SYNC_COMPLETED,
  BSALE_DISPATCH_SYNC_REVIEW,
  SyncBsaleDispatchesUseCase,
} from './sync-bsale-dispatches.use-case';

/**
 * Doble profundo de `DispatchSyncPort` (G-03): `jest.fn` en cada método,
 * sin importar Prisma ni infraestructura. Se deriva del puerto para que siga
 * su forma si el puerto cambia.
 */
type MockedPortDeep<T> = {
  [P in keyof T]: T[P] extends (...args: any[]) => any
    ? jest.MockedFunction<T[P]>
    : T[P] extends object
      ? MockedPortDeep<T[P]>
      : T[P];
};
type DispatchSyncDouble = MockedPortDeep<DispatchSyncPort>;

function valueAtPath(row: any, path: string[]) {
  return path.reduce((value, key) => value?.[key], row);
}

function matchesWhere(row: any, where: any): boolean {
  if (!where) return true;
  if (where.OR) return where.OR.some((clause: any) => matchesWhere(row, clause));
  if (where.actionCode && row.actionCode !== where.actionCode) return false;
  if (where.targetRef && row.targetRef !== where.targetRef) return false;
  if (where.payloadDiff?.path) {
    return valueAtPath(row.payloadDiff, where.payloadDiff.path) === where.payloadDiff.equals;
  }
  return true;
}

function makeOrder(overrides: Record<string, any> = {}): Record<string, any> {
  return {
    id: 'order-1',
    orderNumber: '#1801',
    documentTypeId: 50,
    bsaleDocumentId: 9001,
    customerDniRuc: '72188944',
    customerName: 'Miguel Angel Rodriguez Carrasco',
    grossTotalPen: '116.00',
    paidAt: new Date('2026-12-01T15:00:00.000Z'),
    state: 'COMPLETED',
    status: 0,
    errorCode: null,
    shipping_guide_number: null,
    shipping_dispatch_serial: null,
    shipping_dispatch_retry: false,
    customer_address: 'Av. Lima 100',
    lines: [
      { bsaleVariantId: 101, quantity: 2, isShippingService: false },
      { bsaleVariantId: 453, quantity: 1, isShippingService: true },
    ],
    ...overrides,
  };
}

function makeShipping(overrides: Record<string, any> = {}) {
  return {
    id: 7001,
    guideId: 8001,
    guideNumber: 'G-8001',
    officeId: 3,
    state: 0,
    shippingDate: new Date('2026-12-02T15:00:00.000Z'),
    clientId: 77,
    clientCode: '72188944',
    recipient: 'Miguel Angel Rodriguez Carrasco',
    guideTotalAmount: 116,
    guideSerial: 'DC01-5125',
    details: [{ variantId: 101, quantity: 2 }],
    ...overrides,
  };
}

function makeHarness({
  orders = [makeOrder()],
  creationAudits = [] as any[],
  finalFlows = {} as Record<string, string>,
  erp = undefined as any,
} = {}) {
  const audits = [...creationAudits];
  const observations: any[] = [];
  const flows = new Map<string, string | null>(orders.map((order) => [order.id, finalFlows[order.id] ?? 'PREPARED']));
  const guides = new Map<string, string>();
  const guideNumbers = new Map<string, string>();
  const retryFlags = new Map<string, boolean>();
  for (const order of orders) {
    if (order.shipping_dispatch_serial) guides.set(order.id, String(order.shipping_dispatch_serial));
    if (order.shipping_guide_number) guideNumbers.set(order.id, String(order.shipping_guide_number));
    if (order.shipping_dispatch_retry === true) retryFlags.set(order.id, true);
  }

  const isEligibleOrder = (order: any) =>
    Boolean(order.bsaleDocumentId) &&
    order.errorCode !== 'BSALE_VOIDED' &&
    !['FAILED', 'ANULADO', 'CANCELED', 'CANCELLED', 'CANCELLED_NO_STOCK'].includes(
      String(order.state ?? '').toUpperCase(),
    );

  const store: any = {
    orderJournal: {
      findUnique: jest.fn(({ where }: any) => orders.find((order) => order.id === where.id) ?? null),
      findMany: jest.fn(() => orders),
    },
    auditLog: {
      findMany: jest.fn(({ where }: any) => audits.filter((row) => matchesWhere(row, where))),
      findFirst: jest.fn(({ where }: any) => audits.find((row) => matchesWhere(row, where)) ?? null),
      create: jest.fn(({ data }: any) => {
        const row = { id: `audit-${audits.length + 1}`, ...data };
        audits.push(row);
        return row;
      }),
    },
    orderObservation: {
      findFirst: jest.fn(({ where }: any) =>
        observations.find((row) => row.orderId === where.orderId && row.text === where.text) ?? null,
      ),
      create: jest.fn(({ data }: any) => {
        const row = { id: `observation-${observations.length + 1}`, ...data };
        observations.push(row);
        return row;
      }),
    },
  };

  store.queryRaw = jest.fn((...args: any[]) => {
    const sqlParts = args[0];
    const sql = Array.isArray(sqlParts) ? sqlParts.join('') : String(sqlParts);
    // Relaciones FUSE (BSALE_SHIPPING_CREATED) — para processFuseRelation
    if (sql.includes('actionCode') && sql.includes('BSALE_SHIPPING_CREATED') && sql.includes('payloadDiff')) {
      return creationAudits
        .filter((a) => a.actionCode === 'BSALE_SHIPPING_CREATED' && a.payloadDiff?.shippingId)
        .map((a) => ({
          targetOrderId: a.targetRef,
          shippingId: Number(a.payloadDiff.shippingId),
          guideId: a.payloadDiff.guideId ? Number(a.payloadDiff.guideId) : null,
          bsaleDocumentId: a.payloadDiff.bsaleDocumentId ? Number(a.payloadDiff.bsaleDocumentId) : null,
        }));
    }
    // Backfill / fallback / retry queries - mirror SQL WHERE predicates accurately
    return (orders as any[])
      .filter((order: any) => {
        const currentGuide = guideNumbers.get(order.id) ?? order.shipping_guide_number ?? '';
        const currentSerial = guides.get(order.id) ?? order.shipping_dispatch_serial ?? '';
        const currentFlow = flows.get(order.id) ?? null;
        const currentRetry = retryFlags.get(order.id) === true;

        // Guard: el serial no puede pertenecer a otro pedido.
        if (sql.includes('shipping_dispatch_serial =') && sql.includes('id <>')) return false;

        // Recovery de seriales (T23/T24): flujo final, sin serial, sin reintento.
        if (sql.includes("shipping_flow_state IN ('DISPATCHED', 'DELIVERED_STORE')")) {
          return (
            ['DISPATCHED', 'DELIVERED_STORE'].includes(String(currentFlow)) &&
            !currentRetry &&
            !currentSerial &&
            [45, 49, 50, 51].includes(Number(order.documentTypeId)) &&
            isEligibleOrder(order)
          );
        }

        // Pending BSale dispatch retry query (T22)
        if (sql.includes('shipping_dispatch_retry = TRUE')) {
          return (
            currentRetry &&
            currentFlow === 'DISPATCHED' &&
            !currentSerial &&
            [45, 50].includes(Number(order.documentTypeId)) &&
            isEligibleOrder(order)
          );
        }
        // Check if query is for orders with NO guide number
        if (sql.includes("shipping_guide_number IS NULL OR shipping_guide_number = ''")) {
          return currentFlow === 'DISPATCHED' && !currentGuide && isEligibleOrder(order);
        }
        // Check if query is for orders WITH guide number but NO dispatch_serial
        if (
          sql.includes('shipping_guide_number IS NOT NULL') &&
          sql.includes("shipping_dispatch_serial IS NULL OR shipping_dispatch_serial = ''")
        ) {
          return (
            currentFlow === 'DISPATCHED' &&
            Boolean(currentGuide) &&
            !currentSerial &&
            isEligibleOrder(order)
          );
        }
        // Generic DISPATCHED filter (for tests that don't specify guide number conditions)
        if (
          sql.includes("shipping_flow_state = 'DISPATCHED'") &&
          !sql.includes('shipping_guide_number IS NULL') &&
          !sql.includes('shipping_guide_number IS NOT NULL')
        ) {
          if (sql.includes('shipping_dispatch_retry = FALSE') && currentRetry) return false;
          return currentFlow === 'DISPATCHED' && isEligibleOrder(order);
        }
        // loadFlowStates query: SELECT id, shipping_flow_state FROM orders_journal WHERE id IN (...)
        if (sql.includes('SELECT id, shipping_flow_state') && sql.includes('WHERE id IN')) {
          return true;
        }
        return true;
      })
      .map((order) => ({
        ...order,
        shipping_guide_number: guideNumbers.get(order.id) ?? order.shipping_guide_number ?? null,
        shipping_dispatch_serial: guides.get(order.id) ?? order.shipping_dispatch_serial ?? null,
        shipping_dispatch_retry: retryFlags.get(order.id) === true,
        saleAt: order.paidAt,
        shipping_flow_state: flows.get(order.id) ?? null,
      }));
  });
  store.executeRaw = jest.fn((...args: any[]) => {
    // args[0] can be a TemplateStringsArray (for Prisma $executeRaw`...`)
    const sqlParts = args[0];
    const sql = Array.isArray(sqlParts) ? sqlParts.join('') : String(sqlParts);
    // Flatten values - Prisma may pass template string objects
    const flatValues: any[] = [];
    const collectValues = (arr: any[]) => {
      for (const v of arr) {
        if (v && typeof v === 'object' && v.strings && v.values) {
          collectValues(v.values);
        } else if (Array.isArray(v)) {
          collectValues(v);
        } else {
          flatValues.push(v);
        }
      }
    };
    collectValues(args.slice(1));
    const values = flatValues;
    const isClose = sql.includes('SET shipping_flow_state');
    const isBackfill = sql.includes('shipping_dispatch_serial') && !isClose;
    const isRetryOnly =
      sql.includes('shipping_dispatch_retry') && !isClose && !isBackfill;

    if (isRetryOnly) {
      const orderId = values[0];
      const order = orders.find((candidate) => candidate.id === orderId);
      if (!order) return 0;
      retryFlags.set(orderId, sql.includes('shipping_dispatch_retry = TRUE'));
      return 1;
    }

    if (!isClose && !isBackfill) return 1;

    let guideSerial: any;
    let orderId: any;
    let expectedBsaleDocumentId: any;
    if (isClose) {
      guideSerial = values[1];
      orderId = values[3];
      expectedBsaleDocumentId = values[4];
    } else if (isBackfill) {
      if (values.length === 3) {
        guideSerial = values[0];
        orderId = values[2];
      } else {
        guideSerial = values[0];
        orderId = values[1];
      }
    }

    const order = orders.find((candidate) => candidate.id === orderId);
    const currentFlow = flows.get(orderId);
    if (!order) return 0;

    if (!isClose) {
      if (!['DISPATCHED', 'DELIVERED_STORE'].includes(String(currentFlow))) return 0;
      const setsGuideNumber = sql.includes('shipping_guide_number =');
      const existingGuide = guideNumbers.get(orderId) ?? order.shipping_guide_number ?? '';
      const existingSerial = guides.get(orderId) ?? order.shipping_dispatch_serial ?? '';
      if (setsGuideNumber && existingGuide) return 0;
      if (!setsGuideNumber && sql.includes('shipping_guide_number IS NOT NULL') && !existingGuide) {
        return 0;
      }
      if (sql.includes("shipping_dispatch_serial IS NULL OR shipping_dispatch_serial = ''") && existingSerial) {
        return 0;
      }
      if (guideSerial && !existingSerial) guides.set(orderId, String(guideSerial));
      if (setsGuideNumber && guideSerial && !existingGuide) {
        guideNumbers.set(orderId, String(guideSerial));
      }
      if (sql.includes('shipping_dispatch_retry = FALSE')) {
        retryFlags.set(orderId, false);
      }
      return 1;
    }

    const nextFlow = values[0];
    if (expectedBsaleDocumentId && order.bsaleDocumentId !== expectedBsaleDocumentId) return 0;
    if (currentFlow === 'DISPATCHED' || currentFlow === 'DELIVERED_STORE') return 0;
    if (order.state === 'FAILED' || order.errorCode === 'BSALE_VOIDED') return 0;
    if (guideSerial) {
      guides.set(orderId, String(guideSerial));
      if (!guideNumbers.get(orderId)) guideNumbers.set(orderId, String(guideSerial));
    }
    if (nextFlow) flows.set(orderId, nextFlow);
    retryFlags.set(orderId, false);
    return 1;
  });
  store.transaction = jest.fn((callback: any) => callback(store));

  const reader = {
    readByRelation: jest.fn(),
    readDocumentDispatchFacts: jest.fn().mockResolvedValue({
      details: [{ variantId: 101, quantity: 2 }],
      totalAmount: 116,
    }),
    listRecentActive: jest.fn().mockResolvedValue([]),
  };

  // Doble del puerto: implementa DispatchSyncPort sin Prisma (G-03).
  const portDouble = store as unknown as DispatchSyncDouble;
  return {
    store: portDouble,
    reader,
    audits,
    observations,
    flows,
    guides,
    guideNumbers,
    retryFlags,
    orders,
    useCase: new SyncBsaleDispatchesUseCase(portDouble, reader as any, erp),
  };
}

describe('SyncBsaleDispatchesUseCase (S11)', () => {
  it('closes a FUSE-created dispatch only through its exact active shipping relation and is idempotent', async () => {
    const harness = makeHarness({
      creationAudits: [
        {
          actionCode: 'BSALE_SHIPPING_CREATED',
          targetRef: 'order-1',
          payloadDiff: { bsaleDocumentId: 9001, shippingId: 7001, guideId: 8001 },
        },
      ],
    });
    harness.reader.readByRelation.mockResolvedValue(makeShipping());

    const first = await harness.useCase.execute();
    const second = await harness.useCase.execute();

    expect(first.closed).toBe(1);
    expect(harness.flows.get('order-1')).toBe('DISPATCHED');
    expect(harness.reader.readByRelation).toHaveBeenCalledWith({ shippingId: 7001, guideId: 8001 });
    expect(harness.audits.filter((row) => row.actionCode === BSALE_DISPATCH_SYNC_COMPLETED)).toHaveLength(1);
    expect(harness.observations).toHaveLength(1);
    expect(second.closed).toBe(0);
    expect(harness.audits.filter((row) => row.actionCode === BSALE_DISPATCH_SYNC_COMPLETED)).toHaveLength(1);
    expect(harness.observations).toHaveLength(1);
  });

  it('does not close a replacement document when the order changes during the shipping read', async () => {
    const harness = makeHarness({
      creationAudits: [
        {
          actionCode: 'BSALE_SHIPPING_CREATED',
          targetRef: 'order-1',
          payloadDiff: { bsaleDocumentId: 9001, shippingId: 7001 },
        },
      ],
    });
    harness.reader.readByRelation.mockImplementation(async () => {
      harness.orders[0].bsaleDocumentId = 9002;
      harness.orders[0].state = 'VALIDATED';
      harness.orders[0].errorCode = null;
      return makeShipping();
    });

    await harness.useCase.execute();

    expect(harness.flows.get('order-1')).toBe('PREPARED');
    expect(
      harness.audits.filter((row) => row.actionCode === BSALE_DISPATCH_SYNC_COMPLETED),
    ).toHaveLength(0);
  });

  it('never closes a FUSE relation when the verified dispatch has partial quantities', async () => {
    const harness = makeHarness({
      creationAudits: [
        {
          actionCode: 'BSALE_SHIPPING_CREATED',
          targetRef: 'order-1',
          payloadDiff: { bsaleDocumentId: 9001, shippingId: 7001 },
        },
      ],
    });
    harness.reader.readByRelation.mockResolvedValue(
      makeShipping({ details: [{ variantId: 101, quantity: 1 }] }),
    );

    const result = await harness.useCase.execute();

    expect(result.closed).toBe(0);
    expect(harness.flows.get('order-1')).toBe('PREPARED');
    expect(harness.audits.find((row) => row.actionCode === BSALE_DISPATCH_SYNC_REVIEW)?.payloadDiff).toMatchObject({
      reason: 'PARTIAL_QUANTITY_DISPATCH',
      candidateIds: ['order-1'],
    });
  });

  it('supports an exact guideId relation and closes pickup types 49/51 as DELIVERED_STORE', async () => {
    const order = makeOrder({ id: 'pickup-1', documentTypeId: 49 });
    const harness = makeHarness({
      orders: [order],
      creationAudits: [
        {
          actionCode: 'BSALE_SHIPPING_CREATED',
          targetRef: order.id,
          payloadDiff: { bsaleDocumentId: 9001, guideId: 8001 },
        },
      ],
    });
    harness.reader.readByRelation.mockResolvedValue(makeShipping());

    const result = await harness.useCase.execute();

    expect(result.closed).toBe(1);
    expect(harness.flows.get(order.id)).toBe('DELIVERED_STORE');
    expect(harness.reader.readByRelation).toHaveBeenCalledWith({ shippingId: undefined, guideId: 8001 });
  });

  it('never closes an inactive, voided, cancelled, or already-final flow', async () => {
    const inactive = makeHarness({
      creationAudits: [
        {
          actionCode: 'BSALE_SHIPPING_CREATED',
          targetRef: 'order-1',
          payloadDiff: { shippingId: 7001, bsaleDocumentId: 9001 },
        },
      ],
    });
    inactive.reader.readByRelation.mockResolvedValue(makeShipping({ state: 1 }));
    expect((await inactive.useCase.execute()).closed).toBe(0);
    expect(inactive.flows.get('order-1')).toBe('PREPARED');

    const voidedOrder = makeOrder({ state: 'FAILED', errorCode: 'BSALE_VOIDED' });
    const voided = makeHarness({
      orders: [voidedOrder],
      creationAudits: [
        {
          actionCode: 'BSALE_SHIPPING_CREATED',
          targetRef: voidedOrder.id,
          payloadDiff: { shippingId: 7001, bsaleDocumentId: 9001 },
        },
      ],
    });
    voided.reader.readByRelation.mockResolvedValue(makeShipping());
    expect((await voided.useCase.execute()).closed).toBe(0);
    expect(voided.audits.filter((row) => row.actionCode === BSALE_DISPATCH_SYNC_COMPLETED)).toHaveLength(0);

    const final = makeHarness({
      finalFlows: { 'order-1': 'DISPATCHED' },
      creationAudits: [
        {
          actionCode: 'BSALE_SHIPPING_CREATED',
          targetRef: 'order-1',
          payloadDiff: { shippingId: 7001, bsaleDocumentId: 9001 },
        },
      ],
    });
    expect((await final.useCase.execute()).closed).toBe(0);
    expect(final.flows.get('order-1')).toBe('DISPATCHED');
    expect(
      final.audits.filter((row) => row.actionCode === BSALE_DISPATCH_SYNC_COMPLETED),
    ).toHaveLength(0);
  });

  it('closes one unique complete external match, persists its relation, and excludes courier service lines from the physical multiset', async () => {
    const harness = makeHarness();
    harness.reader.listRecentActive.mockResolvedValue([makeShipping()]);

    const first = await harness.useCase.execute();
    const second = await harness.useCase.execute();

    expect(first.closed).toBe(1);
    expect(harness.flows.get('order-1')).toBe('DISPATCHED');
    const completed = harness.audits.filter((row) => row.actionCode === BSALE_DISPATCH_SYNC_COMPLETED);
    expect(completed).toHaveLength(1);
    expect(completed[0].payloadDiff).toMatchObject({
      shippingId: 7001,
      guideId: 8001,
      source: 'BSALE_EXTERNAL',
      matchedBy: 'UNIQUE_COMPLETE_MATCH',
    });
    expect(second.closed).toBe(0);
    expect(harness.audits.filter((row) => row.actionCode === BSALE_DISPATCH_SYNC_COMPLETED)).toHaveLength(1);
  });

  it('records an honest ambiguous review with every candidate id and never closes on repeated runs', async () => {
    const secondOrder = makeOrder({ id: 'order-2', orderNumber: '#1802', bsaleDocumentId: 9002 });
    const harness = makeHarness({ orders: [makeOrder(), secondOrder] });
    harness.reader.listRecentActive.mockResolvedValue([makeShipping()]);

    await harness.useCase.execute();
    await harness.useCase.execute();

    expect(harness.flows.get('order-1')).toBe('PREPARED');
    expect(harness.flows.get('order-2')).toBe('PREPARED');
    const reviews = harness.audits.filter((row) => row.actionCode === BSALE_DISPATCH_SYNC_REVIEW);
    expect(reviews).toHaveLength(1);
    expect(reviews[0].payloadDiff).toMatchObject({
      reason: 'AMBIGUOUS_MATCH',
      candidateIds: ['order-1', 'order-2'],
    });
    expect(harness.observations).toHaveLength(2);
  });

  it('deduplicates an ambiguous review when two cron cycles interleave', async () => {
    const secondOrder = makeOrder({ id: 'order-2', orderNumber: '#1802', bsaleDocumentId: 9002 });
    const harness = makeHarness({ orders: [makeOrder(), secondOrder] });
    harness.reader.listRecentActive.mockResolvedValue([makeShipping()]);

    // Hold both cycles at the completion-relation read so they reach the
    // review critical section together. The transaction model then serializes
    // the advisory-lock critical section like PostgreSQL does across processes.
    const originalFindFirst = harness.store.auditLog.findFirst.getMockImplementation()!;
    let relationReads = 0;
    let releaseRelations!: () => void;
    const relationGate = new Promise<void>((resolve) => {
      releaseRelations = resolve;
    });
    harness.store.auditLog.findFirst.mockImplementation((args: any) => {
      if (args.where?.actionCode === BSALE_DISPATCH_SYNC_COMPLETED) {
        relationReads += 1;
        if (relationReads === 2) releaseRelations();
        return relationGate.then(() => originalFindFirst(args));
      }
      return originalFindFirst(args);
    });

    let transactionQueue = Promise.resolve();
    harness.store.transaction.mockImplementation((callback: any) => {
      const run = transactionQueue.then(() => callback(harness.store));
      transactionQueue = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    });
    // The lock column is `void`: it must use $executeRaw. $queryRaw fails to
    // deserialize it in production and silently aborts every shipping.
    const originalExecuteRaw = harness.store.executeRaw.getMockImplementation() as (
      ...args: any[]
    ) => any;
    const lockKeys: string[] = [];
    harness.store.queryRaw.mockImplementation((...args: any[]) => {
      const sql = String(args[0].join('?'));
      if (sql.includes('pg_advisory_xact_lock')) throw new Error('lock must use $executeRaw');
      return Promise.resolve([]);
    });
    harness.store.executeRaw.mockImplementation((...args: any[]) => {
      const sql = String(args[0].join('?'));
      if (sql.includes('pg_advisory_xact_lock')) {
        lockKeys.push(String(args[1]));
        return Promise.resolve(1);
      }
      return originalExecuteRaw(...args);
    });

    await Promise.all([harness.useCase.execute(), harness.useCase.execute()]);

    expect(harness.audits.filter((row) => row.actionCode === BSALE_DISPATCH_SYNC_REVIEW)).toHaveLength(1);
    expect(harness.observations).toHaveLength(2);
    expect(lockKeys).toHaveLength(2);
    expect(new Set(lockKeys).size).toBe(1);
  });

  it('does not infer an external dispatch from products/date alone when client identity differs', async () => {
    const harness = makeHarness();
    harness.reader.listRecentActive.mockResolvedValue([makeShipping({ clientCode: '00000000' })]);

    await harness.useCase.execute();

    expect(harness.flows.get('order-1')).toBe('PREPARED');
    const review = harness.audits.find((row) => row.actionCode === BSALE_DISPATCH_SYNC_REVIEW);
    expect(review?.payloadDiff).toMatchObject({ reason: 'NO_MATCH', candidateIds: [] });
    expect(harness.observations).toHaveLength(0);
  });

  it('never closes a partial quantity dispatch and records the compatible candidate for review', async () => {
    const harness = makeHarness();
    harness.reader.listRecentActive.mockResolvedValue([
      makeShipping({ details: [{ variantId: 101, quantity: 1 }] }),
    ]);

    await harness.useCase.execute();

    expect(harness.flows.get('order-1')).toBe('PREPARED');
    const review = harness.audits.find((row) => row.actionCode === BSALE_DISPATCH_SYNC_REVIEW);
    expect(review?.payloadDiff).toMatchObject({
      reason: 'PARTIAL_QUANTITY_DISPATCH',
      candidateIds: ['order-1'],
    });
  });

  it('rejects invalid sale/shipping chronology even when client and quantities match', async () => {
    const harness = makeHarness();
    harness.reader.listRecentActive.mockResolvedValue([
      makeShipping({ shippingDate: new Date('2026-11-30T15:00:00.000Z') }),
    ]);

    await harness.useCase.execute();

    expect(harness.flows.get('order-1')).toBe('PREPARED');
    expect(harness.audits.find((row) => row.actionCode === BSALE_DISPATCH_SYNC_REVIEW)?.payloadDiff.reason).toBe('NO_MATCH');
  });

  it('closes an external dispatch without client data only when recipient and amount match exactly', async () => {
    const harness = makeHarness();
    harness.reader.listRecentActive.mockResolvedValue([
      makeShipping({ clientId: null, clientCode: null }),
    ]);

    const result = await harness.useCase.execute();

    expect(result.closed).toBe(1);
    expect(harness.flows.get('order-1')).toBe('DISPATCHED');
  });

  it('does not close a recipient match when the dispatch amount differs', async () => {
    const harness = makeHarness();
    harness.reader.listRecentActive.mockResolvedValue([
      makeShipping({ clientId: null, clientCode: null, guideTotalAmount: 117 }),
    ]);

    await harness.useCase.execute();

    expect(harness.flows.get('order-1')).toBe('PREPARED');
    expect(harness.audits.find((row) => row.actionCode === BSALE_DISPATCH_SYNC_REVIEW)?.payloadDiff.reason).toBe('NO_MATCH');
  });

  it('backfills DC01 guide serial on an already dispatched order without changing its flow', async () => {
    const harness = makeHarness({
      finalFlows: { 'order-1': 'DISPATCHED' },
      orders: [makeOrder({ shipping_guide_number: 'G-8001' })],
    });
    harness.reader.listRecentActive.mockResolvedValue([
      makeShipping({ clientId: null, clientCode: null }),
    ]);

    await harness.useCase.execute();

    expect(harness.flows.get('order-1')).toBe('DISPATCHED');
    expect(harness.guides.get('order-1')).toBe('DC01-5125');
    // La recuperación por documento (T23/T24) vincula el serial sin tocar el
    // flujo y deja observación de trazabilidad en el pedido.
    expect(harness.observations.some((obs) => String(obs.text).includes('DC01-5125'))).toBe(true);
  });

  it('persists DC01 on fallback closure without duplicate audits on rerun', async () => {
    const harness = makeHarness();
    harness.reader.listRecentActive.mockResolvedValue([
      makeShipping({ clientId: null, clientCode: null }),
    ]);

    expect((await harness.useCase.execute()).closed).toBe(1);
    expect((await harness.useCase.execute()).closed).toBe(0);

    expect(harness.guides.get('order-1')).toBe('DC01-5125');
    expect(harness.audits.filter(
      (row) => row.actionCode === BSALE_DISPATCH_SYNC_COMPLETED,
    )).toHaveLength(1);
  });

  it('rechaza vincular un despacho a nombre de otra persona aunque ítems y total coincidan', async () => {
    const harness = makeHarness({ finalFlows: { 'order-1': 'DISPATCHED' } });
    harness.reader.listRecentActive.mockResolvedValue([
      makeShipping({ clientId: null, clientCode: '00000000', recipient: 'EDSON ARTURO BAZO ESTEBAN' }),
    ]);

    const result = await harness.useCase.execute();

    expect(result.recovered).toBe(0);
    expect(harness.guides.get('order-1')).toBeUndefined();
    expect(harness.audits.filter(
      (row) => row.actionCode === BSALE_DISPATCH_SYNC_COMPLETED,
    )).toHaveLength(0);
  });

  it('does not fall back when a client relation exists but code is unresolved', async () => {
    const harness = makeHarness();
    harness.reader.listRecentActive.mockResolvedValue([
      makeShipping({ clientId: 77, clientCode: null }),
    ]);

    await harness.useCase.execute();

    expect(harness.flows.get('order-1')).toBe('PREPARED');
  });

  it('rejects adjacent two-decimal amount mismatches', async () => {
    const harness = makeHarness({
      orders: [makeOrder({ grossTotalPen: '100.01' })],
    });
    harness.reader.listRecentActive.mockResolvedValue([
      makeShipping({ clientId: null, clientCode: null, guideTotalAmount: 100.02 }),
    ]);

    await harness.useCase.execute();

    expect(harness.flows.get('order-1')).toBe('PREPARED');
  });

  it('T21: backfills DC01 on doc-45 DISPATCHED order with courier guide, preserves guide number, and clears retry flag', async () => {
    const harness = makeHarness({
      finalFlows: { 'order-1': 'DISPATCHED' },
      orders: [
        makeOrder({
          documentTypeId: 45,
          bsaleDocumentId: 18207,
          shipping_guide_number: '3299552',
          shipping_dispatch_serial: null,
          shipping_dispatch_retry: true,
        }),
      ],
    });
    harness.reader.listRecentActive.mockResolvedValue([
      makeShipping({
        id: 11736,
        guideId: 8002,
        clientId: 77,
        clientCode: '72188944',
        recipient: 'CLIENTE FUSE',
        guideTotalAmount: null,
        guideSerial: 'DC01-5158',
        details: [{ variantId: 101, quantity: 2 }],
      }),
    ]);

    await harness.useCase.execute();

    expect(harness.flows.get('order-1')).toBe('DISPATCHED');
    expect(harness.guideNumbers.get('order-1')).toBe('3299552');
    expect(harness.guides.get('order-1')).toBe('DC01-5158');
    expect(harness.retryFlags.get('order-1')).toBe(false);
    expect(
      harness.audits.some(
        (row) =>
          row.actionCode === BSALE_DISPATCH_SYNC_COMPLETED &&
          row.targetRef === 'order-1' &&
          row.payloadDiff?.guideSerial === 'DC01-5158' &&
          row.payloadDiff?.flowUnchanged === true,
      ),
    ).toBe(true);
  });

  it('T22: retries pending failed BSale dispatch, persists DC01, clears shipping_dispatch_retry, and audits BSALE_SHIPPING_CREATED', async () => {
    const erp = {
      createDocumentShipping: jest.fn().mockResolvedValue({
        shippingId: 12055,
        guideNumber: 5163,
        guideSerial: 'DC01-5163',
      }),
    };
    const harness = makeHarness({
      finalFlows: { 'order-1': 'DISPATCHED' },
      orders: [
        makeOrder({
          documentTypeId: 45,
          bsaleDocumentId: 18207,
          shipping_guide_number: '106612405',
          shipping_dispatch_serial: null,
          shipping_dispatch_retry: true,
        }),
      ],
      erp,
    });

    const result = await harness.useCase.execute();

    expect(erp.createDocumentShipping).toHaveBeenCalledWith(
      expect.objectContaining({
        bsaleDocumentId: 18207,
        observation: expect.stringContaining('106612405'),
      }),
    );
    expect(result.retried).toBe(1);
    expect(harness.guides.get('order-1')).toBe('DC01-5163');
    expect(harness.guideNumbers.get('order-1')).toBe('106612405');
    expect(harness.retryFlags.get('order-1')).toBe(false);
    expect(
      harness.audits.some(
        (row) =>
          row.actionCode === 'BSALE_SHIPPING_CREATED' &&
          row.targetRef === 'order-1' &&
          row.payloadDiff?.dispatchSerial === 'DC01-5163' &&
          row.payloadDiff?.retried === true,
      ),
    ).toBe(true);
    expect(harness.observations.some((obs) => obs.text.includes('DC01-5163'))).toBe(true);
  });

  it('T22: keeps shipping_dispatch_retry=true when BSale retry fails and continues with remaining orders', async () => {
    const erp = {
      createDocumentShipping: jest
        .fn()
        .mockRejectedValueOnce(new Error('Invalid quantity'))
        .mockResolvedValueOnce({
          shippingId: 12056,
          guideNumber: 5164,
          guideSerial: 'DC01-5164',
        }),
    };
    const harness = makeHarness({
      finalFlows: { 'order-1': 'DISPATCHED', 'order-2': 'DISPATCHED' },
      orders: [
        makeOrder({
          id: 'order-1',
          orderNumber: '#1744',
          documentTypeId: 45,
          bsaleDocumentId: 18207,
          shipping_guide_number: '106612405',
          shipping_dispatch_serial: null,
          shipping_dispatch_retry: true,
        }),
        makeOrder({
          id: 'order-2',
          orderNumber: '#1745',
          documentTypeId: 50,
          bsaleDocumentId: 18208,
          shipping_guide_number: '46009998-26',
          shipping_dispatch_serial: null,
          shipping_dispatch_retry: true,
        }),
      ],
      erp,
    });

    const result = await harness.useCase.execute();

    expect(result.errors).toBe(1);
    expect(result.retried).toBe(1);
    expect(harness.retryFlags.get('order-1')).toBe(true);
    expect(harness.guides.get('order-1')).toBeUndefined();
    expect(harness.retryFlags.get('order-2')).toBe(false);
    expect(harness.guides.get('order-2')).toBe('DC01-5164');
    expect(
      harness.audits.some(
        (row) =>
          row.actionCode === 'BSALE_SHIPPING_FAILED' &&
          row.targetRef === 'order-1' &&
          row.payloadDiff?.dispatchRetry === true &&
          row.payloadDiff?.retried === true,
      ),
    ).toBe(true);
  });

  it('T22: does not call createDocumentShipping again if BSALE_SHIPPING_CREATED already exists for that document', async () => {
    const erp = {
      createDocumentShipping: jest.fn(),
    };
    const harness = makeHarness({
      finalFlows: { 'order-1': 'DISPATCHED' },
      orders: [
        makeOrder({
          documentTypeId: 50,
          bsaleDocumentId: 9001,
          shipping_guide_number: '46009999-26',
          shipping_dispatch_serial: null,
          shipping_dispatch_retry: true,
        }),
      ],
      creationAudits: [
        {
          actionCode: 'BSALE_SHIPPING_CREATED',
          targetRef: 'order-1',
          payloadDiff: { bsaleDocumentId: 9001, shippingId: 7001 },
        },
      ],
      erp,
    });
    harness.reader.readByRelation.mockResolvedValue(
      makeShipping({ id: 7001, guideSerial: 'DC01-5199' }),
    );

    const result = await harness.useCase.execute();

    expect(erp.createDocumentShipping).not.toHaveBeenCalled();
    expect(result.retried).toBe(1);
    expect(harness.guides.get('order-1')).toBe('DC01-5199');
    expect(harness.retryFlags.get('order-1')).toBe(false);
  });

  it('T23: vincula el DC01 que ya existía en BSale desde la relación auditada, sin crear un despacho nuevo', async () => {
    const erp = { createDocumentShipping: jest.fn() };
    const harness = makeHarness({
      finalFlows: { 'order-1': 'DISPATCHED' },
      orders: [
        makeOrder({
          documentTypeId: 50,
          bsaleDocumentId: 18201,
          shipping_guide_number: '3298974',
          shipping_dispatch_serial: null,
          shipping_dispatch_retry: false,
        }),
      ],
      creationAudits: [
        {
          actionCode: 'BSALE_SHIPPING_CREATED',
          targetRef: 'order-1',
          payloadDiff: { bsaleDocumentId: 18201, shippingId: 11843, guideNumber: 5179 },
        },
      ],
      erp,
    });
    harness.reader.readByRelation.mockResolvedValue(
      makeShipping({ id: 11843, guideId: 18346, guideNumber: '5179', guideSerial: 'DC01-5179' }),
    );

    const result = await harness.useCase.execute();

    expect(erp.createDocumentShipping).not.toHaveBeenCalled();
    expect(result.recovered).toBe(1);
    expect(harness.guides.get('order-1')).toBe('DC01-5179');
    expect(harness.retryFlags.get('order-1')).toBe(false);
    expect(
      harness.observations.some(
        (obs) => obs.orderId === 'order-1' && String(obs.text).includes('DC01-5179'),
      ),
    ).toBe(true);
  });

  it('T23: no vincula nada cuando el despacho BSale no coincide con las líneas físicas del pedido', async () => {
    const harness = makeHarness({
      finalFlows: { 'order-1': 'DISPATCHED' },
      orders: [
        makeOrder({
          documentTypeId: 50,
          bsaleDocumentId: 18201,
          shipping_guide_number: '3298974',
          shipping_dispatch_serial: null,
        }),
      ],
      creationAudits: [
        {
          actionCode: 'BSALE_SHIPPING_CREATED',
          targetRef: 'order-1',
          payloadDiff: { bsaleDocumentId: 18201, shippingId: 11843 },
        },
      ],
    });
    harness.reader.readByRelation.mockResolvedValue(
      makeShipping({ id: 11843, guideSerial: 'DC01-5179', details: [{ variantId: 999, quantity: 1 }] }),
    );

    const result = await harness.useCase.execute();

    expect(result.recovered).toBe(0);
    expect(harness.guides.get('order-1')).toBeUndefined();
  });

  it('T23: no vincula nada cuando no existe una relación auditada creada por FUSE', async () => {
    const harness = makeHarness({
      finalFlows: { 'order-1': 'DISPATCHED' },
      orders: [
        makeOrder({
          documentTypeId: 50,
          bsaleDocumentId: 18201,
          shipping_guide_number: '3298974',
          shipping_dispatch_serial: null,
        }),
      ],
    });

    const result = await harness.useCase.execute();

    expect(result.recovered).toBe(0);
    expect(harness.reader.readByRelation).not.toHaveBeenCalled();
    expect(harness.guides.get('order-1')).toBeUndefined();
  });

  it('T24: vincula el DC01 de un pedido entregado en tienda sin auditoría cuando ítems y total coinciden con un solo despacho', async () => {
    const harness = makeHarness({
      finalFlows: { 'order-1': 'DELIVERED_STORE' },
      orders: [
        makeOrder({
          documentTypeId: 49,
          bsaleDocumentId: 18310,
          customerName: 'GEORGE ALBERT CCAPA CHAMBI',
          shipping_dispatch_serial: null,
        }),
      ],
    });
    harness.reader.readDocumentDispatchFacts.mockResolvedValue({
      details: [{ variantId: 1341, quantity: 1 }],
      totalAmount: 45,
    });
    harness.reader.listRecentActive.mockResolvedValue([
      makeShipping({
        id: 11826,
        guideSerial: 'DC01-5166',
        guideTotalAmount: 45,
        recipient: 'GEORGE ALBERT CCAPA CHAMBI',
        details: [{ variantId: 1341, quantity: 1 }],
      }),
    ]);

    const result = await harness.useCase.execute();

    expect(result.recovered).toBe(1);
    expect(harness.guides.get('order-1')).toBe('DC01-5166');
    expect(harness.flows.get('order-1')).toBe('DELIVERED_STORE');
  });

  it('T24: desempata varios despachos con los mismos ítems y total solo por el destinatario', async () => {
    const harness = makeHarness({
      finalFlows: { 'order-1': 'DELIVERED_STORE' },
      orders: [
        makeOrder({
          documentTypeId: 49,
          bsaleDocumentId: 18148,
          customerName: 'Felipe Guerra Egoavil',
          shipping_dispatch_serial: null,
        }),
      ],
    });
    harness.reader.readDocumentDispatchFacts.mockResolvedValue({
      details: [{ variantId: 1554, quantity: 1 }],
      totalAmount: 89.1,
    });
    harness.reader.listRecentActive.mockResolvedValue([
      makeShipping({ id: 11572, guideSerial: 'DC01-5043', guideTotalAmount: 89.1, recipient: 'JUAN RODRIGO CHUCHON LUERA', details: [{ variantId: 1554, quantity: 1 }] }),
      makeShipping({ id: 11583, guideSerial: 'DC01-5054', guideTotalAmount: 89.1, recipient: 'YEISON RAFAEL MANDUJANO HUAYTA', details: [{ variantId: 1554, quantity: 1 }] }),
      makeShipping({ id: 11705, guideSerial: 'DC01-5138', guideTotalAmount: 89.1, recipient: 'FELIPE LUCIANO GUERRA EGOAVIL', details: [{ variantId: 1554, quantity: 1 }] }),
    ]);

    const result = await harness.useCase.execute();

    expect(result.recovered).toBe(1);
    expect(harness.guides.get('order-1')).toBe('DC01-5138');
  });

  it('T24: no vincula nada cuando ningún despacho coincide con el total del documento', async () => {
    const harness = makeHarness({
      finalFlows: { 'order-1': 'DELIVERED_STORE' },
      orders: [
        makeOrder({
          documentTypeId: 51,
          bsaleDocumentId: 18210,
          customerName: 'JESUS DANIEL CAYANI CONTRERAS',
          shipping_dispatch_serial: null,
        }),
      ],
    });
    harness.reader.readDocumentDispatchFacts.mockResolvedValue({
      details: [{ variantId: 1498, quantity: 1 }],
      totalAmount: 0,
    });
    harness.reader.listRecentActive.mockResolvedValue([
      makeShipping({ id: 11431, guideSerial: 'DC01-4971', guideTotalAmount: 125, recipient: 'FERNANDO GABRIEL BEGAZO HUARAYA', details: [{ variantId: 1498, quantity: 1 }] }),
      makeShipping({ id: 11643, guideSerial: 'DC01-5100', guideTotalAmount: 126.65, recipient: 'José David', details: [{ variantId: 1498, quantity: 1 }] }),
    ]);

    const result = await harness.useCase.execute();

    expect(result.recovered).toBe(0);
    expect(harness.guides.get('order-1')).toBeUndefined();
  });

  it('T25: acepta el destinatario con una letra de diferencia en el apellido (#1742)', async () => {
    const harness = makeHarness({
      finalFlows: { 'order-1': 'DELIVERED_STORE' },
      orders: [
        makeOrder({
          documentTypeId: 49,
          bsaleDocumentId: 18196,
          customerName: 'Leonardo Pinilllos',
          shipping_dispatch_serial: null,
        }),
      ],
    });
    harness.reader.readDocumentDispatchFacts.mockResolvedValue({
      details: [
        { variantId: 1136, quantity: 1 },
        { variantId: 1342, quantity: 1 },
      ],
      totalAmount: 99.36,
    });
    harness.reader.listRecentActive.mockResolvedValue([
      makeShipping({
        id: 11732,
        guideSerial: 'DC01-5157',
        guideTotalAmount: 99.36,
        recipient: 'LEONARDO ALFREDO PINILLOS HUAMAN',
        details: [
          { variantId: 1136, quantity: 1 },
          { variantId: 1342, quantity: 1 },
        ],
      }),
    ]);

    const result = await harness.useCase.execute();

    expect(result.recovered).toBe(1);
    expect(harness.guides.get('order-1')).toBe('DC01-5157');
  });
});

describe('G-03 — la capa de aplicación de la sincronización no depende de Prisma', () => {
  it('ni el caso de uso ni su puerto importan @prisma/* ni infraestructura', () => {
    const forbidden: string[] = [];
    const applicationFiles = [
      'modules/sales/application/use-cases/sync-bsale-dispatches.use-case.ts',
      'modules/sales/application/ports/dispatch-sync.port.ts',
    ];
    for (const relative of applicationFiles) {
      const absolute = path.join(process.cwd(), 'src', relative);
      if (!fs.existsSync(absolute)) {
        forbidden.push(`${relative}: falta el archivo`);
        continue;
      }
      const source = fs.readFileSync(absolute, 'utf8');
      for (const match of source.matchAll(/from\s+'([^']+)'/g)) {
        const spec = match[1];
        if (spec.startsWith('@prisma/') || spec.includes('infrastructure')) {
          forbidden.push(`${relative} importa '${spec}'`);
        }
      }
    }
    expect(forbidden).toEqual([]);
  });
});
