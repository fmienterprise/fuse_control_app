import { AuthUser } from '@fuse/shared-types';
import { NotFoundException } from '@nestjs/common';
import { selectResolutionMapping } from '../domain/variant-selection';
import { parseBsaleInt4Id } from '../domain/variant-identifier';
import {
  InventoryMappingReadPort,
  VariantMappingDetailRow,
} from './inventory.ports';

export interface ResolvedMutationTarget {
  matched: VariantMappingDetailRow;
  resolvedVariantId: string;
  resolvedSku: string | null;
  resolvedBsaleVariantId: number | null;
  resolvedSizeLabel: string | null;
}

/**
 * Resuelve la variante homologada para una acción de stock (compartido por
 * ajustar y publicar): parsea el id BSale, consulta el puerto con el mismo
 * where del controlador original y aplica la cascada de selección del
 * dominio; sin candidatos lanza VARIANT_NOT_FOUND con el mensaje exacto.
 */
export async function resolveMutationTarget(
  mappings: InventoryMappingReadPort,
  params: { sku: string; variantId: string; sizeLabel: string },
): Promise<VariantMappingDetailRow> {
  const numericVariantId = parseBsaleInt4Id(params.variantId);

  const candidates = await mappings.findForResolution({
    sku: params.sku,
    variantId: params.variantId,
    numericVariantId,
  });

  const selected = selectResolutionMapping(candidates, { ...params, numericVariantId });
  if (!selected) {
    throw new NotFoundException(
      'VARIANT_NOT_FOUND: no se encontró la variante homologada en FUSE para aplicar la acción.',
    );
  }
  return selected;
}

/** Extrae los campos resueltos que viajan en la respuesta y la auditoría. */
export function resolveTargetFields(
  matched: VariantMappingDetailRow,
  trimmedSku: string,
  trimmedSizeLabel: string,
): ResolvedMutationTarget {
  const resolvedVariantId = matched.shopifyVariantId;
  const resolvedSku = matched.bsaleSku || matched.shopifySku || (trimmedSku || null);
  const resolvedBsaleVariantId =
    matched.bsaleVariantId !== undefined && matched.bsaleVariantId !== null
      ? Number(matched.bsaleVariantId)
      : null;
  const resolvedSizeLabel = matched.size || (trimmedSizeLabel || null);

  return {
    matched,
    resolvedVariantId,
    resolvedSku,
    resolvedBsaleVariantId,
    resolvedSizeLabel,
  };
}

export interface MutationActor {
  actorName: string;
  actorRole: string;
  whenDate: Date;
  whenIso: string;
}

/** Actor y momento de una acción de stock, con los defaults del contrato. */
export function buildMutationActor(user?: AuthUser): MutationActor {
  const actorName = String(user?.fullName || user?.email || user?.role || 'Sistema');
  const actorRole = String(user?.role || 'Sistema');
  const whenDate = new Date();
  return { actorName, actorRole, whenDate, whenIso: whenDate.toISOString() };
}
