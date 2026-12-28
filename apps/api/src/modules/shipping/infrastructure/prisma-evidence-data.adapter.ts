import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import {
  EvidenceDataPort,
  EvidenceRecordInput,
  EvidenceRecordRow,
} from '../application/ports/evidence-data.port';

/**
 * Adaptador Prisma del puerto `EvidenceDataPort` (T8/S13): tablas
 * `delivery_evidence` (columnas ADD-ONLY creadas con SQL plano, idempotente).
 */
@Injectable()
export class PrismaEvidenceDataAdapter implements EvidenceDataPort {
  /** En producción: PrismaService; en specs: dobles de prueba con deliveryEvidence. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(@Inject(PrismaService) private readonly prisma: any) {}

  async ensureSchema(): Promise<void> {
    if (typeof (this.prisma as any).$executeRawUnsafe !== 'function') return;
    await (this.prisma as any).$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS delivery_evidence (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL,
        file_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        storage_key TEXT NOT NULL,
        uploaded_by TEXT NOT NULL,
        uploaded_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        deleted_at TIMESTAMP(3)
      )
    `);
    await (this.prisma as any).$executeRawUnsafe(
      `CREATE INDEX IF NOT EXISTS delivery_evidence_order_id_idx ON delivery_evidence(order_id)`,
    );
  }

  async countActive(orderId: string): Promise<number> {
    return this.prisma.deliveryEvidence.count({
      where: { orderId, deletedAt: null },
    });
  }

  async create(row: EvidenceRecordInput): Promise<{ id: string; fileName: string; sizeBytes: number }> {
    return this.prisma.deliveryEvidence.create({
      data: {
        orderId: row.orderId,
        fileName: row.fileName,
        mimeType: row.mimeType,
        sizeBytes: row.sizeBytes,
        sha256: row.sha256,
        storageKey: row.storageKey,
        uploadedBy: row.uploadedBy,
      },
    });
  }

  async listActive(orderId: string): Promise<EvidenceRecordRow[]> {
    return this.prisma.deliveryEvidence.findMany({
      where: { orderId, deletedAt: null },
      orderBy: { uploadedAt: 'desc' },
    });
  }

  async findActive(fileId: string, orderId: string): Promise<EvidenceRecordRow | null> {
    return this.prisma.deliveryEvidence.findFirst({
      where: {
        id: fileId,
        orderId,
        deletedAt: null,
      },
    });
  }
}
