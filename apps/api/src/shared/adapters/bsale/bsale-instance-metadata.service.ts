import { Injectable, Logger, Optional } from '@nestjs/common';
import { BsaleHttpClient } from './bsale-erp.adapter';
import { DefaultBsaleHttpClient } from './bsale-http.client';
import {
  BsaleEmissionProfile,
  BsaleEmissionProfileResolver,
  BsaleConfigError,
  loadBsaleEmissionProfile,
} from './bsale-emission-profile';

/**
 * Descubrimiento dinámico de metadatos de la instancia BSale configurada
 * (DIRECTIVA DEL USUARIO: leer de donde esté configurado; nada hardcodeado).
 *
 * Los endpoints de colección son los oficiales de BSale v1 (los mismos que el
 * LEEME del sandbox manda consultar para resolver ids:
 * /document_types.json, /offices.json, /products.json, /variants.json… y sus
 * hermanos /payment_types.json, /price_lists.json, /taxes.json, /users.json).
 *
 * Orden de selección por criterio CONFIGURABLE (nombre/código/letter), con las
 * variables de entorno como ÚLTIMO recurso:
 *   1. nombre por criterio (env BSALE_*_NAME o lista por defecto del contrato)
 *   2. id numérico de entorno BSALE_*_ID, validado contra la colección viva
 *   3. único elemento activo de la colección (regla determinista, sin elegir
 *      entre varios)
 *   4. BsaleConfigError (nunca se adivina un id)
 * Si la colección no existe en la instancia (404/405) se cae al paso 2.
 *
 * Criterios por defecto = identidades verificadas por los scripts de
 * referencia (shopify_sale.py settings()): nombres normalizados sin acentos.
 */
const DEFAULT_DOC_TYPE_RECOJO_NAMES = ['VENTA WEB RT LN', 'BOLETA BSALE PRUEBA'];
const DEFAULT_DOC_TYPE_ENVIO_NAMES = ['VENTA WEB ENVIO', 'BOLETA BSALE PRUEBA'];
const DEFAULT_OFFICE_NAMES = ['LIMA NORTE'];
const DEFAULT_PAYMENT_NAMES = ['WEB POS', 'EFECTIVO'];
const DEFAULT_PRICE_LIST_NAMES = ['PRECIO BASE', 'LISTA BASE'];
const DEFAULT_SELLER_NAMES = ['VENDEDOR WEB WEB'];

const PROFILE_CACHE_TTL_MS = 5 * 60 * 1000;
const PAGE_LIMIT = 50;
const MAX_PAGES = 400;

