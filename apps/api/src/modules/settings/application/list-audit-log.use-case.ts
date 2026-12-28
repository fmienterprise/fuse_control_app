import { Inject, Injectable } from '@nestjs/common';
import { normalizeAuditLogPagination } from '../domain/audit-log-pagination';

/**
 * Fila cruda que devuelve el puerto de lectura: el shape exacto del
 * `include: { user: { select: { fullName, email } } }` que la infraestructura
 * ejecuta sobre `audit_logs`.
 */
export interface AuditLogRow {
  id: string;
  createdAt: Date;
  actorRole: string;
  actionCode: string;
  targetRef: string;
  payloadDiff: unknown;
  user: { fullName: string | null; email: string } | null;
}

/** Offset/limit ya calculados a partir de la paginación de dominio. */
export interface AuditLogPageQuery {
  skip: number;
  take: number;
}

/**
 * Puerto de lectura del registro de auditoría: la infraestructura lo
 * implementa con Prisma y el caso de uso solo conoce esta interfaz
 * (G-03: la aplicación no importa ORM ni infraestructura).
 */
export interface AuditLogReadPort {
  findPage(query: AuditLogPageQuery): Promise<AuditLogRow[]>;
  count(): Promise<number>;
}

export const AUDIT_LOG_READ_PORT = Symbol('AuditLogReadPort');

/** Item del JSON público de `GET settings/audit` (contrato sin cambios). */
export interface AuditLogItem {
  id: string;
  createdAt: Date;
  actorRole: string;
  actionCode: string;
  targetRef: string;
  payloadDiff: unknown;
  actorName: string | null;
  actorEmail: string | null;
}

/** Payload JSON público de `GET settings/audit` (contrato sin cambios). */
export interface ListAuditLogResponse {
  items: AuditLogItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/**
 * G-04 — Caso de uso del registro de auditoría (solo lectura) de la pantalla
 * de administración. Normaliza la paginación con la regla de dominio, pide la
 * página y el total al puerto en paralelo y arma el payload: cada fila expone
 * actor/acción/objetivo y el nombre y correo del usuario cuando existe
 * (siempre `null` en lugar de `undefined` para no alterar el JSON).
 */
@Injectable()
export class ListAuditLogUseCase {
  constructor(
    @Inject(AUDIT_LOG_READ_PORT)
    private readonly auditLog: AuditLogReadPort,
  ) {}

  async execute(
    page?: string,
    pageSize?: string,
  ): Promise<ListAuditLogResponse> {
    const { page: pageNum, pageSize: sizeNum } = normalizeAuditLogPagination(
      page,
      pageSize,
    );

    const [rows, total] = await Promise.all([
      this.auditLog.findPage({
        skip: (pageNum - 1) * sizeNum,
        take: sizeNum,
      }),
      this.auditLog.count(),
    ]);

    return {
      items: rows.map((row) => ({
        id: row.id,
        createdAt: row.createdAt,
        actorRole: row.actorRole,
        actionCode: row.actionCode,
        targetRef: row.targetRef,
        payloadDiff: row.payloadDiff,
        actorName: row.user?.fullName ?? null,
        actorEmail: row.user?.email ?? null,
      })),
      total,
      page: pageNum,
      pageSize: sizeNum,
      totalPages: Math.max(1, Math.ceil(total / sizeNum)),
    };
  }
}
