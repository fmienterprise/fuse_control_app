import { Injectable } from '@nestjs/common';

export interface BsaleShippingHttpClient {
  get<T = any>(path: string): Promise<T>;
}

export interface BsaleShippingDetail {
  variantId: number | null;
  quantity: number;
}

export interface BsaleShippingRecord {
  id: number;
  guideId: number | null;
  guideNumber: string | null;
  officeId: number | null;
  state: number | null;
  shippingDate: Date | null;
  clientId: number | null;
  clientCode: string | null;
  /** Shipping recipient text as typed in BSale. */
  recipient: string | null;
  /** Total amount of the dispatch guide document. */
  guideTotalAmount: number | null;
  /** Guide serial, e.g. DC01-5125. */
  guideSerial: string | null;
  details: BsaleShippingDetail[];
}

export interface BsaleShippingRelation {
  shippingId?: number;
  guideId?: number;
}

export interface BsaleRecentShippingQuery {
  officeId?: number;
  limit?: number;
  maxPages?: number;
}

const EXPAND_GUIDE_DETAILS = encodeURIComponent('[guide,details]');

function itemsOf(raw: any): any[] {
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.items)) return raw.items;
  if (Array.isArray(raw?.data)) return raw.data;
  return [];
}

function expandedObject(raw: any): any | null {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    if (Array.isArray(raw.items)) return raw.items[0] ?? null;
    return raw;
  }
  return null;
}