/** Misma normalización que shopify_sale.py normalized(): sin acentos, mayúsculas. */
export function normalizeCriterion(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function isActive(item: any): boolean {
  return Number(item?.state ?? 0) === 0;
}

/** Nombre para el criterio: `name` o firstName+lastName (usuarios BSale). */
function displayName(item: any): string {
  if (item?.name) return String(item.name);
  return [item?.firstName, item?.lastName].filter(Boolean).join(' ');
}

@Injectable()
export class BsaleInstanceMetadataService implements BsaleEmissionProfileResolver {
  private readonly logger = new Logger(BsaleInstanceMetadataService.name);
  private cache?: { profile: BsaleEmissionProfile; at: number };
  /** Origen de cada id resuelto (auditoría / log de la corrida de emisión). */
  lastSources: Record<string, string> = {};

  constructor(
    @Optional()
    private readonly http: BsaleHttpClient = new DefaultBsaleHttpClient(),
    @Optional()
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  async resolve(): Promise<BsaleEmissionProfile> {
    if (this.cache && Date.now() - this.cache.at < PROFILE_CACHE_TTL_MS) {
      return this.cache.profile;
    }
    const env = loadBsaleEmissionProfile(this.env);
    const sources: Record<string, string> = {};

    // ── Tipos de documento por modalidad (49/50 clasificación FUSE) ──
    const docTypes = await this.collection('/document_types.json');
    const docTypeRecojo = await this.select(
      'docTypeRecojo',
      '/document_types',
      docTypes,
      this.nameCriteria('BSALE_DOC_TYPE_RECOJO_NAME', DEFAULT_DOC_TYPE_RECOJO_NAMES),
      env.docTypeRecojo,
      sources,
    );
    const docTypeEnvio = await this.select(
      'docTypeEnvio',
      '/document_types',
      docTypes,
      this.nameCriteria('BSALE_DOC_TYPE_ENVIO_NAME', DEFAULT_DOC_TYPE_ENVIO_NAMES),
      env.docTypeEnvio,
      sources,
    );

    // ── Sucursal, pago y lista de precios ──
    const offices = await this.collection('/offices.json');
    const officeId = await this.select(
      'officeId',
      '/offices',
      offices,
      this.nameCriteria('BSALE_OFFICE_NAME', DEFAULT_OFFICE_NAMES),
      env.officeId,
      sources,
    );
    const payments = await this.collection('/payment_types.json');
    const paymentTypeId = await this.select(
      'paymentTypeId',
      '/payment_types',
      payments,
      this.nameCriteria('BSALE_PAYMENT_TYPE_NAME', DEFAULT_PAYMENT_NAMES),
      env.paymentTypeId,
      sources,
    );
    const priceLists = await this.collection('/price_lists.json');
    const priceListId = await this.select(
      'priceListId',
      '/price_lists',
      priceLists,
      this.nameCriteria('BSALE_PRICE_LIST_NAME', DEFAULT_PRICE_LIST_NAMES),
      env.priceListId,
      sources,
    );

    // ── Impuesto: IGV 18% code 1000 (identidad verificada en taxes/1.json) ──
    const taxes = await this.collection('/taxes.json');
    let taxId: string;
    if (taxes) {
      const igv = taxes.find(
        (t) =>
          isActive(t) && Number(t.percentage) === 18 && String(t.code ?? '') === '1000',
      );
      if (igv) {
        taxId = `[${Number(igv.id)}]`;
        sources.taxId = `criterio: IGV 18% code 1000 (id ${igv.id})`;
      } else if (env.taxId) {
        taxId = env.taxId;
        sources.taxId = 'env BSALE_TAX_ID';
      } else {
        throw new BsaleConfigError(
          'BSALE_CONFIG_UNRESOLVED: la instancia no expone un impuesto IGV 18% (code 1000) y no hay BSALE_TAX_ID.',
        );
      }
    } else if (env.taxId) {
      taxId = env.taxId;
      sources.taxId = 'env BSALE_TAX_ID (colección taxes no disponible)';
    } else {
      // Recurso inexistente en la instancia: conserva el default que el script
      // de referencia validó en producción (taxes/1.json = IGV 18%).
      taxId = '[1]';
      sources.taxId = 'default script shopify_sale.py (colección taxes no disponible)';
    }

    // ── Vendedor: mejor esfuerzo por nombre; si no, se omite (como el script
    //    sandbox) — el API asigna el usuario de la token en ese caso. ──
    const users = await this.collection('/users.json');
    let sellerId: number | undefined;
    if (users) {
      const seller =
        this.pickByName(users, this.nameCriteria('BSALE_SELLER_NAME', DEFAULT_SELLER_NAMES)) ??
        this.pickById(users, env.sellerId);
      if (seller) {
        sellerId = Number(seller.id);
        sources.sellerId = sellerId === env.sellerId ? `env id ${env.sellerId}` : 'nombre';
      } else {
        sources.sellerId = 'omitido (sin vendedor por criterio en la instancia)';
      }
    } else if (env.sellerId !== undefined) {
      sellerId = env.sellerId;
      sources.sellerId = `env id ${env.sellerId} (colección users no disponible)`;
    } else {
      sources.sellerId = 'omitido (colección users no disponible)';
    }

    const profile: BsaleEmissionProfile = {
      docTypeRecojo,
      docTypeEnvio,
      officeId,
      sellerId,
      priceListId,
      paymentTypeId,
      taxId,
    };
    this.lastSources = sources;
    this.cache = { profile, at: Date.now() };
    this.logger.log(
      `[BSALE DISCOVERY] Perfil resuelto: doc49=${docTypeRecojo} doc50=${docTypeEnvio} office=${officeId} ` +
        `seller=${sellerId ?? 'omitido'} priceList=${priceListId} payment=${paymentTypeId} tax=${taxId} ` +
        `| fuentes: ${JSON.stringify(sources)}`,
    );
    return profile;
  }

  invalidate(): void {
    this.cache = undefined;
  }

  // ────────────────────────────── selección por criterio ──────────────────────

  private nameCriteria(envKey: string, defaults: string[]): string[] {
    const configured = this.env[envKey]?.trim();
    return configured ? [configured] : defaults;
  }

  private async select(
    kind: string,
    collectionPath: string,
    items: any[] | null,
    names: string[],
    envId: number | undefined,
    sources: Record<string, string>,
  ): Promise<number> {
    if (items) {
      const byName = this.pickByName(items, names);
      if (byName) {
        sources[kind] = `nombre "${names.find((n) => normalizeCriterion(n) === normalizeCriterion(displayName(byName)))}" → id ${byName.id}`;
        return Number(byName.id);
      }
      const byEnv = this.pickById(items, envId);
      if (byEnv) {
        sources[kind] = `env id ${envId} (validado contra la instancia)`;
        return Number(byEnv.id);
      }
      const single = this.pickSingle(items);
      if (single) {
        sources[kind] = `único elemento activo → id ${single.id}`;
        return Number(single.id);
      }
      throw new BsaleConfigError(
        `BSALE_CONFIG_UNRESOLVED: ${kind} sin coincidencia en la instancia ` +
          `(criterio de nombre: [${names.join(' | ')}], env BSALE_*_ID: ${envId ?? 'sin'}). No se adivina un id.`,
      );
    }
    if (envId !== undefined) {
      // Colección inexistente: se valida el id de entorno con el GET simple
      // que los scripts sí usaron (settings(): payment_types/{id}.json etc.).
      const remote = await this.getIfExists(`${collectionPath}/${envId}.json`);
      if (remote && isActive(remote)) {
        sources[kind] = `env id ${envId} (validado por GET ${collectionPath}/${envId}.json)`;
        return envId;
      }
      throw new BsaleConfigError(
        `BSALE_CONFIG_UNRESOLVED: ${kind}: el id de entorno ${envId} no existe/activo en la instancia.`,
      );
    }
    throw new BsaleConfigError(
      `BSALE_CONFIG_UNRESOLVED: ${kind}: la colección no está disponible en la instancia y no hay BSALE_*_ID en el entorno.`,
    );
  }

  /** GET simple; null si el recurso no existe (404/405), otros fallos propagan. */
  private async getIfExists(path: string): Promise<any | null> {
    try {
      return await this.http.get<any>(path);
    } catch (err: any) {
      const msg = String(err?.message || err);
      if (/BSALE_HTTP_ERROR: (404|405|410)/.test(msg)) return null;
      throw err;
    }
  }

  private pickByName(items: any[], names: string[]): any | undefined {
    for (const name of names) {
      const hit = items.find(
        (i) => isActive(i) && normalizeCriterion(displayName(i)) === normalizeCriterion(name),
      );
      if (hit) return hit;
    }
    return undefined;
  }

  private pickById(items: any[], id: number | undefined): any | undefined {
    if (id === undefined) return undefined;
    return items.find((i) => Number(i.id) === Number(id) && isActive(i));
  }

  private pickSingle(items: any[]): any | undefined {
    const active = items.filter(isActive);
    return active.length === 1 ? active[0] : undefined;
  }

  // ────────────────────────────── colecciones paginadas ──────────────────────

  /**
   * Colección paginada de BSale ({count, items}). Devuelve null si el recurso
   * no existe en esta instancia (404/405) — el fallback decide; cualquier
   * otro fallo (red/auth/5xx) se propaga para que la fase 0 aborte sin tocar
   * estados.
   */
  private async collection(path: string): Promise<any[] | null> {
    const items: any[] = [];
    let offset = 0;
    let count: number | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      let res: { count?: number; items?: any[] };
      try {
        res = await this.http.get<{ count?: number; items?: any[] }>(
          `${path}?limit=${PAGE_LIMIT}&offset=${offset}`,
        );
      } catch (err: any) {
        const msg = String(err?.message || err);
        if (/BSALE_HTTP_ERROR: (404|405|410)/.test(msg)) return null;
        throw err;
      }
      const rows = Array.isArray(res?.items) ? res.items : [];
      if (typeof res?.count === 'number') count = res.count;
      if (!rows.length) break;
      items.push(...rows);
      offset += rows.length;
      if (rows.length < PAGE_LIMIT) break;
      if (count !== undefined && offset >= count) break;
    }
    return items;
  }
}
