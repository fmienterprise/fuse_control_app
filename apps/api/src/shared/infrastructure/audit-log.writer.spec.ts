import { AuditLogWriter } from './audit-log.writer';

/**
 * HU-009 / Slice 2 — AuditLogWriter (TDD Suite).
 * Samir: toda acción sobre observaciones de pedido debe quedar en audit_logs.
 */
describe('AuditLogWriter (TDD Suite — persistencia de auditoría)', () => {
  let writer: AuditLogWriter;
  let prismaMock: { auditLog: { create: jest.Mock } };

  beforeEach(() => {
    prismaMock = {
      auditLog: {
        create: jest.fn().mockResolvedValue({ id: 'audit-row-1' }),
      },
    };
    writer = new AuditLogWriter(prismaMock as any);
  });

  it('persiste una fila en audit_logs con actor, acción, objetivo y payload', async () => {
    await writer.write({
      userId: 'user-uuid-1',
      actorRole: 'Ow',
      actionCode: 'OBSERVATION_ADDED',
      targetRef: 'order-uuid-1',
      payloadDiff: { text: 'Unir el pedido 100 con el 101', kind: 'UNIR_PEDIDOS' },
      ipAddress: '127.0.0.1',
    });

    expect(prismaMock.auditLog.create).toHaveBeenCalledTimes(1);
    expect(prismaMock.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'user-uuid-1',
        actorRole: 'Ow',
        actionCode: 'OBSERVATION_ADDED',
        targetRef: 'order-uuid-1',
        payloadDiff: { text: 'Unir el pedido 100 con el 101', kind: 'UNIR_PEDIDOS' },
        ipAddress: '127.0.0.1',
      }),
    });
  });

  it('acepta un actor sin sesión (userId nulo) y usa una IP por defecto no nula', async () => {
    await writer.write({
      actorRole: 'Sa',
      actionCode: 'ORDER_VIEWED',
      targetRef: 'order-uuid-2',
    });

    expect(prismaMock.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: null,
        actorRole: 'Sa',
        actionCode: 'ORDER_VIEWED',
        targetRef: 'order-uuid-2',
        ipAddress: expect.any(String),
      }),
    });

    const data = prismaMock.auditLog.create.mock.calls[0][0].data;
    expect(data.ipAddress).toBeTruthy();
  });
});
