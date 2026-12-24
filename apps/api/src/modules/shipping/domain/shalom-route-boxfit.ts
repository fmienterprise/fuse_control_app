import {
  SHALOM_PACKAGE,
  ShalomCatalogProduct,
  ShalomCategoryLimits,
  ShalomPackage,
  ShalomSelectionContext,
  allowedCategoryIds,
  checkAgencyPackageRestriction,
  formatLimits,
  parseShalomMeasurements,
  selectShalomProduct,
} from '../../../shared/adapters/shalom/shalom-shipping.adapter';
import {
  ShalomTierKey,
  shalomCategoryLabel,
} from '../../../shared/adapters/shalom/shalom-package-tiers';

export type ShalomBoxSource = 'quoted_tier' | 'default_package';

/** Referencia de una categoría del catálogo para el equipo. */
export interface ShalomRouteCategoryRef {
  id: number;
  title: string;
  /** Etiqueta con la que el equipo cotiza («Caja Paquete M» → «Caja M»). */
  label: string;
  limitsCmKg: ShalomCategoryLimits;
}

/**
 * Advertencia AL EQUIPO antes de emitir (T26) — DTO que viaja en la
 * cotización (`GET /shipping/couriers/shalom-products`) y en el listado de
 * envíos (`GET /shipping/shipments`):
 *
 *  · `maxCategoryOnRoute` + `message` → «La ruta admite hasta Caja M (24×30×20 cm / 5 kg)»;
 *  · `sendable:false` + `verdict` → el bulto NO es enviabile por ESTA ruta y
 *    la decisión (otra sucursal / otra courier / registro manual) es del
 *    EQUIPO: FUSE jamás propone ni aplica otra agencia ni otra courier.
 *
 * `sendable:null` = sin datos reales (catálogo/ruta/destino): nunca se juzga
 * con datos inventados. El guard de emisión (400 SHALOM_CATEGORY_NOT_ALLOWED
 * / SHALOM_PACKAGE_EXCEEDS_CATALOG) sigue siendo la última línea.
 */
export interface ShalomRouteBoxFitDto {
  box: {
    width: number;
    height: number;
    length: number;
    weight: number;
    source: ShalomBoxSource;
    tier: string | null;
  };
  route: { origin: number; destiny: number | null; known: boolean };
  maxCategoryOnRoute: ShalomRouteCategoryRef | null;
  selectedCategory: (Omit<ShalomRouteCategoryRef, 'limitsCmKg'> & {
    limitsCmKg: ShalomCategoryLimits | null;
  }) | null;
  sendable: boolean | null;
  /** Ej.: «La ruta admite hasta Caja M (24×30×20 cm / 5 kg)». */
  message: string | null;
  /** Solo cuando NO es enviabile: la decisión queda en el equipo. */
  verdict: string | null;
  /** Solo cuando `sendable` es null: por qué no hay datos. */
  reason: string | null;
}

export interface ShalomRouteBoxFitInput {
  products: unknown[];
  restrictions: Record<string, any> | null;
  originAgencyId: number;
  destinationAgencyId: number | null;
  box: ShalomPackage;
  boxSource: ShalomBoxSource;
  tierKey?: ShalomTierKey | null;
  envProductId?: string | null;
}

const volumeOf = (l: ShalomCategoryLimits): number => l.widthCm * l.heightCm * l.lengthCm;

/** Réplica del `agencyCheck` de la selección (mismas comparaciones que el portal). */
function buildAgencyCheck(
  restrictions: Record<string, any> | null,
  originAgencyId: number,
  destinationAgencyId: number | null,
  box: ShalomPackage,
):
  | ((product: ShalomCatalogProduct, limits: ShalomCategoryLimits | null) => { ok: boolean; reason?: string })
  | undefined {
  if (!restrictions || destinationAgencyId === null) return undefined;
  return (product, limits) => {
    const dimsM = limits
      ? { width: limits.widthCm / 100, height: limits.heightCm / 100, length: limits.lengthCm / 100 }
      : { width: box.width / 100, height: box.height / 100, length: box.length / 100 };
    const weightKg = limits ? limits.weightKg : box.weight;
    const from = checkAgencyPackageRestriction(restrictions, originAgencyId, 'origen', dimsM, weightKg);
    if (!from.ok) return from;
    return checkAgencyPackageRestriction(restrictions, destinationAgencyId, 'destino', dimsM, weightKg);
  };
}

