import { test, expect } from '@playwright/test';
import { execSync } from 'child_process';

/**
 * S1 — Fecha de compra real de Shopify en /sales
 * Samir: "george alrbert compró en web el 17 pero aca sale el 19"
 * La columna debe mostrar el createdAt de Shopify, no el timestamp de ingestión.
 */
const ORDER_NUMBER = '#1731';
const SEEDED_UTC = '2026-11-17T10:24:00.000Z'; // 17/11/2026 05:24 a. m. (es-PE, UTC-5)

function psql(sql: string): string {
  return execSync(
    `docker exec fuse-postgres psql -U postgres -d fuse_control_db -t -A -c ${JSON.stringify(sql)}`,
    { encoding: 'utf8' },
  ).trim();
}

test.describe('Registro de Ventas — Fecha de compra real de Shopify (S1)', () => {
  test.beforeAll(() => {
    psql(
      `UPDATE orders_journal SET "shopifyCreatedAt" = '${SEEDED_UTC}' WHERE "orderNumber" = '${ORDER_NUMBER}'`,
    );
  });

  test.afterAll(() => {
    psql(
      `UPDATE orders_journal SET "shopifyCreatedAt" = NULL WHERE "orderNumber" = '${ORDER_NUMBER}'`,
    );
  });

  test.beforeEach(async ({ page }) => {
    await page.goto('http://localhost:3020/sign-in');
    await page.fill('input[type="email"]', 'samir@fuseapprl.com');
    await page.fill('input[type="password"]', 'FuseSamir2026!');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/overview');
  });

  test('muestra la fecha de compra de Shopify (17/11) y no la fecha de ingestión (20/11)', async ({
    page,
  }) => {
    await page.goto('/sales');

    // La columna identifica lo que muestra: fecha de compra
    await expect(page.locator('th', { hasText: 'Fecha de Compra' })).toBeVisible();

    // Buscar el pedido sembrado con fecha de compra real
    await page.fill('input[placeholder*="Buscar"]', ORDER_NUMBER);
    const row = page.locator('tbody tr', { hasText: ORDER_NUMBER }).first();
    await expect(row).toBeVisible();

    // Fecha de compra real de Shopify: 17/11/2026
    await expect(row).toContainText('17/11/2026');

    // NO debe mostrar la fecha de ingestión en DB (20/11/2026)
    await expect(row).not.toContainText('20/11/2026');
  });
});
