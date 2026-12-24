import { MatchStatus } from '@fuse/shared-types';
import { normalizeSku } from './sku-equivalence-resolver';

/** Subconjunto de fila que clasifica el reporte de homologación de SKUs. */
export interface ReportClassifiableRow {
  matchStatus?: string | null;
  shopifySku?: string | null;
  bsaleSku?: string | null;
}

/**
 * Homologación al 100 %: códigos normalizados iguales y estado de
 * emparejamiento aceptado (MATCH_CONFIRMADO o AUTO_SKU). REVIEW_REQUIRED
 * nunca cuenta como homologada aunque los códigos coincidan.
 */
export function isHomologated100(item: ReportClassifiableRow): boolean {
  const normShopify = normalizeSku(item.shopifySku);
  const normBsale = normalizeSku(item.bsaleSku);
  if (!normShopify || !normBsale || normShopify !== normBsale) {
    return false;
  }
  return (
    item.matchStatus === MatchStatus.MATCH_CONFIRMADO ||
    item.matchStatus === MatchStatus.AUTO_SKU
  );
}

/** Estado legible de una fila en el reporte CSV. */
export function formatReportStatus(item: ReportClassifiableRow): string {
  if (!normalizeSku(item.shopifySku)) {
    return 'Sin código en la web';
  }
  if (isHomologated100(item)) {
    return item.matchStatus === MatchStatus.MATCH_CONFIRMADO
      ? 'Homologada'
      : 'Emparejada por SKU';
  }
  return 'Por confirmar';
}