/**
 * Evalúa la caja RESUELTA contra la RUTA real (catálogo vivo + restricciones
 * de las agencias de origen/destino). Función pura: la misma respuesta llega
 * a la cotización y al listado; sin datos → `sendable:null` + `reason`.
 *
 * La configuración (p. ej. SHALOM_PRODUCT_ID) NO se lee aquí: la resuelve la
 * capa de infraestructura y se inyecta en `envProductId`.
 */
export function computeShalomRouteBoxFit(
  input: ShalomRouteBoxFitInput,
): ShalomRouteBoxFitDto {
  const tier = input.tierKey ?? null;
  const fit: ShalomRouteBoxFitDto = {
    box: {
      width: input.box.width,
      height: input.box.height,
      length: input.box.length,
      weight: input.box.weight,
      source: input.boxSource,
      tier: tier ? `Caja ${tier.toUpperCase()}` : null,
    },
    route: { origin: input.originAgencyId, destiny: input.destinationAgencyId, known: false },
    maxCategoryOnRoute: null,
    selectedCategory: null,
    sendable: null,
    message: null,
    verdict: null,
    reason: null,
  };

  const usable = (Array.isArray(input.products) ? input.products : [])
    .filter(
      (p) =>
        p &&
        Number((p as ShalomCatalogProduct).id) > 0 &&
        (p as ShalomCatalogProduct).measurements &&
        !/otra medida/i.test(String((p as ShalomCatalogProduct).title || '')),
    )
    .map((raw) => ({ raw: raw as ShalomCatalogProduct, limits: parseShalomMeasurements((raw as ShalomCatalogProduct).measurements) }));

  if (usable.length === 0) {
    fit.reason = 'sin_catalogo';
    return fit;
  }
  if (
    input.destinationAgencyId === null ||
    !Number.isFinite(Number(input.destinationAgencyId)) ||
    Number(input.destinationAgencyId) <= 0
  ) {
    fit.reason = 'sin_destino_resuelto';
    return fit;
  }
  const route = input.restrictions
    ? allowedCategoryIds(input.restrictions, input.originAgencyId, Number(input.destinationAgencyId))
    : null;
  if (!route) {
    fit.reason = 'sin_datos_de_ruta';
    return fit;
  }
  fit.route.known = true;

  const agencyCheck = buildAgencyCheck(
    input.restrictions,
    input.originAgencyId,
    Number(input.destinationAgencyId),
    input.box,
  );
  const isAllowed = (id: number): boolean => route.ids.includes(id);

  // Categoría MÁXIMA que esta ruta admite (volumen ↓ desempate por peso/id).
  const maxCandidate = usable
    .filter((u) => u.limits !== null && isAllowed(Number(u.raw.id)))
    .map((u) => ({ ...u, verdict: agencyCheck?.(u.raw, u.limits) }))
    .filter((u) => !u.verdict || u.verdict.ok)
    .sort(
      (a, b) =>
        volumeOf(b.limits!) - volumeOf(a.limits!) ||
        b.limits!.weightKg - a.limits!.weightKg ||
        Number(a.raw.id) - Number(b.raw.id),
    )[0];

  fit.maxCategoryOnRoute = maxCandidate
    ? {
        id: Number(maxCandidate.raw.id),
        title: String(maxCandidate.raw.title || ''),
        label: shalomCategoryLabel(maxCandidate.raw.title),
        limitsCmKg: maxCandidate.limits!,
      }
    : null;
  fit.message = fit.maxCategoryOnRoute
    ? `La ruta admite hasta ${fit.maxCategoryOnRoute.label} (${formatLimits(fit.maxCategoryOnRoute.limitsCmKg)})`
    : 'Esta ruta no admite NINGUNA categoría de caja del catálogo Shalom';

  const context: ShalomSelectionContext = {
    allowedIds: route.ids,
    ...(agencyCheck ? { agencyCheck } : {}),
  };
  const selection = selectShalomProduct(
    input.products,
    input.box,
    input.envProductId ?? null,
    context,
  );

  if ('error' in selection) {
    fit.sendable = false;
    fit.verdict =
      `Tu bulto de ${input.box.width} × ${input.box.height} × ${input.box.length} cm ` +
      'no cabe en ninguna categoría que admita esta ruta: decide con tu equipo — ' +
      'otra sucursal, otra courier o registra la guía manualmente';
    return fit;
  }

  fit.sendable = true;
  fit.selectedCategory = {
    id: Number(selection.product.id),
    title: String(selection.product.title || ''),
    label: shalomCategoryLabel(selection.product.title),
    limitsCmKg: selection.limits,
  };
  return fit;
}
