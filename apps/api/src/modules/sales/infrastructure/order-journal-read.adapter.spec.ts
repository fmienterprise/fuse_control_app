import { OrderJournalReadAdapter } from './order-journal-read.adapter';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';

/**
 * G-03 — el adaptador traduce el puerto de la aplicación a EXACTAMENTE las
 * consultas Prisma que hacía `order-observations.service.ts` (mismos
 * argumentos, mismo orden, mismo `take`): la extracción no cambia filas,
 * orden ni límites.
 */
describe('OrderJournalReadAdapter (G-03 — puerto de observaciones/pedido)', () => {
  let prisma: {
    orderJournal: { findUnique: jest.Mock };
    orderObservation: {
      findMany: jest.Mock;
      findFirst: jest.Mock;
      create: jest.Mock;
      delete: jest.Mock;
    };
    auditLog: { findMany: jest.Mock };
  };
  let adapter: OrderJournalReadAdapter;

  beforeEach(() => {
    prisma = {
      orderJournal: { findUnique: jest.fn() },
      orderObservation: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn(),
        delete: jest.fn(),
      },
      auditLog: { findMany: jest.fn() },
    };
    adapter = new OrderJournalReadAdapter(prisma as unknown as PrismaService);
  });

  it('findOrderById delega a orderJournal.findUnique con { where: { id } }', async () => {
    const row = { id: 'order-uuid-1', createdAt: new Date() };
    prisma.orderJournal.findUnique.mockResolvedValue(row);

    await expect(adapter.findOrderById('order-uuid-1')).resolves.toBe(row);
    expect(prisma.orderJournal.findUnique).toHaveBeenCalledWith({
      where: { id: 'order-uuid-1' },
    });
  });

  it('listObservations delega a findMany con orderBy createdAt desc (listado e historial)', async () => {
    const rows = [{ id: 'obs-1', createdAt: new Date() }];
    prisma.orderObservation.findMany.mockResolvedValue(rows);

    await expect(adapter.listObservations('order-uuid-1')).resolves.toBe(rows);
    expect(prisma.orderObservation.findMany).toHaveBeenCalledWith({
      where: { orderId: 'order-uuid-1' },
      orderBy: { createdAt: 'desc' },
    });
  });

  it('listAllObservations delega a findMany SIN orderBy (barrido de ecos de la importación)', async () => {
    const rows: unknown[] = [];
    prisma.orderObservation.findMany.mockResolvedValue(rows);

    await expect(adapter.listAllObservations('order-uuid-1')).resolves.toBe(rows);
    expect(prisma.orderObservation.findMany).toHaveBeenCalledWith({
      where: { orderId: 'order-uuid-1' },
    });
  });

  it('createObservation delega a create con el MISMO objeto data', async () => {
    const data = {
      orderId: 'order-uuid-1',
      authorName: 'Samir (Dirección FUSE)',
      authorRole: 'Ow',
      text: 'Unir el pedido 100 con el 101',
      kind: 'UNIR_PEDIDOS',
    };
    const created = { id: 'obs-uuid-1', createdAt: new Date(), ...data };
    prisma.orderObservation.create.mockResolvedValue(created);

    await expect(adapter.createObservation(data)).resolves.toBe(created);
    expect(prisma.orderObservation.create).toHaveBeenCalledWith({ data });
  });

  it('findObservation y findObservationByContent delegan a findFirst con el MISMO where', async () => {
    const row = { id: 'obs-uuid-1' };
    prisma.orderObservation.findFirst.mockResolvedValue(row);

    await expect(
      adapter.findObservation({ id: 'obs-uuid-1', orderId: 'order-uuid-1' }),
    ).resolves.toBe(row);
    expect(prisma.orderObservation.findFirst).toHaveBeenLastCalledWith({
      where: { id: 'obs-uuid-1', orderId: 'order-uuid-1' },
    });

    await expect(
      adapter.findObservationByContent({
        orderId: 'order-uuid-1',
        kind: 'NOTA_SHOPIFY',
        text: 'Entregar por la tarde',
      }),
    ).resolves.toBe(row);
    expect(prisma.orderObservation.findFirst).toHaveBeenLastCalledWith({
      where: { orderId: 'order-uuid-1', kind: 'NOTA_SHOPIFY', text: 'Entregar por la tarde' },
    });
  });

  it('deleteObservation delega a delete con { where: { id } } (borrado duro)', async () => {
    const row = { id: 'obs-uuid-1' };
    prisma.orderObservation.delete.mockResolvedValue(row);

    await expect(adapter.deleteObservation('obs-uuid-1')).resolves.toBe(row);
    expect(prisma.orderObservation.delete).toHaveBeenCalledWith({
      where: { id: 'obs-uuid-1' },
    });
  });

  it('listAuditTrail delega a auditLog.findMany con include user, orderBy desc y take = límite', async () => {
    const rows = [{ actionCode: 'OBSERVATION_ADDED', createdAt: new Date() }];
    prisma.auditLog.findMany.mockResolvedValue(rows);

    await expect(adapter.listAuditTrail('order-uuid-1', 50)).resolves.toBe(rows);
    expect(prisma.auditLog.findMany).toHaveBeenCalledWith({
      where: { targetRef: 'order-uuid-1' },
      include: { user: true },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  });
});
