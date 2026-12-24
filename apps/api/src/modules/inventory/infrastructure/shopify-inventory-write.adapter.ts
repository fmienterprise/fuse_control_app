import { Inject, Injectable, Optional } from '@nestjs/common';
import { IShopifyPort, SHOPIFY_PORT } from '../../../shared/ports/shopify.port';
import { HONEST_WRITES_DISABLED_MESSAGE } from '../application/inventory.constants';
import {
  ShopInventoryWritePort,
  ShopWriteResult,
} from '../application/inventory.ports';

/**
 * Adaptador del puerto de escritura de disponibilidad en la tienda (G-04:
 * la lógica de "¿se puede escribir en Shopify?" vive en infraestructura para
 * que la aplicación no lea variables de entorno, G-07). Una variable ausente
 * o desconocida NUNCA habilita escrituras.
 */
@Injectable()
export class ShopifyInventoryWriteAdapter implements ShopInventoryWritePort {
  constructor(
    @Optional()
    @Inject(SHOPIFY_PORT)
    private readonly shopifyPort?: IShopifyPort,
  ) {}

  async trySetQuantity(
    inventoryItemId: string | null,
    quantity: number,
  ): Promise<ShopWriteResult> {
    const writesEnabled = process.env.SHOPIFY_INVENTORY_WRITES_ENABLED === 'true';
    if (!writesEnabled) {
      return {
        appliedToShop: false,
        reason: HONEST_WRITES_DISABLED_MESSAGE,
      };
    }

    if (!this.shopifyPort || typeof this.shopifyPort.setInventoryQuantities !== 'function') {
      return {
        appliedToShop: false,
        reason: HONEST_WRITES_DISABLED_MESSAGE,
      };
    }

    const cleanItemId = String(inventoryItemId ?? '').trim();
    if (!cleanItemId) {
      return {
        appliedToShop: false,
        reason:
          'MAPPING_WITHOUT_INVENTORY_ITEM_ID: el mapeo no tiene shopifyInventoryItemId para escribir en Shopify',
      };
    }

    try {
      const result = await this.shopifyPort.setInventoryQuantities([
        {
          inventoryItemId: cleanItemId,
          quantity,
        },
      ]);
      const applied =
        result !== undefined && result !== null
          ? result.success !== false && (result.updatedCount ?? 1) > 0
          : true;
      return {
        appliedToShop: applied,
        ...(!applied ? { reason: HONEST_WRITES_DISABLED_MESSAGE } : {}),
      };
    } catch {
      return {
        appliedToShop: false,
        reason: HONEST_WRITES_DISABLED_MESSAGE,
      };
    }
  }
}
