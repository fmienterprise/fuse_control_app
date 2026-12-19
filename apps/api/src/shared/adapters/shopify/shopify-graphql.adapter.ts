import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  IShopifyPort,
  InventoryQuantityDelta,
  InventorySetResult,
  ShopifyVariantPriceItem,
} from '../../ports/shopify.port';

export interface ShopifyGraphqlClient {
  graphql<T = any>(query: string, variables?: Record<string, any>): Promise<{ data?: T; errors?: any[] }>;
}

const SET_INVENTORY_MUTATION = `
  mutation SetInventoryQuantities($input: InventorySetQuantitiesInput!, $idempotencyKey: String!) {
    inventorySetQuantities(input: $input) @idempotent(key: $idempotencyKey) {
      userErrors {
        field
        message
      }
      inventoryAdjustmentGroup {
        id
        reason
      }
    }
  }
`;

const GET_PRODUCT_VARIANTS_PRICES_QUERY = `
  query GetProductVariantsPrices($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on ProductVariant {
        id
        sku
        price
        compareAtPrice
      }
    }
  }
`;

const SHOPIFY_VARIANT_BATCH_SIZE = 50;
export const SHOPIFY_READ_MIN_INTERVAL_MS = 100;
const SHOPIFY_INVENTORY_BATCH_SIZE = 50;

const GET_INVENTORY_QUANTITIES_QUERY = `
  query GetInventoryQuantities($ids: [ID!]!, $locationId: ID!) {
    nodes(ids: $ids) {
      ... on InventoryItem {
        id
        inventoryLevel(locationId: $locationId) {
          quantities(names: ["available"]) {
            name
            quantity
          }
        }
      }
    }
  }
`;

interface ShopifyInventoryLevelQuantities {
  quantities?: Array<{ name?: string | null; quantity?: number | null } | null> | null;
}

interface ShopifyInventoryItemNode {
  id?: string | null;
  inventoryLevel?: ShopifyInventoryLevelQuantities | null;
}

interface ShopifyInventoryQuantitiesQueryData {
  nodes?: Array<ShopifyInventoryItemNode | null>;
}

function toInventoryItemGid(rawId: string): string {
  const trimmed = rawId.trim();
  return trimmed.startsWith('gid://') ? trimmed : `gid://shopify/InventoryItem/${trimmed}`;
}

function cleanInventoryItemId(rawId: string): string {
  const trimmed = rawId.trim();
  const prefix = 'gid://shopify/InventoryItem/';
  return trimmed.startsWith(prefix) ? trimmed.slice(prefix.length) : trimmed;
}

function parseAvailableQuantity(level: ShopifyInventoryLevelQuantities | null | undefined): number {
  if (!level || !Array.isArray(level.quantities)) return 0;
  const available = level.quantities.find((q) => q && q.name === 'available');
  const raw = available?.quantity;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  return Math.max(0, Math.floor(raw));
}

function extractInventoryNodes(
  data: ShopifyInventoryQuantitiesQueryData | undefined,
): ShopifyInventoryItemNode[] {
  if (!data || !Array.isArray(data.nodes)) return [];
  return data.nodes.filter((n): n is ShopifyInventoryItemNode =>
    Boolean(n && typeof n.id === 'string'),
  );
}

interface ShopifyProductVariantNode {
  id?: string | null;
  sku?: string | null;
  price?: string | number | null;
  compareAtPrice?: string | number | null;
}

interface ShopifyVariantPricesQueryData {
  nodes?: Array<ShopifyProductVariantNode | null>;
  productVariants?: {
    nodes?: Array<ShopifyProductVariantNode | null>;
    edges?: Array<{ node?: ShopifyProductVariantNode | null } | null>;
  };
}

function cleanShopifyVariantId(rawId: string): string {
  const trimmed = rawId.trim();
  const prefix = 'gid://shopify/ProductVariant/';
  return trimmed.startsWith(prefix) ? trimmed.slice(prefix.length) : trimmed;
}

function toShopifyVariantGid(rawId: string): string {
  const trimmed = rawId.trim();
  return trimmed.startsWith('gid://')
    ? trimmed
    : `gid://shopify/ProductVariant/${trimmed}`;
}

function parsePositivePrice(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num) || num <= 0) return null;
  return num;
}

