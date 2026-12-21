export interface ExtractedVariant {
  shopifyProductId: string;
  productTitle: string;
  shopifyVariantId: string;
  size: string;
  shopifySku: string | null;
  inventoryItemId: string;
}

export interface ExtractedOrderLineItem {
  shopifyVariantId: string;
  quantity: number;
  unitPricePen: string;
  discountPen: string;
}

export interface ExtractedOrder {
  shopifyOrderId: string;
  orderNumber: string;
  createdAt: string;
  financialStatus: string;
  totalPricePen: string;
  customerDniRuc: string;
  customerName: string;
  shippingTitle: string;
  shippingPricePen: string;
  /** T23: Datos de contacto y dirección del cliente para persistir en BD. */
  customerPhone?: string | null;
  customerAddress?: string | null;
  customerDistrict?: string | null;
  customerProvince?: string | null;
  lineItems: ExtractedOrderLineItem[];
}

import { validateCustomerDocument } from '@fuse/shared-types';

function cleanGid(gid: string | null | undefined): string {
  if (!gid) return '';
  const parts = String(gid).split('/');
  return parts[parts.length - 1];
}

function extractDniRuc(company: string | null | undefined): string {
  const checked = validateCustomerDocument(company);
  return checked.valid ? checked.documentNumber : '';
}

/**
 * Extractor de Catálogo de Productos y Variantes de Shopify GraphQL
 */
export class ShopifyCatalogExtractor {
  public extractVariants(gqlResponse: any): ExtractedVariant[] {
    const nodes = gqlResponse?.products?.nodes || [];
    const results: ExtractedVariant[] = [];

    for (const prod of nodes) {
      const shopifyProductId = cleanGid(prod.id);
      const productTitle = prod.title || '';
      const variants = prod.variants?.nodes || [];

      for (const v of variants) {
        const shopifyVariantId = cleanGid(v.id);
        const inventoryItemId = cleanGid(v.inventoryItem?.id);
        const size = v.title || '';
        const shopifySku = v.sku ? String(v.sku).trim() : null;

        results.push({
          shopifyProductId,
          productTitle,
          shopifyVariantId,
          size,
          shopifySku,
          inventoryItemId,
        });
      }
    }

    return results;
  }
}

/**
 * Extractor de Órdenes de Venta de Shopify GraphQL
 */
export class ShopifyOrdersExtractor {
  public extractOrders(gqlResponse: any): ExtractedOrder[] {
    const nodes = gqlResponse?.orders?.nodes || [];
    const results: ExtractedOrder[] = [];

    for (const o of nodes) {
      const shopifyOrderId = cleanGid(o.id);
      const orderNumber = o.name || `#${shopifyOrderId.slice(-4)}`;
      const createdAt = o.createdAt || new Date().toISOString();
      const financialStatus = (o.displayFinancialStatus || 'PAID').toLowerCase();
      const totalPricePen = o.totalPriceSet?.shopMoney?.amount || '0.00';

      const company =
        o.shippingAddress?.company || o.billingAddress?.company || '';
      const customerDniRuc = extractDniRuc(company);

      const customerName = [
        o.customer?.firstName || o.shippingAddress?.firstName,
        o.customer?.lastName || o.shippingAddress?.lastName,
      ]
        .filter(Boolean)
        .join(' ') || 'Cliente Web FUSE';

      const shippingNode = o.shippingLines?.nodes?.[0];
      const shippingTitle = shippingNode?.title || 'ENVIO LIMA';
      const shippingPricePen =
        shippingNode?.originalPriceSet?.shopMoney?.amount || '0.00';

      // T23: Extraer dirección y teléfono de shippingAddress (o billingAddress como fallback)
      const shippingAddr = o.shippingAddress || o.billingAddress;
      const customerPhone = shippingAddr?.phone?.trim() || null;
      const customerAddress = shippingAddr?.address1?.trim() || null;
      const customerDistrict = shippingAddr?.city?.trim() || null;
      const customerProvince = shippingAddr?.province?.trim() || null;

      const lineItems: ExtractedOrderLineItem[] = (o.lineItems?.nodes || []).map(
        (li: any) => ({
          shopifyVariantId: cleanGid(li.variant?.id),
          quantity: li.quantity || 1,
          unitPricePen: li.originalUnitPriceSet?.shopMoney?.amount || '0.00',
          discountPen: li.totalDiscountSet?.shopMoney?.amount || '0.00',
        }),
      );

      results.push({
        shopifyOrderId,
        orderNumber,
        createdAt,
        financialStatus,
        totalPricePen,
        customerDniRuc,
        customerName,
        shippingTitle,
        shippingPricePen,
        customerPhone,
        customerAddress,
        customerDistrict,
        customerProvince,
        lineItems,
      });
    }

    return results;
  }
}
