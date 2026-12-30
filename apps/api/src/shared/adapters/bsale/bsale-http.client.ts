import { BsaleHttpClient } from './bsale-erp.adapter';

// Host real de la API de BSale que usa FUSE (verificado contra /offices.json).
const BASE_FALLBACK = 'https://api.bsale.io/v1';
const MAX_BODY_SNIPPET = 300;

// T51 — delta de anulaciones: las consultas recientes acotan su espera para
// no colgar el tick de 5 minutos (R2.F: SOLO los métodos nuevos llevan
// timeout; los métodos existentes quedan intactos, fuera de alcance).
const RECENT_QUERY_TIMEOUT_MS = 20_000;
const DEFAULT_RECENT_WINDOW_HOURS = 48;
const DEFAULT_RECENT_PAGE_LIMIT = 100;
const RECENT_QUERY_MAX_PAGES = 3;

export interface BsaleRecentQueryOptions {
  /** Ventana hacia atrás en horas (default 48). */
  windowHours?: number;
  /** Tamaño de página (default 100). */
  limit?: number;
}

/** Documento devuelto por `GET /v1/documents.json?state=1`. */
export interface BsaleRecentVoidedDocument {
  id: number;
}

/** Devolución/Nota de Crédito con la referencia al documento original. */
export interface BsaleRecentReturn {
  referenceDocumentId: number;
}

/** Contrato mínimo del delta de anulaciones (T51) que consume el scheduler. */
export interface BsaleVoidDeltaClient {
  listRecentVoidedDocuments(
    options?: BsaleRecentQueryOptions,
  ): Promise<BsaleRecentVoidedDocument[]>;
  listRecentReturns(options?: BsaleRecentQueryOptions): Promise<BsaleRecentReturn[]>;
}

function positiveInt(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) && Number(value) > 0 ? Math.floor(Number(value)) : fallback;
}

/**
 * Ventana `[desde, hasta]` en segundos epoch de las consultas recientes.
 * Misma regla documentada que `BsaleErpAdapter.listDocuments` (TK09-1095):
 * `emission_date` de BSale es medianoche UTC del día de Lima, así que el
 * inicio retrocede al piso del día UTC − 1 día extra para no excluir el día
 * de ayer en Lima. Generosa pero acotada (el límite de páginas manda).
 */
function recentWindowSeconds(
  windowHours: number,
  nowMs = Date.now(),
): { sinceSeconds: number; untilSeconds: number } {
  const sinceMs = nowMs - windowHours * 3_600_000;
  const sinceSeconds = Math.floor(sinceMs / 86_400_000) * 86_400 - 86_400;
  const untilSeconds = Math.max(sinceSeconds, Math.floor(nowMs / 1000));
  return { sinceSeconds, untilSeconds };
}

function numericId(value: any): number | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  if (typeof value === 'object') {
    const rawId = value.id;
    if (rawId !== null && rawId !== undefined && rawId !== '') {
      const parsed = Number(rawId);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
    }
    if (typeof value.href === 'string') {
      const match = value.href.match(/\/(\d+)\.json(?:\?|$)/);
      if (match) {
        const parsed = Number(match[1]);
        return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
      }
    }
    return undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Referencia INEQUÍVOCA de una devolución al documento original
 * (`reference_document*`). `credit_note` NO se usa: es la NC generada y su id
 * podría colisionar con el id de una venta activa (se anularía la orden
 * equivocada). Sin referencia parseable → fail-closed.
 */
function referenceDocumentIdOf(item: any): number | undefined {
  return (
    numericId(item?.reference_document_id) ??
    numericId(item?.referenceDocumentId) ??
    numericId(item?.reference_document) ??
    numericId(item?.referenceDocument)
  );
}

/** Epoch en segundos desde número (s o ms), string numérico o fecha ISO. */
function parseEpochSeconds(value: any): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : Math.floor(value.getTime() / 1000);
  }
  const asNumber = Number(value);
  if (Number.isFinite(asNumber)) {
    return asNumber < 1e12 ? Math.floor(asNumber) : Math.floor(asNumber / 1000);
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : Math.floor(parsed.getTime() / 1000);
}

function token(): string {
  return process.env.BSALE_ACCESS_TOKEN || '';
}

function apiBase(): string {
  return process.env.BSALE_API_BASE || BASE_FALLBACK;
}

function snippet(text: string): string {
  const flat = (text || '').replace(/\s+/g, ' ').trim();
  return flat.length > MAX_BODY_SNIPPET ? `${flat.slice(0, MAX_BODY_SNIPPET)}…` : flat;
}

/**
 * Cliente HTTP compartido de BSale (misma token/base que usa el módulo de
 * inventario para el stock cada 5 minutos).
 * Invariante de honestidad: el error SIEMPLE conserva status + cuerpo de BSale
 * para poder reportar un BLOCKER real (auth/permisos) sin adivinar.
 */
export class DefaultBsaleHttpClient implements BsaleHttpClient, BsaleVoidDeltaClient {
  private baseHeaders(): Record<string, string> {
    return {
      access_token: token(),
      Accept: 'application/json',
    };
  }

