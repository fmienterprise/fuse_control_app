import { AuditLogReadPort } from '../application/list-audit-log.use-case';
import { PrismaAuditLogRepository } from './prisma-audit-log.repository';

describe('PrismaAuditLogRepository — adaptador de lectura de audit_logs', () => {
  it('findPage delega en findMany con el orden, el include de usuario y el offset exactos', async () => {
    const rows = [{ id: 'a1' }];
    const findMany = jest.fn().mockResolvedValue(rows);
    const repository = new PrismaAuditLogRepository({
      auditLog: { findMany },
    } as any);

    const result = await repository.findPage({ skip: 50, take: 25 });

    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany).toHaveBeenCalledWith({
      orderBy: { createdAt: 'desc' },
      skip: 50,
      take: 25,
      include: { user: { select: { fullName: true, email: true } } },
    });
    expect(result).toBe(rows);
  });

  it('count delega en el count de Prisma sin argumentos', async () => {
    const count = jest.fn().mockResolvedValue(7);
    const repository = new PrismaAuditLogRepository({
      auditLog: { count },
    } as any);

    await expect(repository.count()).resolves.toBe(7);
    expect(count).toHaveBeenCalledWith();
  });

  it('implementa la interfaz del puerto de lectura que consume el caso de uso', () => {
    const repository = new PrismaAuditLogRepository({} as any);
    const port: AuditLogReadPort = repository;
    expect(typeof port.findPage).toBe('function');
    expect(typeof port.count).toBe('function');
  });
});
