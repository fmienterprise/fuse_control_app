/**
 * Puerto de almacenamiento de documentos de courier (rótulos/guías PDF).
 *
 * Fase 1 del rediseño de orders_journal: los PDFs viven en filesystem/volumen
 * configurable y en Postgres SOLO se persisten `storage_key` + `sha256`
 * (mismo patrón que `delivery_evidence`). Ninguna columna de la base acepta
 * `data:*;base64,...` — ver `assertNoDataUri` abajo (contrato del puerto,
 * importable desde la capa aplicación sin romper G-03).
 */
import { BadRequestException } from '@nestjs/common';

export const DOCUMENT_STORAGE = Symbol('DOCUMENT_STORAGE');

export interface StoredDocument {
  /** Clave relativa dentro del storage, ej. `{orderId}/{sha256}.pdf`. */
  storageKey: string;
  /** Hex sha256 de los bytes escritos (verificado por round-trip). */
  sha256: string;
  sizeBytes: number;
}

export interface DocumentStoragePort {
  /**
   * Escribe el buffer del PDF bajo `scope` y devuelve storageKey + sha256
   * tras verificar el round-trip (leer → recalcular hash → comparar).
   */
  savePdf(scope: string, pdf: Buffer): Promise<StoredDocument>;
  /** Lee un documento por storageKey; `null` si no existe. */
  get(storageKey: string): Promise<Buffer | null>;
}

/** Prefijo de la referencia persistida en columnas legadas (`*_url`). */
export const ShippingDocReference = {
  PREFIX: 'shipping-docs/',
} as const;

/** `shipping-docs/{storageKey}` — referencia legible que jamás es un data: URI. */
export function buildShippingDocReference(storageKey: string): string {
  return `${ShippingDocReference.PREFIX}${storageKey}`;
}

const DATA_URI_BASE64_RE = /^data:[^;]+;base64,/;

/** True solo para strings `data:*;base64,...` (el patrón prohibido en DB-02). */
export function isDataUri(value: unknown): boolean {
  return typeof value === 'string' && DATA_URI_BASE64_RE.test(value.trim());
}

/**
 * Guardia DB-02: persistir un `data:*;base64,...` en cualquier columna de la
 * base es un error de dominio — el binario vive en el storage y en la columna
 * solo entra `storage_key` + `sha256`.
 */
export class DataUriPersistError extends BadRequestException {
  constructor(column: string) {
    super(
      `DATA_URI_PERSIST_FORBIDDEN: no se permite persistir data: URIs en la columna ${column}; ` +
        'usa document-storage (storage_key + sha256).',
    );
  }
}

export function assertNoDataUri(value: unknown, column: string): void {
  if (isDataUri(value)) {
    throw new DataUriPersistError(column);
  }
}
