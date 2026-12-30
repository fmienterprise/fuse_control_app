import { Inject, Injectable } from '@nestjs/common';
import {
  normalizeShalomTierKey,
  resolveShalomPackageForTier,
} from '../../../shared/adapters/shalom/shalom-package-tiers';
import { computeShalomRouteBoxFit } from '../domain/shalom-route-boxfit';
import { ROUTE_BOXFIT_PORT, RouteBoxFitPort } from './ports/shipment-read.port';
import { SHIPMENT_LIST_PORT, ShipmentListPort } from './ports/shipment-read.port';
import { SHIPPING_DATA_PORT, ShippingDataPort } from './ports/shipping-data.port';
import {
  SHIPPING_SETTINGS_PORT,
  ShippingSettingsPort,
} from './ports/shipping-settings.port';

export const SHIPMENT_LIST_USE_CASE = 'SHIPMENT_LIST_USE_CASE';

/**
 * GET /shipping/shipments — listado de envíos que ve el equipo, decorado con
 * la tier cotizada y la ADVERTENCIA de ruta (T26): la caja de la tier, la
 * categoría MÁXIMA que la ruta admite y el veredicto honesto cuando el bulto
 * no es enviado por ESA ruta. La decisión es del EQUIPO: FUSE jamás cambia
 * agencia ni courier. Solo Shalom tiene catálogo → en Olva `boxFit` es null.
 */
@Injectable()
export class ListShipmentsUseCase {
  constructor(
    @Inject(SHIPMENT_LIST_PORT) private readonly mapper: ShipmentListPort,
    @Inject(ROUTE_BOXFIT_PORT) private readonly packageFit: RouteBoxFitPort,
    @Inject(SHIPPING_DATA_PORT) private readonly data: ShippingDataPort,
    @Inject(SHIPPING_SETTINGS_PORT) private readonly settings: ShippingSettingsPort,
  ) {}

  async execute(orderNumber?: string): Promise<{ total: number; items: any[] }> {
    const list = await this.mapper.listShipments(orderNumber);
    const items = await this.withRouteBoxFit(list.items, orderNumber);
    return {
      total: list.total,
      items,
    };
  }

  /**
   * T26 — bulto por envío + ADVERTENCIA de ruta en la ficha que el equipo ya
   * ve (GET /shipping/shipments): la caja de la tier cotizada, la categoría
   * MÁXIMA que la ruta admite y el veredicto honesto cuando el bulto no es
   * enviado por ESA ruta. La decisión (otra sucursal / otra courier /
   * registro manual) es del EQUIPO: FUSE jamás cambia agencia ni courier.
   * Solo Shalom tiene catálogo de categorías → en Olva `boxFit` es null.
   */
  private async withRouteBoxFit(
    items: any[],
    orderNumber?: string,
  ): Promise<any[]> {
    if (!Array.isArray(items) || items.length === 0) return items;

    // Tier cotizada de cada pedido (quote_bulto, columna añadida con SQL plano)
    let tiers = new Map<string, string | null>();
    try {
      // T45 (BURRADA #1): el orderNumber se hilvana hasta el puerto para que
      // el adaptador acote sus lecturas al UN pedido (historial de la venta);
      // sin él, la lista completa de siempre.
      const rows = await this.data.fetchQuoteBultoTiers(orderNumber);
      tiers = new Map((rows ?? []).map((r) => [String(r.id), r.quote_bulto ?? null]));
    } catch {
      tiers = new Map();
    }

    // El catálogo/restricciones solo se piden si hay alguna ficha Shalom
    // (Olva no tiene catálogo de categorías → cero llamadas de más al portal).
    const needsRoute = items.some((item) => item?.carrier === 'shalom');
    const { products, restrictions } = needsRoute
      ? await this.packageFit.snapshot()
      : { products: [] as any[], restrictions: null };
    return items.map((item) => {
      const quoteBulto = tiers.get(String(item?.id)) ?? null;
      const tierKey = normalizeShalomTierKey(quoteBulto);
      const box =
        resolveShalomPackageForTier(quoteBulto) ?? this.packageFit.defaultPackage();
      const base = {
        ...item,
        packageTier: this.packageFit.tierLabel(quoteBulto),
        boxFit: null as unknown,
      };
      if (item?.carrier !== 'shalom') return base;
      return {
        ...base,
        boxFit: computeShalomRouteBoxFit({
          products,
          restrictions,
          originAgencyId: Number(item?.originAgencyId) || this.settings.shalomOriginAgencyId(),
          destinationAgencyId: Number(item?.destinationAgencyId) || null,
          box,
          boxSource: tierKey ? 'quoted_tier' : 'default_package',
          tierKey,
          envProductId: this.settings.shalomProductId(),
        }),
      };
    });
  }
}
