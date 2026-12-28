import { Inject, Injectable } from '@nestjs/common';
import {
  SHALOM_PACKAGE,
  allowedCategoryIds,
  checkAgencyPackageRestriction,
  containsPackage,
  describeShape,
  parseShalomMeasurements,
  selectShalomProduct,
} from '../../../shared/adapters/shalom/shalom-shipping.adapter';
import {
  normalizeShalomTierKey,
  resolveShalomPackageForTier,
} from '../../../shared/adapters/shalom/shalom-package-tiers';
import { computeShalomRouteBoxFit } from '../domain/shalom-route-boxfit';
import { agencyEntryEvidence } from '../domain/shalom-agency-evidence';
import {
  SHALOM_CATALOG_PORT,
  ShalomCatalogPort,
} from './ports/courier-clients.port';
import {
  SHIPPING_SETTINGS_PORT,
  ShippingSettingsPort,
} from './ports/shipping-settings.port';

/**
 * T26 — Catálogo REAL de categorías Shalom + restricciones POR AGENCIA, con
 * la selección para el bulto del envío sobre una RUTA concreta
 * (`?origin=&destiny=`). El bulto sale de la TIER cotizada (`?bulto=caja_m`
 * / `?bulto=Caja M`; sin tier → la constante actual 25 × 8 × 30 cm/0.8 kg).
 * Evidencia operativa: límites de cada categoría en cm/kg, si contiene el
 * bulto, si las agencias la admiten, la categoría elegida (o el motivo
 * honesto por el que no la hay) y `boxFit`: la categoría MÁXIMA que la ruta
 * admite + el veredicto cuando el bulto NO es enviado por esa ruta (la
 * decisión es del equipo; FUSE jamás propone otra agencia ni courier).
 * Solo lectura; el catálogo y las agencias no contienen datos personales.
 */
@Injectable()
export class ShalomProductsUseCase {
  constructor(
    /** Catálogo de categorías + restricciones por agencia (solo lectura). */
    @Inject(SHALOM_CATALOG_PORT) private readonly shalomPort: ShalomCatalogPort,
    @Inject(SHIPPING_SETTINGS_PORT) private readonly settings: ShippingSettingsPort,
  ) {}

  async execute(
    origin?: string,
    destiny?: string,
    show?: string,
    bulto?: string,
  ): Promise<any> {
    const [catalog, restrictions] = await Promise.all([
      this.shalomPort.getProductCatalog(),
      this.shalomPort.getAgencyRestrictions(),
    ]);
    const products = catalog.products ?? [];

    const originId =
      Number(origin) > 0 ? Number(origin) : this.settings.shalomOriginAgencyId();
    const destinyId = Number(destiny) > 0 ? Number(destiny) : null;
    const route =
      restrictions && destinyId !== null
        ? allowedCategoryIds(restrictions, originId, destinyId)
        : null;

    // Bulto POR ENVÍO (T26): tier cotizada → su caja; sin tier → constante actual
    const tierKey = normalizeShalomTierKey(bulto);
    const tierBox = resolveShalomPackageForTier(bulto);
    const pkg = tierBox ?? SHALOM_PACKAGE;
    const agencyCheck =
      restrictions && destinyId !== null
        ? (product: { id: number }, limits: ReturnType<typeof parseShalomMeasurements>) => {
            const dimsM = limits
              ? { width: limits.widthCm / 100, height: limits.heightCm / 100, length: limits.lengthCm / 100 }
              : { width: pkg.width / 100, height: pkg.height / 100, length: pkg.length / 100 };
            const weightKg = limits ? limits.weightKg : pkg.weight;
            const from = checkAgencyPackageRestriction(restrictions, originId, 'origen', dimsM, weightKg);
            if (!from.ok) return from;
            return checkAgencyPackageRestriction(restrictions, destinyId, 'destino', dimsM, weightKg);
          }
        : undefined;

    const selection =
      products.length > 0
        ? selectShalomProduct(products, pkg, this.settings.shalomProductId(), {
            allowedIds: route?.ids ?? null,
            ...(agencyCheck ? { agencyCheck: (p, l) => agencyCheck(p as any, l) } : {}),
          })
        : {
            product: null as null,
            error: 'SHALOM_PRODUCTS_UNAVAILABLE: el catálogo no devolvió productos',
          };

    return {
      success: products.length > 0,
      ...(catalog.message ? { message: catalog.message } : {}),
      package: pkg,
      /** Tier cotizada de la que salió la caja (null → constante actual). */
      packageTier: tierKey ? `Caja ${tierKey.toUpperCase()}` : null,
      /** T26 — categoría máxima de la ruta + veredicto del bulto (equipo decide). */
      boxFit: computeShalomRouteBoxFit({
        products,
        restrictions,
        originAgencyId: originId,
        destinationAgencyId: destinyId,
        box: pkg,
        boxSource: tierBox ? 'quoted_tier' : 'default_package',
        tierKey,
        envProductId: this.settings.shalomProductId(),
      }),
      route: {
        origin: originId,
        destiny: destinyId,
        restrictionsFound: Boolean(restrictions),
        originAllowedIds: route?.originIds ?? null,
        destinationAllowedIds: route?.destinationIds ?? null,
        allowedIds: route?.ids ?? null,
        // Evidencia de la RUTA (solo datos de agencias del catálogo, sin
        // datos personales): qué ve el portal para estas dos agencias.
        originEntry: agencyEntryEvidence(restrictions, originId),
        destinationEntry: agencyEntryEvidence(restrictions, destinyId),
        // Claves del mapa de restricciones (ids de agencia del catálogo) +
        // forma de la primera entrada: diagnóstico sin datos personales.
        restrictionsKeys: restrictions ? Object.keys(restrictions).slice(0, 60) : null,
        restrictionsCount: restrictions ? Object.keys(restrictions).length : 0,
        restrictionsShape: restrictions
          ? describeShape(
              restrictions[Object.keys(restrictions)[0]] ??
                restrictions,
            )
          : null,
        // Evidencia opcional de agencias concretas (?show=405,417)
        showEntries: show
          ? String(show)
              .split(',')
              .map((value) => Number(value.trim()))
              .filter((value) => Number.isFinite(value))
              .map((value) => ({ agency: value, entry: agencyEntryEvidence(restrictions, value) }))
          : null,
        agenciesWithPackages: restrictions
          ? Object.keys(restrictions).filter((key) => {
              const p = restrictions[key]?.paquetes;
              return (
                (Array.isArray(p?.envia) && p.envia.length > 0) ||
                (Array.isArray(p?.recibe) && p.recibe.length > 0)
              );
            })
          : null,
      },
      products: products.map((p: any) => {
        const limits = parseShalomMeasurements(p.measurements);
        const id = Number(p.id);
        return {
          id,
          title: String(p.title || ''),
          content: p.content ? String(p.content) : undefined,
          measurements: p.measurements,
          limitsCmKg: limits,
          containsPackage: limits ? containsPackage(limits, pkg) : false,
          allowedByRoute: route ? route.ids.includes(id) : null,
          agencyVerdict: agencyCheck
            ? agencyCheck(p, limits)
            : null,
        };
      }),
      selection,
    };
  }
}
