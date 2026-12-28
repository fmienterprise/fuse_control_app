import { Inject, Injectable } from '@nestjs/common';
import { resolveUbigeoFromCatalog } from '../../../shared/adapters/olva/olva-registry.client';
import {
  filterOlvaOffices,
  olvaUbigeoLabel,
  sortOlvaCatalogItems,
  toOlvaOfficeItems,
  toOlvaUbigeoItems,
} from '../domain/olva-catalog';
import { BULTOS, courierBultos, OLVA_PACKAGES } from '../domain/olva-packages';
import { OLVA_REGISTRY_PORT, OlvaRegistryPort } from './ports/courier-clients.port';

/**
 * Catálogo oficial de distritos/ubigeos de Olva (1876 entradas, cacheado 12h)
 * + sugerencia automática para una ciudad/provincia dada (confirmación humana
 * antifallos antes de emitir guía Olva a domicilio), y catálogo oficial de
 * tiendas/agentes (~428 oficinas, cacheado 12h) para modalidad Tienda/Agente
 * (`delivery_type: 'O'`).
 */
@Injectable()
export class OlvaCatalogsUseCase {
  private olvaUbigeosCache: { at: number; data: any[] } | null = null;
  private olvaOfficesCache: { at: number; data: any[] } | null = null;

  constructor(@Inject(OLVA_REGISTRY_PORT) private readonly olvaRegistry: OlvaRegistryPort) {}

  async getUbigeos(city?: string, province?: string, addressCard?: string) {
    const TTL_MS = 12 * 60 * 60 * 1000;
    let raw: any[] = [];
    if (this.olvaUbigeosCache && Date.now() - this.olvaUbigeosCache.at < TTL_MS) {
      raw = this.olvaUbigeosCache.data;
    } else {
      const res = await this.olvaRegistry.ubigeos();
      raw = Array.isArray(res?.data) ? res.data : [];
      if (raw.length > 0) {
        this.olvaUbigeosCache = { at: Date.now(), data: raw };
      }
    }

    const suggested =
      addressCard || city || province
        ? resolveUbigeoFromCatalog(raw, { addressCard, city, province })
        : null;

    const items = sortOlvaCatalogItems(toOlvaUbigeoItems(raw));

    // Auditoría L17 hallazgo #6 — el catálogo de distritos publica también
    // los bultos y paquetes oficiales de Olva (dominio `olva-packages`):
    // la V2 pinta las opciones que devuelve la API y jamás hardcodea las
    // restricciones de paquetes de Olva («Olva no sirve Caja M»).
    const olvaBultoIds = courierBultos('olva');

    return {
      total: items.length,
      suggestedUbigeoId: suggested ? String(suggested.ubigeo_id) : null,
      suggestedLabel: suggested ? olvaUbigeoLabel(suggested) : null,
      items,
      bultos: BULTOS.filter((bulto) => olvaBultoIds.includes(bulto.id)),
      packages: OLVA_PACKAGES,
    };
  }

  async getOffices(query?: string, ubigeoCode?: string) {
    const TTL_MS = 12 * 60 * 60 * 1000;
    let raw: any[] = [];
    if (this.olvaOfficesCache && Date.now() - this.olvaOfficesCache.at < TTL_MS) {
      raw = this.olvaOfficesCache.data;
    } else {
      const res = await this.olvaRegistry.stores();
      raw = Array.isArray(res?.data) ? res.data : [];
      if (raw.length > 0) {
        this.olvaOfficesCache = { at: Date.now(), data: raw };
      }
    }

    const items = sortOlvaCatalogItems(
      filterOlvaOffices(toOlvaOfficeItems(raw), { ubigeoCode, query }),
    );

    return {
      total: items.length,
      items,
    };
  }
}
