import { Injectable } from '@nestjs/common';
import { AuditLogWriter } from '../../../shared/infrastructure/audit-log.writer';
import { AuditLogEntry, IAuditLogPort } from '../application/ports/audit-log.port';

/**
 * G-03 — adaptador de auditoría: implementa el puerto de la aplicación
 * delegando en el escritor compartido `shared/infrastructure/audit-log.writer.ts`
 * con el MISMO contrato (misma entrada, mismo resultado, misma tolerancia
 * a fallos). El escritor compartido NO se modifica.
 */
@Injectable()
export class AuditLogWriterAdapter implements IAuditLogPort {
  constructor(private readonly writer: AuditLogWriter) {}

  write(entry: AuditLogEntry): Promise<unknown> {
    return this.writer.write(entry);
  }
}
