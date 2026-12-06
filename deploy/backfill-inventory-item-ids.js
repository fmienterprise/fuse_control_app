// Backfill idempotente: completa VariantMapping.shopifyInventoryItemId.
//
// Shopify identifica una variante (ProductVariant) con un id DISTINTO del artículo
// de inventario (InventoryItem). El stock se lee y se escribe por InventoryItem, así
// que ese id debe quedar persistido en el mapeo.
//
// Corre DENTRO del contenedor api, que tiene el cliente Prisma y salida a Shopify:
//   ssh fuse-prod 'sudo docker exec -i fuse-control-api node -' < deploy/backfill-inventory-item-ids.js
//
// Solo escribe la columna nueva: no toca matchStatus, verifiedAt, SKUs ni BSale.
// Si algún id no se resuelve, lo reporta y sale con código 1.
const DRY_RUN = process.env.DRY_RUN === '1';
const BATCH_SIZE = 50;
const PAUSE_MS = 250;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient();

  const shop = String(process.env.SHOPIFY_SHOP_DOMAIN || 'nwfbnx-x4.myshopify.com').trim();
  const url = `https://${shop}/admin/api/2024-10/graphql.json`;

  async function accessToken() {
    const admin = String(process.env.SHOPIFY_ADMIN_TOKEN || '').trim();
    if (admin) return admin;
    const res = await fetch(`https://${shop}/admin/oauth/access_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: process.env.SHOPIFY_CLIENT_ID,
        client_secret: process.env.SHOPIFY_CLIENT_SECRET,
        grant_type: 'client_credentials',
      }),
    });
    const body = await res.json();
    if (!res.ok || !body.access_token) {
      throw new Error(`SHOPIFY_OAUTH_ERROR: ${res.status}`);
    }
    return body.access_token;
  }

  async function resolveBatch(token, variantIds) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
      body: JSON.stringify({
        query: `query($ids:[ID!]!){ nodes(ids:$ids){ ... on ProductVariant { id inventoryItem { id } } } }`,
        variables: { ids: variantIds.map((id) => `gid://shopify/ProductVariant/${id}`) },
      }),
    });
    if (!res.ok) throw new Error(`SHOPIFY_HTTP_${res.status}`);
    const body = await res.json();
    if (Array.isArray(body.errors) && body.errors.length > 0) {
      throw new Error(`SHOPIFY_GRAPHQL_ERROR: ${JSON.stringify(body.errors).slice(0, 300)}`);
    }
    const resolved = new Map();
    for (const node of body.data?.nodes ?? []) {
      if (!node || !node.id || !node.inventoryItem?.id) continue;
      const variantId = String(node.id).split('/').pop();
      const itemId = String(node.inventoryItem.id).split('/').pop();
      if (variantId && itemId) resolved.set(variantId, itemId);
    }
    return resolved;
  }

  try {
    const pending = await prisma.variantMapping.findMany({
      where: { shopifyInventoryItemId: null },
      select: { shopifyVariantId: true },
      orderBy: { shopifyVariantId: 'asc' },
    });

    console.log(`mapeos sin shopifyInventoryItemId: ${pending.length}${DRY_RUN ? ' (DRY_RUN)' : ''}`);
    if (pending.length === 0) {
      console.log('nada que hacer');
      return 0;
    }

    const token = await accessToken();
    const unresolved = [];
    let updated = 0;

    for (let i = 0; i < pending.length; i += BATCH_SIZE) {
      const batch = pending.slice(i, i + BATCH_SIZE).map((m) => m.shopifyVariantId);
      const resolved = await resolveBatch(token, batch);

      for (const variantId of batch) {
        const inventoryItemId = resolved.get(variantId);
        if (!inventoryItemId) {
          unresolved.push(variantId);
          continue;
        }
        if (!DRY_RUN) {
          await prisma.variantMapping.update({
            where: { shopifyVariantId: variantId },
            data: { shopifyInventoryItemId: inventoryItemId },
          });
        }
        updated++;
      }

      console.log(`  ${Math.min(i + BATCH_SIZE, pending.length)}/${pending.length} procesados`);
      if (i + BATCH_SIZE < pending.length) await sleep(PAUSE_MS);
    }

    console.log(`actualizados: ${updated}`);
    if (unresolved.length > 0) {
      console.log(`SIN_RESOLVER: ${unresolved.length} → ${unresolved.slice(0, 10).join(', ')}`);
      return 1;
    }
    return 0;
  } finally {
    await prisma.$disconnect();
  }
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    console.error('ERR', e.message);
    process.exit(1);
  });
