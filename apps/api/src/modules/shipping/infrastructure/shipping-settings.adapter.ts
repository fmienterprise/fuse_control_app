import { Injectable } from '@nestjs/common';
import { resolveShalomOriginAgencyId } from './shipment-mapper.service';
import { ShippingSettingsPort } from '../application/ports/shipping-settings.port';

/**
 * Configuración de FUSE para envíos resuelta AQUÍ (G-07): la aplicación y
 * el dominio jamás leen `process.env` directamente.
 */
@Injectable()
export class ShippingSettingsAdapter implements ShippingSettingsPort {
  shalomProductId(): string | null {
    return process.env.SHALOM_PRODUCT_ID ?? null;
  }

  shalomOriginAgencyId(): number {
    return resolveShalomOriginAgencyId();
  }

  senderDocument(): string | null {
    return process.env.FUSE_SENDER_DOCUMENT ?? null;
  }

  senderPhone(): string | null {
    return process.env.FUSE_SENDER_PHONE ?? null;
  }

  shopifyConfigured(): boolean {
    return Boolean(
      process.env.SHOPIFY_SHOP_DOMAIN &&
        (process.env.SHOPIFY_ADMIN_TOKEN ||
          (process.env.SHOPIFY_CLIENT_ID && process.env.SHOPIFY_CLIENT_SECRET)),
    );
  }
}
