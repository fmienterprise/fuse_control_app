import { PrismaSalesQueriesAdapter } from './prisma-sales-queries.adapter';

/**
 * G-03/G-04 — El adaptador es un passthrough DELICADO de `PrismaService`:
 * mismos delegados, mismo tag de SQL y el MISMO arreglo de operaciones a la
 * transacción (los dobles históricos del controlador dependen de esa forma).
 */
describe('PrismaSalesQueriesAdapter — passthrough del puerto de datos', () => {
  const makePrisma = () => {
    const orderJournal = { findMany: jest.fn(), update: jest.fn() };
    const order = { findMany: jest.fn(), findUnique: jest.fn() };
    const orderShipment = { findMany: jest.fn(), findFirst: jest.fn() };
    const orderLine = { create: jest.fn(), deleteMany: jest.fn() };
    const orderObservation = { create: jest.fn() };
    const variantMapping = { findMany: jest.fn() };
    const auditLog = { create: jest.fn() };
    const prisma: any = {
      orderJournal,
      order,
      orderShipment,
      orderLine,
      orderObservation,
      variantMapping,
      auditLog,
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'raw-1' }]),
      $executeRaw: jest.fn().mockResolvedValue(1),
      $transaction: jest.fn().mockResolvedValue(['done']),
    };
    return {
      prisma,
      orderJournal,
      order,
      orderShipment,
      orderLine,
      orderObservation,
      variantMapping,
      auditLog,
    };
  };

  it('expone los mismos delegados de Prisma sin envolverlos', () => {
    const {
      prisma,
      orderJournal,
      order,
      orderShipment,
      orderLine,
      orderObservation,
      variantMapping,
      auditLog,
    } = makePrisma();
    const adapter = new PrismaSalesQueriesAdapter(prisma);

    expect(adapter.orderJournal).toBe(orderJournal);
    expect(adapter.order).toBe(order);
    expect(adapter.orderShipment).toBe(orderShipment);
    expect(adapter.orderLine).toBe(orderLine);
    expect(adapter.orderObservation).toBe(orderObservation);
    expect(adapter.variantMapping).toBe(variantMapping);
    expect(adapter.auditLog).toBe(auditLog);
  });

  it('delega $queryRaw con el mismo tag y valores', async () => {
    const { prisma } = makePrisma();
    const adapter = new PrismaSalesQueriesAdapter(prisma);

    const rows = await adapter.$queryRaw`
      SELECT id FROM orders_journal WHERE id = ${'uuid-1'}::uuid
    `;

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    const [strings, ...values] = prisma.$queryRaw.mock.calls[0];
    expect(strings).toBeInstanceOf(Array);
    expect(strings.raw).toBeDefined();
    expect(values).toEqual(['uuid-1']);
    expect(rows).toEqual([{ id: 'raw-1' }]);
  });

  it('delega $executeRaw con el mismo tag y valores', async () => {
    const { prisma } = makePrisma();
    const adapter = new PrismaSalesQueriesAdapter(prisma);

    const affected = await adapter.$executeRaw`
      UPDATE orders_journal SET customer_address = ${'Av. Larco 123'}
       WHERE id = ${'uuid-2'}::uuid
    `;

    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const [strings, ...values] = prisma.$executeRaw.mock.calls[0];
    expect(strings.raw).toBeDefined();
    expect(values).toEqual(['Av. Larco 123', 'uuid-2']);
    expect(affected).toBe(1);
  });

  it('pasa el arreglo de operaciones a $transaction SIN reconstruirlo', async () => {
    const { prisma } = makePrisma();
    const adapter = new PrismaSalesQueriesAdapter(prisma);

    const op1 = Promise.resolve({ id: 'op-1' });
    const op2 = Promise.resolve({ id: 'op-2' });
    const results = await adapter.$transaction([op1, op2]);

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.$transaction.mock.calls[0][0][0]).toBe(op1);
    expect(prisma.$transaction.mock.calls[0][0][1]).toBe(op2);
    expect(results).toEqual(['done']);
  });

  it('T46 (S1): acepta la forma callback y entrega al callback el handle de transacción traducido al puerto', async () => {
    const {
      prisma,
      orderJournal,
      order,
      orderShipment,
      orderLine,
      orderObservation,
      variantMapping,
      auditLog,
    } = makePrisma();
    // Emula el ORM: `$transaction(fn)` ejecuta el callback con el handle de
    // la transacción en curso (nunca con el cliente base).
    const rawTx: any = {
      orderJournal,
      order,
      orderShipment,
      orderLine,
      orderObservation,
      variantMapping,
      auditLog,
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'tx-raw' }]),
      $executeRaw: jest.fn().mockResolvedValue(2),
    };
    prisma.$transaction = jest.fn(async (arg: any) => arg(rawTx));
    const adapter = new PrismaSalesQueriesAdapter(prisma);

    let seen: any = null;
    const result = await adapter.$transaction(async (tx) => {
      seen = tx;
      await tx.orderJournal.update({ where: { id: 'x' }, data: { a: 1 } });
      return 'done-cb';
    });

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(typeof prisma.$transaction.mock.calls[0][0]).toBe('function');
    expect(result).toBe('done-cb');
    // El callback recibe el handle TRADUCIDO por el adaptador (la frontera
    // puerto↔ORM), no el cliente de transacción crudo del ORM.
    expect(seen).not.toBe(rawTx);
    // …y sus tiendas son los MISMOS delegados (passthrough, sin reenvolver).
    expect(seen.orderJournal).toBe(orderJournal);
    expect(seen.order).toBe(order);
    expect(seen.orderShipment).toBe(orderShipment);
    expect(seen.orderLine).toBe(orderLine);
    expect(seen.orderObservation).toBe(orderObservation);
    expect(seen.variantMapping).toBe(variantMapping);
    expect(seen.auditLog).toBe(auditLog);
    expect(orderJournal.update).toHaveBeenCalledWith({ where: { id: 'x' }, data: { a: 1 } });
    // El SQL crudo se traduce al handle de la transacción (writeTypedState
    // lo usa dentro de la misma transacción), no al cliente base.
    const rows = await seen.$queryRaw`SELECT 1`;
    expect(rows).toEqual([{ id: 'tx-raw' }]);
    await seen.$executeRaw`UPDATE x SET a = 1`;
    expect(rawTx.$executeRaw).toHaveBeenCalledTimes(1);
  });
});
