import { AuditLogWriterAdapter } from './audit-log-writer.adapter';
import { AuditLogWriter } from '../../../shared/infrastructure/audit-log.writer';
import { AuditLogEntry } from '../application/ports/audit-log.port';

/**
 * G-03 — el adaptador DELEGA en el escritor compartido: misma entrada
 * (misma referencia), mismo resultado. Cualquier cambio de comportamiento
 * aquí sería una regresión silenciosa de audit_logs.
 */
describe('AuditLogWriterAdapter (G-03 — puerto de auditoría de la aplicación)', () => {
  let writer: { write: jest.Mock };
  let adapter: AuditLogWriterAdapter;

  const entry: AuditLogEntry = {
    userId: 'user-uuid-1',
    actorRole: 'Ow',
    actionCode: 'OBSERVATION_ADDED',
    targetRef: 'order-uuid-1',
    payloadDiff: { text: 'Unir el pedido 100 con el 101', kind: 'UNIR_PEDIDOS' },
    ipAddress: '127.0.0.1',
  };

  beforeEach(() => {
    writer = { write: jest.fn().mockResolvedValue({ id: 'audit-1' }) };
    adapter = new AuditLogWriterAdapter(writer as unknown as AuditLogWriter);
  });

  it('delega write en el escritor compartido con la MISMA referencia de entrada', async () => {
    const result = await adapter.write(entry);

    expect(writer.write).toHaveBeenCalledTimes(1);
    // Byte-idéntico: el objeto NO se clona ni se transforma en el camino.
    expect(writer.write.mock.calls[0][0]).toBe(entry);
    expect(result).toEqual({ id: 'audit-1' });
  });

  it('propaga exactamente lo que resuelve el escritor (null cuando audit_logs falla, error si explota)', async () => {
    writer.write.mockResolvedValueOnce(null);
    await expect(adapter.write(entry)).resolves.toBeNull();

    writer.write.mockRejectedValueOnce(new Error('DB_DOWN'));
    await expect(adapter.write(entry)).rejects.toThrow('DB_DOWN');
  });
});
