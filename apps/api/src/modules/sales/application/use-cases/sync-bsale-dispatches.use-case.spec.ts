import * as fs from 'fs';
import * as path from 'path';
import {
  BSALE_DISPATCH_SYNC_COMPLETED,
  BSALE_DISPATCH_SYNC_REVIEW,
  SyncBsaleDispatchesUseCase,
} from './sync-bsale-dispatches.use-case';
import { makeHarness, makeOrder, makeShipping } from './sync-bsale-dispatches.harness';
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

describe('SyncBsaleDispatchesUseCase — dual-write al espejo orders/order_shipments (Fase 2)', () => {
  const makeDualWrite = () => ({
    syncOrder: jest
      .fn()
      .mockResolvedValue({ ok: true, orderAction: 'updated', shipmentAction: 'updated' }),
  });

  it('cierre de despacho en orders_journal → syncOrder del espejo tras el commit del tx', async () => {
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
    const dualWrite = makeDualWrite();
    const useCase = new SyncBsaleDispatchesUseCase(
      harness.store,
      harness.reader as any,
      undefined,
      dualWrite as any,
    );

    const result = await useCase.execute();

    expect(result.closed).toBe(1);
    expect(harness.flows.get('order-1')).toBe('DISPATCHED');
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith('order-1');
  });

  it('sin cierre (relación ambigua) → SIN dual-write', async () => {
    const harness = makeHarness({
      creationAudits: [
        {
          actionCode: 'BSALE_SHIPPING_CREATED',
          targetRef: 'order-1',
          payloadDiff: { bsaleDocumentId: 9001, shippingId: 7001, guideId: 8001 },
        },
        {
          actionCode: 'BSALE_SHIPPING_CREATED',
          targetRef: 'order-2',
          payloadDiff: { bsaleDocumentId: 9002, shippingId: 7001 },
        },
      ],
    });
    const dualWrite = makeDualWrite();
    const useCase = new SyncBsaleDispatchesUseCase(
      harness.store,
      harness.reader as any,
      undefined,
      dualWrite as any,
    );

    const result = await useCase.execute();

    expect(result.closed).toBe(0);
    expect(dualWrite.syncOrder).not.toHaveBeenCalled();
  });
});
