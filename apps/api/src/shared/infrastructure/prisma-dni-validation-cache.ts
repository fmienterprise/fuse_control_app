import { Injectable } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import {
  DniValidationCachePort,
  DniValidationVerdict,
} from '../ports/dni-validation.port';

/**
 * Caché de veredictos del registro oficial, por DNI.
 *
 * La cuota del proveedor es mensual y acotada (1000 consultas/mes en
 * APIsPERU): un DNI ya consultado no se vuelve a consultar mientras el pedido
 * no cambie de documento. La tabla es add-only (DDL de arranque) y vive fuera
 * de `schema.prisma`.
 */
@Injectable()
export class PrismaDniValidationCache implements DniValidationCachePort {
  constructor(private readonly prisma: PrismaService) {}

  async find(dni: string): Promise<DniValidationVerdict | null> {
    const rows: any[] = await this.prisma.$queryRaw`
      SELECT dni, verdict, payload, source, checked_at
      FROM dni_validation_cache
      WHERE dni = ${dni}
      LIMIT 1
    `;
    const row = rows?.[0];
    if (!row) return null;
    const checkedAt = row.checked_at instanceof Date
      ? row.checked_at.toISOString()
      : String(row.checked_at ?? '');
    return {
      dni: String(row.dni),
      status: row.verdict === 'VALID' ? 'VALID' : 'NOT_FOUND',
      payload: row.payload ?? null,
      source: row.source ?? null,
      checkedAt,
    };
  }

  async save(verdict: DniValidationVerdict): Promise<void> {
    const payload =
      verdict.payload === null || verdict.payload === undefined
        ? null
        : JSON.stringify(verdict.payload);
    await this.prisma.$executeRaw`
      INSERT INTO dni_validation_cache (dni, verdict, payload, source, checked_at)
      VALUES (${verdict.dni}, ${verdict.status}, CAST(${payload} AS jsonb), ${verdict.source}, CAST(${verdict.checkedAt} AS TIMESTAMP(3)))
      ON CONFLICT (dni) DO UPDATE SET
        verdict = EXCLUDED.verdict,
        payload = EXCLUDED.payload,
        source = EXCLUDED.source,
        checked_at = EXCLUDED.checked_at
    `;
  }
}
