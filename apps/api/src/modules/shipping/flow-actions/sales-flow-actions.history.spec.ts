import { OrderObservationsService } from '../../sales/application/order-observations.service';
import { makeAudit } from './sales-flow-actions.harness';

describe('GET /api/sales/orders/:orderId/history — los eventos nuevos aparecen con quién y cuándo reales', () => {
  let service: OrderObservationsService;
  let prisma: any;
  let audit: any;
  let journalPort: any;

  beforeEach(() => {
    audit = makeAudit();
    prisma = {
      orderJournal: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'uuid-#1725',
          orderNumber: '#1725',
          createdAt: new Date('2026-11-01T10:00:00Z'),
        }),
      },
      orderObservation: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            actionCode: 'ORDER_PREPARED',
            createdAt: new Date('2026-11-21T20:15:00Z'),
            payloadDiff: {
              name: 'Farid',
              text: 'Pedido alistado — responsable: Farid',
            },
            user: { fullName: 'Farid (Almacén FUSE)' },
            actorRole: 'Op',
          },
          {
            actionCode: 'QUOTE_CONFIRMED',
            createdAt: new Date('2026-11-21T20:10:00Z'),
            payloadDiff: { text: 'Cotización confirmada — Olva · Caja XS · Lima / Callao' },
            user: null,
            actorRole: 'Op',
          },
        ]),
      },
    };
    // Dobles del contrato de puertos (G-03): mismas filas que el doble de
    // Prisma anterior — findUnique → findOrderById, orderObservation.findMany
    // → listObservations, auditLog.findMany → listAuditTrail (mismo orden).
    journalPort = {
      findOrderById: (id: string) => prisma.orderJournal.findUnique({ where: { id } }),
      listObservations: () => prisma.orderObservation.findMany(),
      listAuditTrail: jest.fn(() => prisma.auditLog.findMany()),
    };
    service = new OrderObservationsService(
      journalPort as any,
      audit as any,
      { listShipments: jest.fn().mockResolvedValue({ items: [] }) } as any,
      undefined,
    );
  });

  it('incluye los eventos de auditoría del flujo con who = nombre real del usuario (o rol como fallback) y when = timestamp', async () => {
    const events = await service.history('uuid-#1725');

    const prepared = events.find((e) => e.what.startsWith('Pedido alistado'));
    expect(prepared).toBeTruthy();
    expect(prepared!.who).toBe('Farid (Almacén FUSE)');
    expect(prepared!.when).toBe('2026-11-21T20:15:00.000Z');
    expect(prepared!.source).toBe('Sistema');

    const quoted = events.find((e) => e.what.startsWith('Cotización confirmada'));
    expect(quoted).toBeTruthy();
    expect(quoted!.who).toBe('Op'); // fallback: sin usuario de sesión
    expect(quoted!.when).toBe('2026-11-21T20:10:00.000Z');

    // Orden descendente por fecha
    expect(events[0].when >= events[1].when).toBe(true);
  });

  it('la consulta de auditoría trae el usuario asociado (join) para el «quién»', async () => {
    await service.history('uuid-#1725');
    // G-03: el «quién» (join con users) es contrato del journal port —
    // history() pide la traza de auditoría del pedido con el límite del
    // historial; el SQL exacto (where targetRef + include user) está fijado
    // en order-journal-read.adapter.spec.ts.
    expect(journalPort.listAuditTrail).toHaveBeenCalledWith('uuid-#1725', 50);
  });
});
