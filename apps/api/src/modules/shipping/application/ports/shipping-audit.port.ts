/** Auditoría compartida (audit_logs) detrás de un puerto: la aplicación no importa infraestructura. */
export const SHIPPING_AUDIT_PORT = Symbol('SHIPPING_AUDIT_PORT');
export interface ShippingAuditEntry {
  userId?: string | null;
  actorRole: string;
  actionCode: string;
  targetRef: string;
  payloadDiff?: Record<string, unknown>;
  ipAddress?: string;
}

export interface ShippingAuditPort {
  write(entry: ShippingAuditEntry): Promise<unknown>;
}
