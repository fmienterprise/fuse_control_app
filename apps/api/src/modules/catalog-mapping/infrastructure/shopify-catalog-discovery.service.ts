import { Injectable, Optional } from '@nestjs/common';
import { ShopifyGraphqlClient } from '../../../shared/adapters/shopify/shopify-graphql.adapter';
import { DefaultShopifyGraphqlClient } from '../../../shared/adapters/shopify/shopify-oauth-graphql.client';
import { ShopifyCatalogExtractor } from '../../shopify/domain/shopify-extractors';
import { ShopifyVariantInput } from '../domain/sku-equivalence-resolver';

const GET_CATALOG_PRODUCTS_QUERY = `
  query GetCatalogProducts($cursor: String) {
    products(first: 50, after: $cursor) {
      pageInfo {
        hasNextPage
        endCursor
      }
      nodes {
        id
        title
        featuredImage {
          url
        }
        variants(first: 50) {
          nodes {
            id
            title
            sku
            image {
              url
            }
            inventoryItem {
              id
            }
          }
        }
      }
    }
  }
`;

const MAX_SHOPIFY_PAGES = 100;

function cleanGid(gid: string | null | undefined): string {
  if (!gid) return '';
  const parts = String(gid).split('/');
  return parts[parts.length - 1];
}

@Injectable()
export class ShopifyCatalogDiscoveryService {
  private readonly client: ShopifyGraphqlClient;
  private readonly extractor = new ShopifyCatalogExtractor();

  constructor(
    @Optional()
    client?: ShopifyGraphqlClient,
  ) {
    this.client = client ?? new DefaultShopifyGraphqlClient();
  }

  /**
   * Lee el catálogo real de variantes de Shopify en modo solo lectura,
   * reutilizando ShopifyCatalogExtractor para normalizar IDs, tallas y SKUs.
   */
  async fetchCatalogVariants(): Promise<ShopifyVariantInput[]> {
    const allVariants: ShopifyVariantInput[] = [];
    let cursor: string | null = null;

    for (let page = 0; page < MAX_SHOPIFY_PAGES; page++) {
      const response = await this.client.graphql<any>(GET_CATALOG_PRODUCTS_QUERY, { cursor });
      if (Array.isArray(response?.errors) && response.errors.length > 0) {
        const msg = response.errors
          .map((e: any) => (typeof e?.message === 'string' ? e.message : JSON.stringify(e)))
          .join('; ');
        throw new Error(`SHOPIFY_GRAPHQL_ERROR: ${msg}`);
      }

      const data = response?.data;
      const imageByVariantId = new Map<string, string | null>();
      for (const prod of data?.products?.nodes ?? []) {
        const productImg = prod?.featuredImage?.url ?? null;
        for (const v of prod?.variants?.nodes ?? []) {
          const vid = cleanGid(v?.id);
          if (vid) {
            imageByVariantId.set(vid, v?.image?.url ?? productImg ?? null);
          }
        }
      }

      const extracted = this.extractor.extractVariants(data);
      for (const item of extracted) {
        allVariants.push({
          shopifyVariantId: item.shopifyVariantId,
          shopifyProductId: item.shopifyProductId,
          shopifyInventoryItemId: item.inventoryItemId || null,
          productTitle: item.productTitle,
          title: item.size,
          sku: item.shopifySku,
          imageUrl: imageByVariantId.get(item.shopifyVariantId) ?? null,
        });
      }

      const pageInfo = data?.products?.pageInfo;
      if (!pageInfo?.hasNextPage) {
        break;
      }
      cursor = pageInfo.endCursor ?? null;
      if (!cursor) {
        break;
      }
    }

    return allVariants;
  }
}
