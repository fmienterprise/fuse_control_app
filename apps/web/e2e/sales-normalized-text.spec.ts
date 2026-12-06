import { test, expect } from '@playwright/test';

/**
 * S6 — Normalización de textos al español de negocio en /sales.
 * "NORMALIZAR EL TEXTO EN SALE, ENFOCARSE MAS EN EL NEGOCIO ETC.
 *  COSAS EN EL IDIOMA DE SAMIR, SPANISH, ETC."
 */
test.describe('Registro de Ventas — Textos en español de negocio (S6)', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('http://localhost:3020/sign-in');
    await page.fill('input[type="email"]', 'samir@fuseapprl.com');
    await page.fill('input[type="password"]', 'FuseSamir2026!');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/overview');
    await page.goto('/sales');
    await page.waitForLoadState('networkidle');
  });

  test('no muestra códigos internos ni palabras en inglés', async ({ page }) => {
    // Sin jerga técnica de BSale ni estados en inglés
    await expect(page.getByText('RT LN')).toHaveCount(0);
    await expect(page.getByText('453 ENVIO LIMA')).toHaveCount(0);
    await expect(page.getByText('454 ENVIO PROVINCIA')).toHaveCount(0);
    await expect(page.getByText('INGERIDAS')).toHaveCount(0);
    await expect(page.getByText('RECEIVED').first()).toHaveCount(0);
  });

  test('muestra estados y modalidades en español de negocio', async ({ page }) => {
    await expect(page.getByText('TOTAL DE PEDIDOS')).toBeVisible();
    await expect(page.getByText('Recibida').first()).toBeVisible();
    // Modalidad: badges claros
    await expect(page.getByText('Recojo en Tienda').first()).toBeVisible();
    await expect(page.getByText('Envío a Lima').first()).toBeVisible();
  });
});
