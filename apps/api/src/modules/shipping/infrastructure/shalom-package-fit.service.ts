import { Inject, Injectable, Logger } from '@nestjs/common';
import { SHIPPING_PORT } from '../../../shared/ports/shipping.port';
import {
  SHALOM_PACKAGE,
  ShalomPackage,
} from '../../../shared/adapters/shalom/shalom-shipping.adapter';
import {
  ShalomTierKey,
  shalomTierLabel,
} from '../../../shared/adapters/shalom/shalom-package-tiers';
import {
  ShalomBoxSource,
  ShalomRouteBoxFitDto,
  ShalomRouteBoxFitInput,
  computeShalomRouteBoxFit as computeShalomRouteBoxFitCore,
} from '../domain/shalom-route-boxfit';

export type {
  ShalomBoxSource,
  ShalomRouteCategoryRef,
  ShalomRouteBoxFitDto,
  ShalomRouteBoxFitInput,
} from '../domain/shalom-route-boxfit';

/**
 * Subconjunto del adaptador Shalom que usa el diagnóstico de ruta (T26):
 * MISMA forma inyectada que `ShalomCatalogReadPort` del controlador (se
 * declara local para no crear dependencias circulares con el controlador).
 */
export interface ShalomCatalogSourcePort {
  getProductCatalog(): Promise<{ success: boolean; products: any[]; message?: string }>;
  getAgencyRestrictions(): Promise<Record<string, any> | null>;
}

/**
 * Wrapper de infraestructura de la regla pura del dominio
 * (`../domain/shalom-route-boxfit`): resuelve aquí la configuración real de
 * FUSE (`SHALOM_PRODUCT_ID`) — el dominio jamás lee variables de entorno.
 */
export function computeShalomRouteBoxFit(
  input: ShalomRouteBoxFitInput,
): ShalomRouteBoxFitDto {
  return computeShalomRouteBoxFitCore({
    ...input,
    envProductId: input.envProductId ?? process.env.SHALOM_PRODUCT_ID ?? null,
  });
}

/**
 * Catálogo vivo + restricciones del portal con caché corta (60 s): el
 * listado de envíOS decora cada ficha con la advertencia de ruta sin
 * martillear el portal en cada refresco. Cualquier fallo → datos vacíos
 * (los DTO quedan con `sendable:null` + `reason`, nunca con un juicio sin
 * datos).
 */
@Injectable()
export class ShalomPackageFitService {
  private readonly logger = new Logger(ShalomPackageFitService.name);
  private static readonly TTL_MS = 60_000;
  private cache: { at: number; products: any[]; restrictions: Record<string, any> | null } | null = null;

  constructor(@Inject(SHIPPING_PORT) private readonly port: ShalomCatalogSourcePort) {}

  async snapshot(): Promise<{ products: any[]; restrictions: Record<string, any> | null }> {
    const now = Date.now();
    if (this.cache && now - this.cache.at < ShalomPackageFitService.TTL_MS) {
      return { products: this.cache.products, restrictions: this.cache.restrictions };
    }

    let products: any[] = [];
    let restrictions: Record<string, any> | null = null;
    try {
      products = (await this.port.getProductCatalog())?.products ?? [];
    } catch (err: any) {
      this.logger.warn(`[BOX FIT] Catálogo no disponible: ${err.message}`);
      products = [];
    }
    try {
      restrictions = await this.port.getAgencyRestrictions();
    } catch (err: any) {
      this.logger.warn(`[BOX FIT] Restricciones no disponibles: ${err.message}`);
      restrictions = null;
    }
    this.cache = { at: now, products, restrictions };
    return { products, restrictions };
  }

  /** Decoración de una ruta concreta (mismas reglas puras del dominio). */
  async fitForRoute(params: {
    box: ShalomPackage;
    boxSource: ShalomBoxSource;
    tierKey?: ShalomTierKey | null;
    originAgencyId: number;
    destinationAgencyId: number | null;
  }): Promise<ShalomRouteBoxFitDto> {
    const { products, restrictions } = await this.snapshot();
    return computeShalomRouteBoxFit({ ...params, products, restrictions });
  }

  /** Etiqueta de la tier cotizada (para el DTO del envío). */
  tierLabel(quoteBulto?: string | null): string | null {
    return shalomTierLabel(quoteBulto);
  }

  /** Bulto por defecto (constante actual) para llamadas sin tier. */
  defaultPackage(): ShalomPackage {
    return { ...SHALOM_PACKAGE };
  }

  /** Regla pura T26 (dominio) expuesta como servicio para la capa de aplicación. */
  computeRouteBoxFit(input: ShalomRouteBoxFitInput): ShalomRouteBoxFitDto {
    return computeShalomRouteBoxFit(input);
  }
}
