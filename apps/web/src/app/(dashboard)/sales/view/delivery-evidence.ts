export const EVIDENCE_MAX_FILES = 3;
export const EVIDENCE_MAX_BYTES = 5 * 1024 * 1024; // 5 MB

export interface EvidenceFileCandidate {
  name: string;
  type: string;
  size: number;
}

export interface UploadedEvidenceItem {
  fileId: string;
  fileName: string;
  size: number;
  mimeType?: string;
  uploadedAt?: string;
  uploadedBy?: string;
}

export type EvidenceValidationResult =
  | { ok: true }
  | { ok: false; error: string };

export function validateEvidenceFiles(
  files: readonly EvidenceFileCandidate[],
  existingCount = 0,
): EvidenceValidationResult {
  if (files.length === 0) {
    return {
      ok: false,
      error: 'Selecciona al menos una imagen de evidencia (acta, DNI o firma).',
    };
  }
  if (existingCount + files.length > EVIDENCE_MAX_FILES) {
    return {
      ok: false,
      error: `Máximo ${EVIDENCE_MAX_FILES} archivos de evidencia por pedido.`,
    };
  }
  for (const file of files) {
    const mime = String(file.type || '').trim().toLowerCase();
    if (!mime.startsWith('image/')) {
      return {
        ok: false,
        error: `El archivo "${file.name}" no es una imagen válida (solo image/*).`,
      };
    }
    if (!Number.isFinite(file.size) || file.size <= 0) {
      return {
        ok: false,
        error: `El archivo "${file.name}" está vacío.`,
      };
    }
    if (file.size > EVIDENCE_MAX_BYTES) {
      return {
        ok: false,
        error: `El archivo "${file.name}" supera el límite de 5 MB.`,
      };
    }
  }
  return { ok: true };
}

export function canConfirmStoreDelivery(params: {
  dniChecked: boolean;
  uploadedCount: number;
  busy?: boolean;
}): boolean {
  return Boolean(params.dniChecked && params.uploadedCount >= 1 && !params.busy);
}

export function evidenceUploadUrl(orderNumber: string): string {
  return `/api/shipping/shipments/${encodeURIComponent(orderNumber)}/evidence`;
}

export function evidenceDownloadUrl(orderNumber: string, fileId: string): string {
  return `/api/shipping/shipments/${encodeURIComponent(orderNumber)}/evidence/${encodeURIComponent(fileId)}`;
}

export function formatEvidenceSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const EVIDENCE_WEBP_MAX_DIMENSION = 1600;
const EVIDENCE_WEBP_QUALITY = 0.8;

/**
 * Compresses an image File to .webp (max 1600px, quality 0.80) in the browser
 * to minimize disk usage on the VPS. Falls back to the original file if
 * canvas/ImageBitmap is unavailable (e.g. unit tests) or compression does not shrink it.
 */
export async function compressImageToWebp(file: File): Promise<File> {
  if (
    typeof document === 'undefined' ||
    typeof createImageBitmap !== 'function' ||
    file.type === 'image/webp'
  ) {
    return file;
  }

  try {
    const bitmap = await createImageBitmap(file);
    try {
      const maxDim = Math.max(bitmap.width, bitmap.height);
      const scale = maxDim > EVIDENCE_WEBP_MAX_DIMENSION ? EVIDENCE_WEBP_MAX_DIMENSION / maxDim : 1;
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return file;
      ctx.drawImage(bitmap, 0, 0, width, height);

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/webp', EVIDENCE_WEBP_QUALITY),
      );
      if (!blob || blob.size === 0 || (blob.size >= file.size && file.size <= EVIDENCE_MAX_BYTES)) {
        return file;
      }

      const baseName = file.name.replace(/\.[^.]+$/, '') || 'evidencia';
      return new File([blob], `${baseName}.webp`, {
        type: 'image/webp',
        lastModified: file.lastModified,
      });
    } finally {
      bitmap.close();
    }
  } catch {
    return file;
  }
}

export async function listOrderEvidence(
  orderNumber: string,
  fetchFn: typeof fetch = fetch,
): Promise<UploadedEvidenceItem[]> {
  const clean = String(orderNumber ?? '').trim();
  if (!clean) return [];
  try {
    const res = await fetchFn(evidenceUploadUrl(clean), { credentials: 'include' });
    if (!res.ok) return [];
    const data = (await res.json()) as { items?: UploadedEvidenceItem[] };
    return Array.isArray(data?.items) ? data.items : [];
  } catch {
    return [];
  }
}

export async function uploadOrderEvidence(params: {
  orderNumber: string;
  files: File[];
  existingCount?: number;
  fetchFn?: typeof fetch;
}): Promise<{ uploaded: UploadedEvidenceItem[] }> {
  const compressedFiles = await Promise.all(params.files.map((f) => compressImageToWebp(f)));
  const validation = validateEvidenceFiles(compressedFiles, params.existingCount ?? 0);
  if (!validation.ok) {
    throw new Error(validation.error);
  }

  const formData = new FormData();
  for (const file of compressedFiles) {
    formData.append('files', file);
  }

  const doFetch = params.fetchFn ?? fetch;
  const res = await doFetch(evidenceUploadUrl(params.orderNumber), {
    method: 'POST',
    credentials: 'include',
    body: formData,
  });

  if (!res.ok) {
    let msg = `No se pudo subir la evidencia (HTTP ${res.status}).`;
    try {
      const data = await res.json();
      msg = String(data?.message || data?.error || msg);
    } catch {
      // Keep default honest error message
    }
    throw new Error(msg);
  }

  const data = (await res.json()) as { uploaded?: UploadedEvidenceItem[] };
  return { uploaded: Array.isArray(data?.uploaded) ? data.uploaded : [] };
}
