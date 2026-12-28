/** Puerto de datos de la evidencia de entrega (T8/S13). */
export const EVIDENCE_DATA_PORT = Symbol('EVIDENCE_DATA_PORT');
export const EVIDENCE_STORE_PORT = Symbol('EVIDENCE_STORE_PORT');
export interface EvidenceRecordInput {
  orderId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  storageKey: string;
  uploadedBy: string;
}

export interface EvidenceRecordRow {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  storageKey: string;
  uploadedAt: Date;
  uploadedBy: string;
}

export interface EvidenceDataPort {
  /** Columnas ADD-ONLY de `delivery_evidence` (idempotente). */
  ensureSchema(): Promise<void>;
  countActive(orderId: string): Promise<number>;
  create(row: EvidenceRecordInput): Promise<{ id: string; fileName: string; sizeBytes: number }>;
  listActive(orderId: string): Promise<EvidenceRecordRow[]>;
  findActive(fileId: string, orderId: string): Promise<EvidenceRecordRow | null>;
}

/** Almacenamiento de bytes de evidencia (contenido-addressed por sha256). */
export interface EvidenceStorePort {
  put(key: string, data: Buffer, mime: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
}
