import { normalizeSku } from '../../../shared/utils/sku';
import { cleanShopifyVariantId } from './variant-identifier';

/** Forma mínima que las políticas de selección necesitan de una fila de mapeo. */
export interface SelectableMapping {
  bsaleSku?: string | null;
  shopifySku?: string | null;
  shopifyVariantId: string;
  bsaleVariantId: number;
  size?: string | null;
}

/** Identificador crudo ya recortado por el caso de uso + id BSale parseado. */
export interface VariantIdentifierCriteria {
  sku: string;
  variantId: string;
  numericVariantId: number | null;
}

export interface ResolutionCriteria extends VariantIdentifierCriteria {
  sizeLabel: string;
}

/**
 * Primer candidato que coincide con el SKU normalizado (mayúsculas/guiones
 * ignorados) o con el id de variante (crudo, limpio o bsaleVariantId numérico)
 * — selección de `GET inventory/history`.
 */
export function findHistoryMapping<T extends SelectableMapping>(
  candidates: T[],
  criteria: VariantIdentifierCriteria,
): T | undefined {
  const { sku, variantId, numericVariantId } = criteria;
  const targetSkuNorm = normalizeSku(sku);
  const cleanTargetVarId = cleanShopifyVariantId(variantId);

  return candidates.find((m) => {
    if (targetSkuNorm) {
      if (
        normalizeSku(m.bsaleSku) === targetSkuNorm ||
        normalizeSku(m.shopifySku) === targetSkuNorm
      ) {
        return true;
      }
    }
    if (variantId) {
      if (
        cleanShopifyVariantId(m.shopifyVariantId) === cleanTargetVarId ||
        m.shopifyVariantId === variantId ||
        (numericVariantId !== null && Number(m.bsaleVariantId) === numericVariantId)
      ) {
        return true;
      }
    }
    return false;
  });
}

/**
 * Cascada de selección de variante para ajustar/publicar (misma prioridad
 * que el controlador original): identificador+talla exacta → identificador
 * exacto → prefijo de SKU con talla → solo talla → primer candidato.
 * Devuelve `undefined` sin candidatos; el caso de uso lanza VARIANT_NOT_FOUND.
 */
export function selectResolutionMapping<T extends SelectableMapping>(
  candidates: T[],
  criteria: ResolutionCriteria,
): T | undefined {
  const { sku, variantId, sizeLabel, numericVariantId } = criteria;
  const targetSkuNorm = normalizeSku(sku);
  const cleanTargetVarId = cleanShopifyVariantId(variantId);
  const targetSizeNorm = normalizeSku(sizeLabel);

  const matchesIdentifier = (m: T): boolean => {
    if (variantId) {
      if (
        cleanShopifyVariantId(m.shopifyVariantId) === cleanTargetVarId ||
        m.shopifyVariantId === variantId ||
        (numericVariantId !== null && Number(m.bsaleVariantId) === numericVariantId)
      ) {
        return true;
      }
    }
    if (targetSkuNorm) {
      if (normalizeSku(m.bsaleSku) === targetSkuNorm || normalizeSku(m.shopifySku) === targetSkuNorm) {
        return true;
      }
    }
    return false;
  };

  const matchesSize = (m: T): boolean =>
    !targetSizeNorm || normalizeSku(m.size) === targetSizeNorm;

  const exactWithSize = candidates.find((m) => matchesIdentifier(m) && matchesSize(m));
  if (exactWithSize) return exactWithSize;

  const exactIdentifier = candidates.find((m) => matchesIdentifier(m));
  if (exactIdentifier) return exactIdentifier;

  if (targetSkuNorm && targetSizeNorm) {
    const prefixWithSize = candidates.find(
      (m) =>
        matchesSize(m) &&
        (normalizeSku(m.bsaleSku).startsWith(targetSkuNorm) ||
          normalizeSku(m.shopifySku).startsWith(targetSkuNorm)),
    );
    if (prefixWithSize) return prefixWithSize;
  }

  if (targetSizeNorm && candidates.length > 0) {
    const bySize = candidates.find((m) => matchesSize(m));
    if (bySize) return bySize;
  }

  if (candidates.length > 0) {
    return candidates[0];
  }

  return undefined;
}
