import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { AuditLogWriter } from '../../../shared/infrastructure/audit-log.writer';
import { ShalomHttpClient } from '../../../shared/adapters/shalom/shalom-http.client';

export interface ManualSessionInfo {
  /** ISO de la última importación (null = nunca se importó) */
  importedAt: string | null;
  /** true = la sesión manual está activa Y el probe la confirma viva */
  valid: boolean;
  importedBy: string | null;
}

export interface ShalomImportResult {
  ok: boolean;
  message: string;
  importedAt?: string;
}

/**
 * T15 (scope C) — Importación MANUAL de la sesión Shalom (ruta elegida por el
 * usuario para desbloquear la emisión de guías con CERO inversión).
 *
 * El operador inicia sesión a mano en pro.shalom.pe (resuelve el CAPTCHA como
 * humano), copia el encabezado Cookie del navegador y lo pega en FUSE:
 *  1. se inyecta en ShalomHttpClient como sesión templada;
 *  2. se valida de inmediato con probeSession() real → {ok, message} honesto;
 *  3. SOLO si el probe aprueba se guarda en courier_sessions (tabla AÑADIDA
 *     con SQL plano): una cookie rechazada jamás queda persistida (A7).
 * Higiene de secretos: el valor de la cookie JAMÁS se registra en logs ni en
 * audit_logs (la auditoría solo lleva quién y cuándo).
 */
@Injectable()
export class ShalomSessionService implements OnModuleInit {
  private readonly logger = new Logger(ShalomSessionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogWriter,
    private readonly shalomHttp: ShalomHttpClient,
  ) {}

  /** Sesión templada: al arrancar se re-aplica la última cookie importada. */
  async onModuleInit(): Promise<void> {
    try {
      const row = await this.latest();
      if (row?.payload) {
        this.shalomHttp.applyManualSession(
          row.payload,
          row.imported_at ? new Date(row.imported_at) : new Date(),
        );
        this.logger.log('Shalom sesión manual restaurada desde courier_sessions al arrancar.');
      }
    } catch {
      // Sin la tabla (base vieja): se opera como hasta ahora (login automático)
    }
  }

  async importSession(cookie: unknown, user?: AuthUser): Promise<ShalomImportResult> {
    const payload = String(cookie ?? '').trim();
    if (!payload) {
      throw new BadRequestException(
        'Pega el encabezado Cookie completo copiado del navegador después de iniciar sesión en pro.shalom.pe.',
      );
    }

    const importedAt = new Date();
    const importedBy = user?.fullName || user?.email || 'desconocido';

    // A7 (L18/L19): el orden es inyectar → probe → SOLO persistir si probe.ok.
    // Antes el INSERT en courier_sessions ocurría ANTES del probe y una
    // cookie rechazada quedaba registrada (la sesión se restauraba pero la
    // fila no se iba).
    const previous = this.shalomHttp.getSession();
    this.shalomHttp.applyManualSession(payload, importedAt);
    const probe = await this.shalomHttp.probeSession();

    if (!probe.ok) {
      // Cookie inválida o sesión vencida: se restaura lo anterior (si lo había)
      this.shalomHttp.restoreSession(previous);
      this.logger.warn(
        `Importación de sesión Shalom rechazada por el portal (HTTP ${probe.httpStatus}) por ${importedBy}.`,
      );
      return { ok: false, message: 'Cookie inválida o sesión vencida' };
    }

    // Persistir (courier_sessions — ADD ONLY con SQL plano): SOLO cookie
    // validada por el probe. Si la escritura falla, se deshace la aplicación
    // para no dejar una importación a medias.
    try {
      await this.prisma.$executeRaw`
        INSERT INTO courier_sessions (courier, payload, imported_by, imported_at, last_used_at)
        VALUES (${'shalom'}, ${payload}, ${importedBy}, ${importedAt}, ${importedAt})
      `;
    } catch (err) {
      this.shalomHttp.restoreSession(previous);
      throw err;
    }

    // Auditoría: SOLO quién + cuándo. NUNCA el payload (cookie = secreto).
    await this.audit.write({
      userId: user?.id ?? null,
      actorRole: user?.role || 'Sistema',
      actionCode: 'SHALOM_SESSION_IMPORTED',
      targetRef: 'shalom',
      payloadDiff: { importedAt: importedAt.toISOString() },
    });

    this.logger.log(`Shalom sesión manual validada e importada por ${importedBy}.`);
    return {
      ok: true,
      message: `Sesión activa desde ${importedAt.toLocaleString('es-PE')}`,
      importedAt: importedAt.toISOString(),
    };
  }

  /**
   * Estado para GET /api/shipping/couriers/session → shalom.manualSession.
   * `probeOk` es el resultado del probe ya ejecutado por el endpoint.
   */
  async getManualInfo(probeOk: boolean): Promise<ManualSessionInfo> {
    const row = await this.latest();
    if (!row) return { importedAt: null, valid: false, importedBy: null };
    const importedAt = row.imported_at ? new Date(row.imported_at).toISOString() : null;
    const valid = this.shalomHttp.isManualSessionActive() && probeOk;
    return { importedAt, valid, importedBy: row.imported_by ?? null };
  }

  private async latest(): Promise<{
    payload: string;
    imported_by: string | null;
    imported_at: Date | string | null;
  } | null> {
    try {
      const rows: any[] = await this.prisma.$queryRaw`
        SELECT payload, imported_by, imported_at
          FROM courier_sessions
         WHERE courier = 'shalom'
         ORDER BY imported_at DESC
         LIMIT 1
      `;
      return rows?.[0] ?? null;
    } catch {
      return null;
    }
  }
}
