/**
 * G-03 — Puerto de auditoría de la aplicación de `sales`.
 *
 * Los casos de uso y servicios de `application/` solo conocen esta
 * interfaz y este token; el adaptador de infraestructura
 * (`sales/infrastructure/audit-log-writer.adapter.ts`) delega en el
 * escritor compartido `shared/infrastructure/audit-log.writer.ts` sin
 * cambiar comportamiento (misma entrada, mismo resultado, misma
 * tolerancia a fallos: la auditoría nunca tumbar la operación principal).
 */

/**
 * Entrada de auditoría — mismo contrato que el escritor compartido
 * (`audit_logs`): actor, acción, objetivo y payload JSON pequeño.
 */
export interface AuditLogEntry {
  /** id del usuario de sesión cuando está disponible */
  userId?: string | null;
  actorRole: string;
  actionCode: string;
  /** ref objetivo — por convención: id del pedido */
  targetRef: string;
  payloadDiff?: Record<string, unknown>;
  ipAddress?: string;
}

export interface IAuditLogPort {
  write(entry: AuditLogEntry): Promise<unknown>;
}

export const AUDIT_LOG_PORT = Symbol('IAuditLogPort');
