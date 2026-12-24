import { AuthUser } from '@fuse/shared-types';
import { BadRequestException, Inject, Injectable } from '@nestjs/common';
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

export interface CreateInventoryAdjustmentInput {
  sku?: string;
  variantId?: string;
  sizeLabel?: string;
  newQuantity?: number;
  reason?: string;
}

export interface InventoryAdjustmentResponse {
  ok: boolean;
  persisted: boolean;
  appliedToShop: boolean;
  sku: string | null;
  variantId: string;
  bsaleVariantId: number | null;
  sizeLabel: string | null;
  previousQuantity: number;
  newQuantity: number;
  shopQuantity: number;
  reason: string;
  adjustmentReason: string;
  by: string;
  when: string;
  message: string;
}

/**
 * G-04 — Caso de uso de `POST inventory/adjustments`: valida el motivo, la
 * cantidad y el identificador con los mensajes exactos del contrato, resuelve
 * la variante, persiste el ajuste en FUSE, intenta la escritura honesta en la
 * tienda y audita STOCK_ADJUSTED.
 */
@Injectable()
export class CreateStockAdjustmentUseCase {
  constructor(
    @Inject(INVENTORY_MAPPING_READ_PORT)
    private readonly mappings: InventoryMappingReadPort,
    @Inject(INVENTORY_SNAPSHOT_WRITE_PORT)
    private readonly snapshotWrites: InventorySnapshotWritePort,
    @Inject(SHOP_INVENTORY_WRITE_PORT)
    private readonly shopWrites: ShopInventoryWritePort,
    @Inject(STOCK_AUDIT_PORT)
    private readonly audit: StockAuditPort,
  ) {}

  async execute(
    body: CreateInventoryAdjustmentInput,
    user?: AuthUser,
  ): Promise<InventoryAdjustmentResponse> {
    const trimmedReason = String(body?.reason ?? '').trim();
    if (!trimmedReason) {
      throw new BadRequestException(
        'MISSING_REASON: el motivo del ajuste (reason) es obligatorio para registrar un ajuste de existencias.',
      );
    }

    const rawQty = body?.newQuantity;
    if (
      rawQty === undefined ||
      rawQty === null ||
      (typeof rawQty === 'string' && String(rawQty).trim() === '')
    ) {
      throw new BadRequestException(
        'INVALID_QUANTITY: newQuantity es obligatorio y debe ser un entero mayor o igual a 0.',
      );
    }
    const parsedQty = Number(rawQty);
    if (!Number.isFinite(parsedQty) || parsedQty < 0 || !Number.isInteger(parsedQty)) {
      throw new BadRequestException(
        'INVALID_QUANTITY: newQuantity debe ser un número entero mayor o igual a 0.',
      );
    }

    const trimmedSku = String(body?.sku ?? '').trim();
    const trimmedVariantId = String(body?.variantId ?? '').trim();
    const trimmedSizeLabel = String(body?.sizeLabel ?? '').trim();

    if (!trimmedSku && !trimmedVariantId) {
      throw new BadRequestException(
        'MISSING_IDENTIFIER: debe indicar sku o variantId para registrar el ajuste.',
      );
    }

    const matched = await resolveMutationTarget(this.mappings, {
      sku: trimmedSku,
      variantId: trimmedVariantId,
      sizeLabel: trimmedSizeLabel,
    });
    const { resolvedVariantId, resolvedSku, resolvedBsaleVariantId, resolvedSizeLabel } =
      resolveTargetFields(matched, trimmedSku, trimmedSizeLabel);

    const oldQuantity =
      typeof matched.snapshot?.bsaleOfficeAvailable === 'number'
        ? matched.snapshot.bsaleOfficeAvailable
        : 0;
    const { actorName, actorRole, whenDate, whenIso } = buildMutationActor(user);

    await this.snapshotWrites.ensureFuseColumns();
    await this.snapshotWrites.recordAdjustment({
      shopifyVariantId: resolvedVariantId,
      quantity: parsedQty,
      previousQuantity: oldQuantity,
      reason: trimmedReason,
      by: actorName,
      at: whenDate,
    });

    const shopAttempt = await this.shopWrites.trySetQuantity(
      matched.shopifyInventoryItemId ?? null,
      parsedQty,
    );
    const appliedToShop = shopAttempt.appliedToShop;

    const message = appliedToShop
      ? `Ajuste registrado en FUSE (${parsedQty} uds) y disponibilidad actualizada en la tienda.`
      : HONEST_WRITES_DISABLED_MESSAGE;
    const reason = appliedToShop ? trimmedReason : shopAttempt.reason || HONEST_WRITES_DISABLED_MESSAGE;

    await this.audit.write({
      userId: user?.id ?? null,
      actorRole,
      actionCode: 'STOCK_ADJUSTED',
      targetRef: resolvedVariantId,
      payloadDiff: {
        sku: resolvedSku,
        variantId: resolvedVariantId,
        shopifyVariantId: resolvedVariantId,
        bsaleVariantId: resolvedBsaleVariantId,
        sizeLabel: resolvedSizeLabel,
        oldQuantity,
        newQuantity: parsedQty,
        previousQuantity: oldQuantity,
        reason: trimmedReason,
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
      sku: resolvedSku,
      variantId: resolvedVariantId,
      bsaleVariantId: resolvedBsaleVariantId,
      sizeLabel: resolvedSizeLabel,
      previousQuantity: oldQuantity,
      newQuantity: parsedQty,
      shopQuantity: parsedQty,
      reason,
      adjustmentReason: trimmedReason,
      by: actorName,
      when: whenIso,
      message,
    };
  }
}