function numericId(raw: any): number | null {
  const value = expandedObject(raw);
  const id = Number(value?.id ?? raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function firstPositiveId(...values: any[]): number | null {
  for (const value of values) {
    const id = Number(value);
    if (Number.isInteger(id) && id > 0) return id;
  }
  return null;
}

function parseTimestamp(raw: any): Date | null {
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw;
  if (raw === null || raw === undefined || raw === '') return null;
  const numeric = Number(raw);
  let date: Date;
  if (Number.isFinite(numeric)) {
    date = new Date(Math.abs(numeric) >= 1_000_000_000_000 ? numeric : numeric * 1000);
  } else {
    date = new Date(String(raw));
  }
  return Number.isNaN(date.getTime()) ? null : date;
}

function clientCodeOf(rawClient: any): string | null {
  const client = expandedObject(rawClient);
  const rawCode =
    client?.code ?? client?.identification ?? client?.document ?? client?.documentNumber ?? null;
  const code = String(rawCode ?? '').trim();
  return code || null;
}

function normalizeDetail(raw: any): BsaleShippingDetail {
  const variantId = firstPositiveId(
    raw?.variantId,
    raw?.variant_id,
    numericId(raw?.variant),
    raw?.detail?.variantId,
    raw?.detail?.variant_id,
    numericId(raw?.detail?.variant),
    numericId(raw?.productVariant),
  );
  return {
    variantId,
    quantity: Number(raw?.quantity ?? 0),
  };
}

function normalizeShipping(raw: any): BsaleShippingRecord | null {
  const source = expandedObject(raw) ?? raw;
  const id = firstPositiveId(source?.id);
  if (!id) return null;
  const guide = expandedObject(source?.guide);
  const client = expandedObject(source?.client);
  const guideNumber = String(guide?.number ?? source?.guideNumber ?? '').trim();

  return {
    id,
    guideId: numericId(guide) ?? firstPositiveId(source?.guideId, source?.guide_id),
    guideNumber: guideNumber || null,
    officeId: numericId(source?.office) ?? firstPositiveId(source?.officeId, source?.office_id),
    state: source?.state === null || source?.state === undefined ? null : Number(source.state),
    shippingDate: parseTimestamp(source?.shippingDate ?? source?.shipping_date),
    clientId: numericId(client) ?? firstPositiveId(source?.clientId, source?.client_id),
    clientCode: clientCodeOf(client),
    recipient: String(source?.recipient ?? '').trim() || null,
    guideTotalAmount:
      guide?.totalAmount !== null &&
      guide?.totalAmount !== undefined &&
      Number.isFinite(Number(guide.totalAmount))
        ? Number(guide.totalAmount)
        : null,
    guideSerial: String(guide?.serialNumber ?? '').trim() || null,
    details: itemsOf(source?.details).map(normalizeDetail),
  };
}

/** Read-only BSale shipping access. No writes and no date-range assumptions. */
@Injectable()
export class BsaleShippingReader {
  constructor(private readonly http: BsaleShippingHttpClient) {}

  private async withClientIdentity(record: BsaleShippingRecord): Promise<BsaleShippingRecord> {
    if (record.clientCode || !record.clientId) return record;
    try {
      const client = await this.http.get(`/clients/${record.clientId}.json`);
      return { ...record, clientCode: clientCodeOf(client) };
    } catch {
      // A missing client identity is an honest non-match, never a guessed one.
      return record;
    }
  }

  async readByRelation(relation: BsaleShippingRelation): Promise<BsaleShippingRecord | null> {    const shippingId = Number(relation.shippingId);
    const guideId = Number(relation.guideId);
    if (Number.isInteger(shippingId) && shippingId > 0) {
      const raw = await this.http.get(`/shippings/${shippingId}.json?expand=${EXPAND_GUIDE_DETAILS}`);
      const record = normalizeShipping(raw);
      return record ? this.withClientIdentity(record) : null;
    }
    if (Number.isInteger(guideId) && guideId > 0) {
      const raw = await this.http.get(
        `/shippings.json?guideid=${guideId}&limit=2&offset=0&expand=${EXPAND_GUIDE_DETAILS}`,
      );
      const records = itemsOf(raw).map(normalizeShipping).filter(Boolean) as BsaleShippingRecord[];
      if (records.length !== 1) return null;
      return this.withClientIdentity(records[0]);
    }
    return null;
  }

  /**
   * Líneas físicas y total del documento BSale (`GET /documents/{id}.json` y
   * `/details.json`). Es la fuente de verdad para comprobar que un despacho
   * corresponde al documento: las líneas locales pueden no tener el id de
   * variante BSale (pedidos originados en Shopify). Solo lectura.
   */
  async readDocumentDispatchFacts(
    documentId: number,
  ): Promise<{ details: BsaleShippingDetail[]; totalAmount: number | null } | null> {
    const id = Number(documentId);
    if (!Number.isInteger(id) || id <= 0) return null;
    const [document, detailsRaw] = await Promise.all([
      this.http.get<any>(`/documents/${id}.json`),
      this.http.get<any>(`/documents/${id}/details.json?limit=50&offset=0`),
    ]);
    const total = Number(document?.totalAmount);
    return {
      details: itemsOf(detailsRaw).map(normalizeDetail),
      totalAmount: Number.isFinite(total) ? total : null,
    };
  }

  async listRecentActive(query: BsaleRecentShippingQuery = {}): Promise<BsaleShippingRecord[]> {
    const officeId = Number.isInteger(query.officeId) && Number(query.officeId) > 0
      ? Number(query.officeId)
      : 3;
    const limit = Math.min(100, Math.max(1, Math.floor(query.limit ?? 50)));
    const maxPages = Math.min(10, Math.max(1, Math.floor(query.maxPages ?? 2)));
    const records: BsaleShippingRecord[] = [];

    // BSale lists shippings oldest-first. Read the tail of the collection so
    // the most recent dispatches are the ones evaluated, not the 2024 ones.
    const probe = await this.http.get(
      `/shippings.json?officeid=${officeId}&limit=1&offset=0`,
    );
    const total = Number((probe as any)?.count);
    const baseOffset =
      Number.isFinite(total) && total > limit * maxPages ? total - limit * maxPages : 0;

    for (let page = 0; page < maxPages; page += 1) {
      const offset = baseOffset + page * limit;
      const raw = await this.http.get(
        `/shippings.json?officeid=${officeId}&limit=${limit}&offset=${offset}&expand=${EXPAND_GUIDE_DETAILS}`,
      );
      const items = itemsOf(raw);
      for (const item of items) {
        const record = normalizeShipping(item);
        if (!record || record.state !== 0 || record.officeId !== officeId) continue;
        records.push(record);
      }
      if (items.length < limit) break;
    }

    const enriched: BsaleShippingRecord[] = [];
    for (const record of records) {
      enriched.push(await this.withClientIdentity(record));
    }
    return enriched;
  }
}