function extractVariantNodes(data: ShopifyVariantPricesQueryData | undefined): ShopifyProductVariantNode[] {
  if (!data) return [];
  if (Array.isArray(data.nodes)) {
    return data.nodes.filter((n): n is ShopifyProductVariantNode => Boolean(n && typeof n.id === 'string'));
  }
  if (Array.isArray(data.productVariants?.nodes)) {
    return data.productVariants.nodes.filter(
      (n): n is ShopifyProductVariantNode => Boolean(n && typeof n.id === 'string'),
    );
  }
  if (Array.isArray(data.productVariants?.edges)) {
    return data.productVariants.edges
      .map((edge) => edge?.node)
      .filter((n): n is ShopifyProductVariantNode => Boolean(n && typeof n.id === 'string'));
  }
  return [];
}

function isTransientShopifyError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /(429|THROTTLED|Throttled|502|503|504|ETIMEDOUT|ECONNRESET|fetch failed)/i.test(msg);
}

@Injectable()
export class ShopifyGraphqlAdapter implements IShopifyPort {
  private lastReadAt = 0;
  private readQueue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly client: ShopifyGraphqlClient,
    private readonly locationId: string = 'gid://shopify/Location/86252781668',
  ) {}

  async fetchVariantPrices(variantIds: string[]): Promise<ShopifyVariantPriceItem[]> {
    const uniqueCleanIds = Array.from(
      new Set(
        (variantIds || [])
          .map((id) => (typeof id === 'string' ? id.trim() : ''))
          .filter(Boolean),
      ),
    );
    if (uniqueCleanIds.length === 0) {
      return [];
    }

    const results: ShopifyVariantPriceItem[] = [];

    for (let i = 0; i < uniqueCleanIds.length; i += SHOPIFY_VARIANT_BATCH_SIZE) {
      const chunk = uniqueCleanIds.slice(i, i + SHOPIFY_VARIANT_BATCH_SIZE);
      const gids = chunk.map(toShopifyVariantGid);

      let data: ShopifyVariantPricesQueryData | undefined;
      try {
        data = await this.queryVariantPricesBatchWithRetry(gids);
      } catch (err: unknown) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(`SHOPIFY_READ_FAILED: ${detail}`);
      }

      const nodes = extractVariantNodes(data);
      for (const node of nodes) {
        if (!node.id) continue;
        const variantId = cleanShopifyVariantId(node.id);
        const sku = typeof node.sku === 'string' && node.sku.trim() !== '' ? node.sku.trim() : null;
        const price = parsePositivePrice(node.price);
        const compareAtPrice = parsePositivePrice(node.compareAtPrice);

        results.push({
          variantId,
          sku,
          price,
          compareAtPrice,
        });
      }
    }

    return results;
  }

  private async queryVariantPricesBatchWithRetry(
    gids: string[],
  ): Promise<ShopifyVariantPricesQueryData | undefined> {
    try {
      return await this.rateLimitedQueryBatch(gids);
    } catch (err: unknown) {
      if (!isTransientShopifyError(err)) {
        throw err;
      }
      return this.rateLimitedQueryBatch(gids);
    }
  }

  private rateLimitedQueryBatch(
    gids: string[],
  ): Promise<ShopifyVariantPricesQueryData | undefined> {
    return this.queueRead<ShopifyVariantPricesQueryData>(GET_PRODUCT_VARIANTS_PRICES_QUERY, {
      ids: gids,
    });
  }

  /**
   * Cola de lectura: serializa todas las consultas GraphQL de lectura y respeta el
   * intervalo mínimo entre llamadas para no gastar cuota.
   */
  private queueRead<T>(
    query: string,
    variables: Record<string, unknown>,
  ): Promise<T | undefined> {
    const run = this.readQueue.then(async () => {
      const wait = SHOPIFY_READ_MIN_INTERVAL_MS - (Date.now() - this.lastReadAt);
      if (wait > 0) {
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
      this.lastReadAt = Date.now();
      const response = await this.client.graphql<T>(query, variables);
      if (Array.isArray(response?.errors) && response.errors.length > 0) {
        const messages = response.errors
          .map((e: { message?: string }) => (typeof e?.message === 'string' ? e.message : JSON.stringify(e)))
          .join('; ');
        throw new Error(`SHOPIFY_GRAPHQL_ERROR: ${messages}`);
      }
      return response?.data;
    });
    this.readQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async fetchInventoryQuantities(inventoryItemIds: string[]): Promise<Map<string, number>> {
    const requested = Array.from(
      new Set(
        (inventoryItemIds || [])
          .map((id) => (typeof id === 'string' ? id.trim() : ''))
          .filter(Boolean),
      ),
    );
    const published = new Map<string, number>();
    if (requested.length === 0) {
      return published;
    }

    const byCleanId = new Map<string, number>();

    for (let i = 0; i < requested.length; i += SHOPIFY_INVENTORY_BATCH_SIZE) {
      const chunk = requested.slice(i, i + SHOPIFY_INVENTORY_BATCH_SIZE);

      let data: ShopifyInventoryQuantitiesQueryData | undefined;
      try {
        data = await this.queryInventoryQuantitiesWithRetry(chunk.map(toInventoryItemGid));
      } catch (err: unknown) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(`SHOPIFY_READ_FAILED: ${detail}`);
      }

      const resolvedNodes = extractInventoryNodes(data);
      // Si Shopify no resuelve ninguno de los ids pedidos como InventoryItem, el
      // problema es de contrato (p. ej. se enviaron ids de ProductVariant), no de
      // stock: devolver 0 aquí sería medir contra cero sin que nadie lo note.
      if (resolvedNodes.length === 0) {
        throw new Error(
          `SHOPIFY_READ_FAILED: ninguno de los ${chunk.length} ids se resolvió como InventoryItem; ¿se están enviando ids de ProductVariant?`,
        );
      }

      for (const node of resolvedNodes) {
        if (!node.id) continue;
        const quantity = parseAvailableQuantity(node.inventoryLevel);
        byCleanId.set(cleanInventoryItemId(node.id), quantity);
      }
    }

    // Se devuelve una entrada por cada ID pedido, con la forma exacta en que vino,
    // para que quien consulta no dependa del formato (numérico o gid).
    for (const rawId of requested) {
      published.set(rawId, byCleanId.get(cleanInventoryItemId(rawId)) ?? 0);
    }
    return published;
  }

  private async queryInventoryQuantitiesWithRetry(
    gids: string[],
  ): Promise<ShopifyInventoryQuantitiesQueryData | undefined> {
    try {
      return await this.queueRead<ShopifyInventoryQuantitiesQueryData>(
        GET_INVENTORY_QUANTITIES_QUERY,
        { ids: gids, locationId: this.locationId },
      );
    } catch (err: unknown) {
      if (!isTransientShopifyError(err)) {
        throw err;
      }
      return this.queueRead<ShopifyInventoryQuantitiesQueryData>(GET_INVENTORY_QUANTITIES_QUERY, {
        ids: gids,
        locationId: this.locationId,
      });
    }
  }

  async setInventoryQuantities(deltas: InventoryQuantityDelta[]): Promise<InventorySetResult> {
    if (deltas.length === 0) {
      return { success: true, updatedCount: 0 };
    }

    // Candado estricto de seguridad: solo escribe a Shopify si está explícitamente habilitado
    if (process.env.NODE_ENV !== 'test' && process.env.SHOPIFY_INVENTORY_WRITES_ENABLED !== 'true') {
      return { success: true, updatedCount: 0 };
    }

    // API 2026-04+: compareQuantity/ignoreCompareQuantity fueron eliminados.
    // changeFromQuantity es obligatorio y null opta por fuera del chequeo de
    // origen: sigue siendo un set absoluto de `quantity` (cycle count), el
    // mismo comportamiento del viejo ignoreCompareQuantity: true.
    const quantitiesInput = deltas.map((d) => ({
      inventoryItemId: d.inventoryItemId.startsWith('gid://')
        ? d.inventoryItemId
        : `gid://shopify/InventoryItem/${d.inventoryItemId}`,
      locationId: this.locationId,
      quantity: d.quantity,
      changeFromQuantity: null,
    }));

    const response = await this.client.graphql<{
      inventorySetQuantities: {
        userErrors: Array<{ field: string[]; message: string }>;
        inventoryAdjustmentGroup: { id: string; reason: string } | null;
      };
    }>(SET_INVENTORY_MUTATION, {
      idempotencyKey: randomUUID(),
      input: {
        name: 'available',
        reason: 'cycle_count_available',
        quantities: quantitiesInput,
      },
    });

    if (Array.isArray(response.errors) && response.errors.length > 0) {
      const messages = response.errors
        .map((e: any) => e?.message || JSON.stringify(e))
        .join('; ');
      throw new Error(`SHOPIFY_GRAPHQL_ERROR: ${messages}`);
    }

    if (!response.data?.inventorySetQuantities) {
      throw new Error(
        'SHOPIFY_GRAPHQL_ERROR: respuesta vacía de inventorySetQuantities (escritura no confirmada)',
      );
    }

    const userErrors = response.data.inventorySetQuantities.userErrors || [];
    if (userErrors.length > 0) {
      const messages = userErrors.map((e) => e.message).join('; ');
      throw new Error(`SHOPIFY_USER_ERROR: ${messages}`);
    }

    const group = response.data.inventorySetQuantities.inventoryAdjustmentGroup;

    return {
      success: true,
      updatedCount: deltas.length,
      adjustmentGroupId: group?.id,
    };
  }
}