  /**
   * `get` con timeout (T51): el error conserva status + cuerpo de BSale
   * exactamente igual que `get` (`BSALE_HTTP_ERROR` + `err.status`).
   * R2.F — solo lo usan los métodos nuevos del delta de anulaciones.
   */
  private async getWithTimeout<T = any>(path: string): Promise<T> {
    const res = await fetch(`${apiBase()}${path}`, {
      headers: this.baseHeaders(),
      signal: AbortSignal.timeout(RECENT_QUERY_TIMEOUT_MS),
    });
    if (!res.ok) {
      const bodyText = typeof res.text === 'function' ? await res.text() : '';
      const err: any = new Error(
        `BSALE_HTTP_ERROR: ${res.status} ${res.statusText} | ${snippet(bodyText)}`,
      );
      err.status = res.status;
      throw err;
    }
    return res.json();
  }

  /**
   * T51 — documentos anulados recientes: `GET /v1/documents.json` con el
   * filtro `state=1` + ventana `emissiondaterange` acotada (una sola página
   * de `limit`). Fail-closed: solo devuelve items con `state`/`status` == 1
   * (un state ausente/distinto jamás autoriza a anular una orden activa).
   */
  async listRecentVoidedDocuments(
    options: BsaleRecentQueryOptions = {},
  ): Promise<BsaleRecentVoidedDocument[]> {
    const windowHours = positiveInt(options.windowHours, DEFAULT_RECENT_WINDOW_HOURS);
    const limit = positiveInt(options.limit, DEFAULT_RECENT_PAGE_LIMIT);
    const { sinceSeconds, untilSeconds } = recentWindowSeconds(windowHours);
    const data = await this.getWithTimeout<any>(
      `/documents.json?state=1&emissiondaterange=[${sinceSeconds},${untilSeconds}]` +
        `&limit=${limit}&offset=0`,
    );
    const items = Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : [];
    const out: BsaleRecentVoidedDocument[] = [];
    for (const item of items) {
      const id = numericId(item?.id);
      const state = Number(item?.state ?? item?.status ?? 0);
      if (id !== undefined && state === 1) out.push({ id });
    }
    return out;
  }

  /**
   * T51 — devoluciones/Notas de Crédito recientes: `GET /v1/returns.json`
   * paginado y acotado (`limit` × `RECENT_QUERY_MAX_PAGES`) con filtro de
   * ventana sobre la fecha del item cuando es parseable (los items sin fecha
   * se conservan: no hay forma de saber su recencia y el cruce con órdenes
   * activas acota el trabajo real). Devuelve solo la referencia inequívoca
   * al documento original (`referenceDocumentId`).
   */
  async listRecentReturns(options: BsaleRecentQueryOptions = {}): Promise<BsaleRecentReturn[]> {
    const windowHours = positiveInt(options.windowHours, DEFAULT_RECENT_WINDOW_HOURS);
    const limit = positiveInt(options.limit, DEFAULT_RECENT_PAGE_LIMIT);
    const { sinceSeconds } = recentWindowSeconds(windowHours);
    const out: BsaleRecentReturn[] = [];
    for (let page = 0; page < RECENT_QUERY_MAX_PAGES; page += 1) {
      const offset = page * limit;
      const data = await this.getWithTimeout<any>(`/returns.json?limit=${limit}&offset=${offset}`);
      const items = Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : [];
      for (const item of items) {
        const referenceDocumentId = referenceDocumentIdOf(item);
        if (referenceDocumentId === undefined) continue;
        const itemSeconds = parseEpochSeconds(
          item?.emission_date ??
            item?.emissionDate ??
            item?.record_date ??
            item?.recordDate ??
            item?.created_at ??
            item?.createdAt,
        );
        if (itemSeconds !== null && itemSeconds < sinceSeconds) continue;
        out.push({ referenceDocumentId });
      }
      if (items.length < limit) break;
    }
    return out;
  }

  async get<T = any>(path: string): Promise<T> {
    const res = await fetch(`${apiBase()}${path}`, { headers: this.baseHeaders() });
    if (!res.ok) {
      const bodyText = typeof res.text === 'function' ? await res.text() : '';
      const err: any = new Error(
        `BSALE_HTTP_ERROR: ${res.status} ${res.statusText} | ${snippet(bodyText)}`,
      );
      err.status = res.status;
      throw err;
    }
    return res.json();
  }

  async post<T = any>(path: string, body: any): Promise<T> {
    const res = await fetch(`${apiBase()}${path}`, {
      method: 'POST',
      headers: { ...this.baseHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(
        `BSALE_HTTP_ERROR: ${res.status} ${res.statusText} | ${snippet(await res.text())}`,
      );
    }
    return res.json();
  }

  async patch<T = any>(path: string, body: any): Promise<T> {
    const res = await fetch(`${apiBase()}${path}`, {
      method: 'PATCH',
      headers: { ...this.baseHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(
        `BSALE_HTTP_ERROR: ${res.status} ${res.statusText} | ${snippet(await res.text())}`,
      );
    }
    return res.json();
  }

  async put<T = any>(path: string, body: any): Promise<T> {
    const res = await fetch(`${apiBase()}${path}`, {
      method: 'PUT',
      headers: { ...this.baseHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(
        `BSALE_HTTP_ERROR: ${res.status} ${res.statusText} | ${snippet(await res.text())}`,
      );
    }
    return res.json();
  }

  async delete<T = any>(path: string): Promise<T> {
    const res = await fetch(`${apiBase()}${path}`, {
      method: 'DELETE',
      headers: this.baseHeaders(),
    });
    if (!res.ok) {
      throw new Error(
        `BSALE_HTTP_ERROR: ${res.status} ${res.statusText} | ${snippet(await res.text())}`,
      );
    }
    const text = typeof res.text === 'function' ? await res.text() : '';
    if (!text.trim()) return {} as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      return { raw: text } as T;
    }
  }
}
