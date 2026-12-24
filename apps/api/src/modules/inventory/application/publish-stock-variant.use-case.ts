import { AuthUser } from '@fuse/shared-types';
import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { EffectiveStockPolicy } from '../domain/effective-stock-policy';
import { HONEST_WRITES_DISABLED_MESSAGE } from './inventory.constants';
import {
  INVENTORY_MAPPING_READ_PORT,
  INVENTORY_SNAPSHOT_WRITE_PORT,
  InventoryMappingReadPort,
  InventorySnapshotWritePort,
  SHOP_INVENTORY_WRITE_PORT,
  ShopInventoryWritePort,
  STOCK_AUDIT_PORT,
  StockAuditPort,
} from './inventory.ports';
import {
  buildMutationActor,
  resolveMutationTarget,
  resolveTargetFields,
} from './stock-mutation-context';

export interface PublishInventoryVariantInput {
  sku?: string;
  variantId?: string;
  sizeLabel?: string;
  action?: 'publish' | 'unpublish' | string;
}

export interface InventoryPublishResponse {
  ok: boolean;
  persisted: boolean;
  appliedToShop: boolean;
  action: 'publish' | 'unpublish';
  sku: string | null;
  variantId: string;
  bsaleVariantId: number | null;
  sizeLabel: string | null;
  previousQuantity: number;
  targetQuantity: number;
  by: string;
  when: string;
  reason: string;
  message: string;
}

/**
 * G-04 — Caso de uso de `POST inventory/publish`: valida la acción y el
 * identificador con los mensajes exactos del contrato, calcula el objetivo
 * publicable con EffectiveStockPolicy (o el tope manual para variantes de
 * servicio 453/454), persiste el registro en FUSE, escribe honestamente en
 * la tienda y audita STOCK_PUBLISHED / STOCK_UNPUBLISHED.
 */
@Injectable()
export class PublishStockVariantUseCase {
  constructor(
    @Inject(INVENTORY_MAPPING_READ_PORT)
    private readonly mappings: InventoryMappingReadPort,
    @Inject(INVENTORY_SNAPSHOT_WRITE_PORT)
    private readonly snapshotWrites: InventorySnapshotWritePort,
    @Inject(SHOP_INVENTORY_WRITE_PORT)
    private readonly shopWrites: ShopInventoryWritePort,
    @Inject(STOCK_AUDIT_PORT)
    private readonly audit: StockAuditPort,
    private readonly effectiveStockPolicy: EffectiveStockPolicy,
  ) {}

  async execute(
    body: PublishInventoryVariantInput,
    user?: AuthUser,
  ): Promise<InventoryPublishResponse> {
    const rawAction = String(body?.action ?? '').trim().toLowerCase();
    if (rawAction !== 'publish' && rawAction !== 'unpublish') {
      throw new BadRequestException(
        "INVALID_ACTION: action es obligatorio y debe ser 'publish' o 'unpublish'.",
      );
    }
    const action = rawAction as 'publish' | 'unpublish';

    const trimmedSku = String(body?.sku ?? '').trim();
    const trimmedVariantId = String(body?.variantId ?? '').trim();
    const trimmedSizeLabel = String(body?.sizeLabel ?? '').trim();

    if (!trimmedSku && !trimmedVariantId) {
      throw new BadRequestException(
        'MISSING_IDENTIFIER: debe indicar sku o variantId para publicar o despublicar.',
      );
    }

    const matched = await resolveMutationTarget(this.mappings, {
      sku: trimmedSku,
      variantId: trimmedVariantId,
      sizeLabel: trimmedSizeLabel,
    });
    const { resolvedVariantId, resolvedSku, resolvedBsaleVariantId, resolvedSizeLabel } =
      resolveTargetFields(matched, trimmedSku, trimmedSizeLabel);

    const previousPublished =
      typeof matched.snapshot?.shopifyPublishedQty === 'number'
        ? matched.snapshot.shopifyPublishedQty
        : 0;

    let targetQuantity = 0;
    if (action === 'publish') {
      const basePhysical =
        typeof matched.snapshot?.bsaleOfficeAvailable === 'number'
          ? matched.snapshot.bsaleOfficeAvailable
          : typeof matched.snapshot?.effectiveTargetQty === 'number'
            ? matched.snapshot.effectiveTargetQty
            : 0;
      const reservedPending =
        typeof matched.snapshot?.reservedUnfulfilledQty === 'number'
          ? matched.snapshot.reservedUnfulfilledQty
          : 0;

      if (
        resolvedBsaleVariantId !== null &&
        resolvedBsaleVariantId !== 453 &&
        resolvedBsaleVariantId !== 454
      ) {
        const policyResult = this.effectiveStockPolicy.calculate({
          shopifyVariantId: resolvedVariantId,
          bsaleVariantId: resolvedBsaleVariantId,
          bsaleOfficeAvailable: basePhysical,
          unfulfilledPaidOrdersQty: reservedPending,
          sharedGroup: matched.sharedGroup
            ? {
                groupId: matched.sharedGroup.id,
                totalPhysicalAvailable: basePhysical,
                totalSharedMembers: matched.sharedGroup.memberCount ?? 1,
                allocatedCap: 1,
              }
            : undefined,
        });
        targetQuantity = policyResult.targetShopifyStock;
      } else {
        targetQuantity = Math.min(Math.max(0, basePhysical - reservedPending), 3);
      }
    }

    const { actorName, actorRole, whenDate, whenIso } = buildMutationActor(user);

    await this.snapshotWrites.ensureFuseColumns();
    await this.snapshotWrites.recordPublish({
      shopifyVariantId: resolvedVariantId,
      action,
      targetQuantity,
      by: actorName,
      at: whenDate,
    });

    const shopAttempt = await this.shopWrites.trySetQuantity(
      matched.shopifyInventoryItemId ?? null,
      targetQuantity,
    );
    const appliedToShop = shopAttempt.appliedToShop;

    const actionCode = action === 'publish' ? 'STOCK_PUBLISHED' : 'STOCK_UNPUBLISHED';
    const message = appliedToShop
      ? action === 'publish'
        ? `Disponibilidad publicada en la tienda web (${targetQuantity} uds) y registrada en FUSE.`
        : 'Variante despublicada en la tienda web (0 uds) y registrada en FUSE.'
      : HONEST_WRITES_DISABLED_MESSAGE;
    const reason = appliedToShop ? actionCode : shopAttempt.reason || HONEST_WRITES_DISABLED_MESSAGE;

    await this.audit.write({
      userId: user?.id ?? null,
      actorRole,
      actionCode,
      targetRef: resolvedVariantId,
      payloadDiff: {
        sku: resolvedSku,
        variantId: resolvedVariantId,
        shopifyVariantId: resolvedVariantId,
        bsaleVariantId: resolvedBsaleVariantId,
        sizeLabel: resolvedSizeLabel,
        action,
        oldQuantity: previousPublished,
        newQuantity: targetQuantity,
        targetQuantity,
        by: actorName,
        when: whenIso,
        appliedToShop,
        ...(shopAttempt.reason ? { shopWriteReason: shopAttempt.reason } : {}),
      },
    });

    return {
      ok: true,
      persisted: true,
      appliedToShop,
      action,
      sku: resolvedSku,
      variantId: resolvedVariantId,
      bsaleVariantId: resolvedBsaleVariantId,
      sizeLabel: resolvedSizeLabel,
      previousQuantity: previousPublished,
      targetQuantity,
      by: actorName,
      when: whenIso,
      reason,
      message,
    };
  }
}
