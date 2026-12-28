import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import { EVIDENCE_MAX_BYTES, EVIDENCE_MAX_FILES } from '../domain/evidence-limits';
import { computeSha256Hex, detectImageMagicBytes } from '../domain/evidence-signature';
import { SHIPPING_AUDIT_PORT, ShippingAuditPort } from './ports/shipping-audit.port';
import {
  EVIDENCE_DATA_PORT,
  EVIDENCE_STORE_PORT,
  EvidenceDataPort,
  EvidenceStorePort,
} from './ports/evidence-data.port';
import { SHIPPING_DATA_PORT, ShippingDataPort } from './ports/shipping-data.port';

/** Archivo ya parseado por el controlador (multipart es asunto HTTP). */
export interface EvidenceUploadFile {
  fieldName: string;
  fileName: string;
  contentType: string;
  data: Buffer;
}

/**
 * T8 (S13) — Carga/listado/descarga de evidencia de entrega para recojo en
 * tienda. Máx 3 archivos por pedido, 5 MB c/u, solo image/* validado por
 * magic bytes. Bytes en `$EVIDENCE_DIR/{orderId}/{sha256}.ext` y metadata en
 * `delivery_evidence`.
 */
@Injectable()
export class DeliveryEvidenceUseCase {
  private readonly logger = new Logger(DeliveryEvidenceUseCase.name);

  constructor(
    @Inject(SHIPPING_DATA_PORT) private readonly data: ShippingDataPort,
    @Inject(EVIDENCE_DATA_PORT) private readonly evidence: EvidenceDataPort,
    @Inject(EVIDENCE_STORE_PORT) private readonly storage: EvidenceStorePort,
    @Optional() @Inject(SHIPPING_AUDIT_PORT) private readonly audit?: ShippingAuditPort,
  ) {}

  async upload(
    orderNumber: string,
    parseFiles: () => Promise<EvidenceUploadFile[]>,
    user?: AuthUser,
  ) {
    const { order } = await this.data.findOrderWindow(orderNumber);
    await this.evidence.ensureSchema();

    // El multipart se parsea DESPUÉS de validar el pedido (el orden del
    // contrato original: 404 de pedido inexistente antes de leer el body).
    const parsedFiles = await parseFiles();
    const files = parsedFiles.filter((f) => f.fieldName === 'files');
    if (files.length === 0) {
      throw new BadRequestException(
        'EVIDENCE_REQUIRED: debe adjuntar al menos un archivo en el campo "files".',
      );
    }
    if (files.length > EVIDENCE_MAX_FILES) {
      throw new BadRequestException(
        `Máximo ${EVIDENCE_MAX_FILES} archivos de evidencia por pedido.`,
      );
    }

    const existingCount = await this.evidence.countActive(order.id);
    if (existingCount + files.length > EVIDENCE_MAX_FILES) {
      throw new BadRequestException(
        `Máximo ${EVIDENCE_MAX_FILES} archivos de evidencia por pedido (actuales: ${existingCount}).`,
      );
    }

    const validated = files.map((file) => {
      if (file.data.length === 0) {
        throw new BadRequestException(`El archivo "${file.fileName}" está vacío.`);
      }
      if (file.data.length > EVIDENCE_MAX_BYTES) {
        throw new BadRequestException(
          `El archivo "${file.fileName}" supera el tamaño máximo de 5 MB.`,
        );
      }
      if (!file.contentType.startsWith('image/')) {
        throw new BadRequestException(
          `Tipo de archivo no permitido (${file.contentType}): solo se aceptan imágenes.`,
        );
      }
      const detected = detectImageMagicBytes(file.data);
      if (!detected) {
        throw new BadRequestException(
          `El contenido binario de "${file.fileName}" no corresponde a una imagen válida (JPEG, PNG, WEBP o GIF).`,
        );
      }
      const sha256 = computeSha256Hex(file.data);
      const storageKey = `${order.id}/${sha256}.${detected.ext}`;
      return {
        fileName: file.fileName,
        mimeType: detected.mimeType,
        sizeBytes: file.data.length,
        sha256,
        storageKey,
        data: file.data,
      };
    });

    const writtenKeys: string[] = [];
    try {
      for (const item of validated) {
        await this.storage.put(item.storageKey, item.data, item.mimeType);
        writtenKeys.push(item.storageKey);
      }
    } catch (err: any) {
      for (const key of writtenKeys) {
        await this.storage.delete(key).catch(() => undefined);
      }
      this.logger.error(
        `[EVIDENCE] fallo escribiendo en storage para ${order.orderNumber}: ${err?.message || err}`,
      );
      throw new ServiceUnavailableException(
        'EVIDENCE_STORAGE_UNAVAILABLE: el almacenamiento de evidencias no está disponible.',
      );
    }

    const uploadedBy = user?.id || user?.email || 'sistema';
    const uploaded: Array<{ fileId: string; fileName: string; size: number }> = [];
    for (const item of validated) {
      const created = await this.evidence.create({
        orderId: order.id,
        fileName: item.fileName,
        mimeType: item.mimeType,
        sizeBytes: item.sizeBytes,
        sha256: item.sha256,
        storageKey: item.storageKey,
        uploadedBy,
      });
      uploaded.push({
        fileId: created.id,
        fileName: created.fileName,
        size: created.sizeBytes,
      });
    }

    if (this.audit) {
      await this.audit.write({
        userId: user?.id ?? null,
        actorRole: user?.role || 'Sistema',
        actionCode: 'DELIVERY_EVIDENCE_UPLOADED',
        targetRef: order.id,
        payloadDiff: {
          orderNumber: order.orderNumber,
          files: uploaded,
        },
      });
    }

    return { uploaded };
  }

  /** T8 (S13) — Lista evidencias de entrega persistidas para un pedido. */
  async list(orderNumber: string) {
    const { order } = await this.data.findOrderWindow(orderNumber);
    await this.evidence.ensureSchema();

    const rows = await this.evidence.listActive(order.id);

    return {
      items: rows.map((r) => ({
        fileId: r.id,
        fileName: r.fileName,
        mimeType: r.mimeType,
        size: r.sizeBytes,
        uploadedAt: r.uploadedAt.toISOString(),
        uploadedBy: r.uploadedBy,
      })),
    };
  }

  /** T8 (S13) — Descarga autenticada validando pertenencia al pedido. */
  async download(
    orderNumber: string,
    fileId: string,
  ): Promise<{ body: Buffer; contentType: string; filename: string }> {
    const { order } = await this.data.findOrderWindow(orderNumber);
    await this.evidence.ensureSchema();

    const record = await this.evidence.findActive(fileId, order.id);

    if (!record) {
      throw new NotFoundException('Evidencia no encontrada para este pedido.');
    }

    let bytes: Buffer | null = null;
    try {
      bytes = await this.storage.get(record.storageKey);
    } catch (err: any) {
      this.logger.error(
        `[EVIDENCE] fallo leyendo storage ${record.storageKey}: ${err?.message || err}`,
      );
      throw new ServiceUnavailableException(
        'EVIDENCE_STORAGE_UNAVAILABLE: el almacenamiento de evidencias no está disponible.',
      );
    }

    if (!bytes) {
      throw new NotFoundException('El archivo de evidencia no se encuentra en el almacenamiento.');
    }

    return { body: bytes, contentType: record.mimeType, filename: record.fileName };
  }
}
