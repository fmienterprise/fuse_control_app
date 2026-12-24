import { Prisma } from '@prisma/client';
import {
  DISPATCH_SYNC_PORT,
  DispatchSyncPort,
  emptySql,
  joinSql,
  sql,
} from '../application/ports/dispatch-sync.port';
import { PrismaDispatchSyncRepository } from './prisma-dispatch-sync.repository';
import { SALES_DISPATCH_SYNC_PROVIDERS } from './sales-dispatch-sync.providers';

/**
 * El adaptador Prisma del puerto de sincronización de despachos: delega las
 * mismas llamadas Prisma que vivían en el caso de uso (G-03), traduciendo
 * los tipos del puerto a los de Prisma solo en este límite.
 */
describe('PrismaDispatchSyncRepository — adaptador Prisma del puerto de sincronización', () => {
  it('implementa DispatchSyncPort con todos sus métodos', () => {
    const repository = new PrismaDispatchSyncRepository({} as any);
    const port: DispatchSyncPort = repository;

    expect(typeof port.queryRaw).toBe('function');
    expect(typeof port.executeRaw).toBe('function');
    expect(typeof port.transaction).toBe('function');
    expect(typeof port.auditLog.findMany).toBe('function');
    expect(typeof port.auditLog.findFirst).toBe('function');
    expect(typeof port.auditLog.create).toBe('function');
    expect(typeof port.orderJournal.findUnique).toBe('function');
    expect(typeof port.orderJournal.findMany).toBe('function');
    expect(typeof port.orderObservation.findFirst).toBe('function');
    expect(typeof port.orderObservation.create).toBe('function');
  });

  it('expone el provider del puerto que el padre fusiona en sales.module.ts', () => {
    expect(SALES_DISPATCH_SYNC_PROVIDERS).toHaveLength(1);
    const provider = SALES_DISPATCH_SYNC_PROVIDERS[0] as any;
    expect(provider.provide).toBe(DISPATCH_SYNC_PORT);
    expect(provider.useClass).toBe(PrismaDispatchSyncRepository);
  });

  it('queryRaw delega la plantilla y los valores tal cual en $queryRaw', async () => {
    const queryRaw = jest.fn().mockResolvedValue([{ id: 'order-1' }]);
    const repository = new PrismaDispatchSyncRepository({ $queryRaw: queryRaw } as any);

    const rows = await repository.queryRaw`
      SELECT id FROM orders_journal WHERE id = ${'order-1'}::uuid
    `;

    expect(rows).toEqual([{ id: 'order-1' }]);
    expect(queryRaw).toHaveBeenCalledTimes(1);
    const [strings, ...values] = queryRaw.mock.calls[0];
    expect(strings.join('')).toContain('SELECT id FROM orders_journal WHERE id = ::uuid');
    expect(values).toEqual(['order-1']);
  });

  it('executeRaw convierte los fragmentos del puerto en fragmentos Prisma con el mismo texto', async () => {
    const executeRaw = jest.fn().mockResolvedValue(1);
    const repository = new PrismaDispatchSyncRepository({ $executeRaw: executeRaw } as any);
    const guide = 'DC01-5125';

    const updated = await repository.executeRaw`
      UPDATE orders_journal
         SET ${sql`shipping_guide_number = ${guide},`} shipping_dispatch_serial = ${guide}
       WHERE id = ${'order-1'}::uuid
    `;

    expect(updated).toBe(1);
    expect(executeRaw).toHaveBeenCalledTimes(1);
    const [strings, ...values] = executeRaw.mock.calls[0];
    expect(strings.join('')).toContain('UPDATE orders_journal');
    // El fragmento viaja como Sql de Prisma con idéntico texto SQL.
    expect((values[0] as any).text).toBe(Prisma.sql`shipping_guide_number = ${guide},`.text);
    expect(values[1]).toBe(guide);
    expect(values[2]).toBe('order-1');
  });

  it('executeRaw convierte emptySql en el fragmento vacío de Prisma', async () => {
    const executeRaw = jest.fn().mockResolvedValue(1);
    const repository = new PrismaDispatchSyncRepository({ $executeRaw: executeRaw } as any);

    await repository.executeRaw`UPDATE orders_journal SET ${emptySql}state = ${'COMPLETED'}`;

    const [, ...values] = executeRaw.mock.calls[0];
    expect((values[0] as any).text).toBe(Prisma.empty.text);
    expect(values[1]).toBe('COMPLETED');
  });

  it('sql aplana los fragmentos anidados igual que la etiqueta de Prisma', () => {
    const mine = sql`UPDATE t SET ${sql`a = ${1},`} b = ${2}`;
    const theirs = Prisma.sql`UPDATE t SET ${Prisma.sql`a = ${1},`} b = ${2}`;

    expect({ strings: mine.strings, values: mine.values }).toEqual({
      strings: theirs.strings,
      values: theirs.values,
    });
  });

  it('joinSql compone los ids con el mismo separador que Prisma.join', () => {
    const ids = ['order-1', 'order-2'];
    const mine = joinSql(ids.map((id) => sql`${id}::uuid`));
    const theirs = Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`));

    expect({ strings: mine.strings, values: mine.values }).toEqual({
      strings: theirs.strings,
      values: theirs.values,
    });
  });

  it('transaction entrega la transacción de Prisma al callback y mapea Serializable', async () => {
    const prismaTx = { auditLog: { create: jest.fn() } };
    const transaction = jest.fn((callback: any, _options?: any) => callback(prismaTx));
    const repository = new PrismaDispatchSyncRepository({ $transaction: transaction } as any);
    let received: unknown;

    const result = await repository.transaction(
      async (tx) => {
        received = tx;
        return 42;
      },
      { isolationLevel: 'Serializable' },
    );

    expect(result).toBe(42);
    expect(received).toBe(prismaTx);
    expect(transaction.mock.calls[0][1]).toEqual({
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    });
  });

  it('transaction sin opciones no envía nivel de aislamiento', async () => {
    const transaction = jest.fn((callback: any, _options?: any) => callback({}));
    const repository = new PrismaDispatchSyncRepository({ $transaction: transaction } as any);

    await repository.transaction(async () => 'ok');

    expect(transaction.mock.calls[0][1]).toBeUndefined();
  });

  it('auditLog delega findMany/findFirst/create con los argumentos exactos del puerto', async () => {
    const findMany = jest.fn().mockResolvedValue([{ targetRef: 'order-1', payloadDiff: null }]);
    const findFirst = jest.fn().mockResolvedValue({ targetRef: 'order-1', payloadDiff: null });
    const create = jest.fn().mockResolvedValue({ targetRef: 'order-1', payloadDiff: null });
    const repository = new PrismaDispatchSyncRepository({
      auditLog: { findMany, findFirst, create },
    } as any);

    const manyArgs = {
      where: { actionCode: 'BSALE_SHIPPING_CREATED' },
      orderBy: { createdAt: 'desc' as const },
      take: 500,
    };
    await expect(repository.auditLog.findMany(manyArgs)).resolves.toEqual([
      { targetRef: 'order-1', payloadDiff: null },
    ]);
    expect(findMany).toHaveBeenCalledWith(manyArgs);

    const firstArgs = {
      where: {
        actionCode: 'BSALE_DISPATCH_SYNC_COMPLETED',
        OR: [{ payloadDiff: { path: ['shippingId'], equals: 7001 } }],
      },
      select: { targetRef: true, payloadDiff: true },
    };
    await repository.auditLog.findFirst(firstArgs);
    expect(findFirst).toHaveBeenCalledWith(firstArgs);

    const createArgs = {
      data: {
        userId: null,
        actorRole: 'Sistema',
        actionCode: 'BSALE_DISPATCH_SYNC_REVIEW',
        targetRef: 'BSALE-SHIPPING-7001',
        payloadDiff: { reason: 'NO_MATCH', candidateIds: [] },
        ipAddress: '127.0.0.1',
      },
    };
    await repository.auditLog.create(createArgs);
    expect(create).toHaveBeenCalledWith(createArgs);
  });

  it('orderJournal y orderObservation delegan con select/include tal cual', async () => {
    const findUnique = jest.fn().mockResolvedValue({ id: 'order-1', lines: [] });
    const findMany = jest.fn().mockResolvedValue([{ id: 'order-1' }]);
    const observationFindFirst = jest.fn().mockResolvedValue(null);
    const observationCreate = jest.fn().mockResolvedValue({ id: 'obs-1' });
    const repository = new PrismaDispatchSyncRepository({
      orderJournal: { findUnique, findMany },
      orderObservation: { findFirst: observationFindFirst, create: observationCreate },
    } as any);

    await repository.orderJournal.findUnique({
      where: { id: 'order-1' },
      include: { lines: true },
    });
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: 'order-1' },
      include: { lines: true },
    });

    await repository.orderJournal.findMany({
      where: { documentTypeId: { in: [45, 50] } },
      include: { lines: true },
    });
    expect(findMany).toHaveBeenCalledWith({
      where: { documentTypeId: { in: [45, 50] } },
      include: { lines: true },
    });

    await repository.orderObservation.findFirst({
      where: { orderId: 'order-1', text: 'x' },
      select: { id: true },
    });
    expect(observationFindFirst).toHaveBeenCalledWith({
      where: { orderId: 'order-1', text: 'x' },
      select: { id: true },
    });

    await repository.orderObservation.create({
      data: {
        orderId: 'order-1',
        authorName: 'FUSE Cron',
        authorRole: 'Sistema',
        kind: 'OTRO',
        text: 'x',
      },
    });
    expect(observationCreate).toHaveBeenCalledWith({
      data: {
        orderId: 'order-1',
        authorName: 'FUSE Cron',
        authorRole: 'Sistema',
        kind: 'OTRO',
        text: 'x',
      },
    });
  });
});
