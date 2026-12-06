import { test, expect } from '@playwright/test';

test.describe('FUSE Control App — Suite E2E de Logística & Envíos Shalom Pro', () => {
  test.beforeEach(async ({ page }) => {
    // 1. Iniciar sesión como Samir (Ow)
    await page.goto('http://localhost:3020/sign-in');
    await page.fill('input[type="email"]', 'samir@fuseapprl.com');
    await page.fill('input[type="password"]', 'FuseSamir2026!');
    await page.click('button[type="submit"]');

    // 2. Esperar navegación a overview
    await page.waitForURL('**/overview');
  });

  test('1. Debe navegar a /shipping, mostrar la tabla dual (Recojos + Paquetería) y abrir Centro de Mando 360°', async ({ page }) => {
    // Navegar a /shipping desde el sidebar
    await page.click('aside a[href="/shipping"]');
    await page.waitForURL('**/shipping');

    // Verificar Topbar
    await expect(page.locator('header').getByText('Gestión de Envíos')).toBeVisible();
    await expect(page.locator('button:has-text("Nueva Guía Manual")')).toBeVisible();
    await expect(page.locator('button:has-text("Exportar Manifiesto CSV")')).toBeVisible();

    // Verificar que existan las DOS tabs: Recojos y Paquetería
    await expect(page.locator('button:has-text("Recojos en Tienda")')).toBeVisible();
    await expect(page.locator('button:has-text("Envíos Paquetería")')).toBeVisible();

    // Click en "360°" de la primera fila de paquetería (esperar a que aparezca)
    await page.locator('button:has-text("360°")').first().waitFor({ state: 'visible' });
    await page.locator('button:has-text("360°")').first().click();

    // Verificar que el Centro de Mando 360° esté visible con el Mapa Real Leaflet
    await expect(page.locator('#realLeafletMap')).toBeVisible();
    // T19b: la ficha muestra el courier REAL de la fila elegida (Shalom u Olva)
    await expect(page.getByText(/^Ficha (Shalom Pro|Olva Courier)$/)).toBeVisible();

    // Verificar que el botón "Vista Tabla" regrese a la tabla dual
    await page.click('button:has-text("Vista Tabla")');
    await expect(page.locator('button:has-text("Recojos en Tienda")')).toBeVisible();
    await expect(page.locator('button:has-text("Envíos Paquetería")')).toBeVisible();
  });

  test('2. Debe permitir emitir una nueva guía manual mediante el modal wizard', async ({ page }) => {
    await page.goto('http://localhost:3020/shipping');

    // Click en Nueva Guía Manual
    await page.click('button:has-text("Nueva Guía Manual")');

    // Verificar que el modal abra
    await expect(page.locator('text=Nueva Guía Manual · Conector Logístico')).toBeVisible();

    // Paso 1: Consultar Padrón y Continuar
    await page.click('button:has-text("Consultar Padrón")');
    await page.waitForTimeout(500);
    await page.click('button:has-text("Validar DNI y Continuar")');
    await page.waitForTimeout(500);

    // Paso 2: Confirmar Tarifa y Continuar
    await page.click('button:has-text("Confirmar Tarifa y Continuar")');
    await page.waitForTimeout(500);

    // Paso 3: Emitir Guía Oficial
    await page.click('button:has-text("Emitir Guía Oficial")');
    await page.waitForTimeout(1000);

    // Debe abrir automáticamente en el Centro de Mando 360°
    await expect(page.locator('#realLeafletMap')).toBeVisible();
  });

/**
 * HU-007 CA-5 — el control «Retener Guía» del panel 360° YA NO es estado
 * local: dispara `POST /api/shipping/shipments/:id/hold-fraud` en el backend
 * (ROLE → OWNER/SUPER_ADMIN, auditoría ORDER_FRAUD_HELD).
 *
 * Caso STUBBEADO: `page.route` intercepta el endpoint, así que la prueba NO
 * escribe `fraud_hold` en la BD ni toca guías reales; solo verifica que el
 * panel realmente llama al backend y pinta el resultado.
 */
test('HU-007 CA-5: «Retener Guía» llama al backend persistido (stub, sin escrituras reales)', async ({
  page,
}) => {
  let holdCalls = 0;
  await page.route('**/api/shipping/shipments/*/hold-fraud', (route) => {
    holdCalls += 1;
    return route.fulfill({
      json: {
        success: true,
        id: 'stub-id',
        orderNumber: '#STUB',
        fraudHold: true,
        message:
          'Pedido en retención por contracargo: no se emite guía ni se despacha hasta liberarlo.',
      },
    });
  });

  await page.goto('http://localhost:3020/shipping');
  await page.locator('button:has-text("360°")').first().waitFor({ state: 'visible' });
  await page.locator('button:has-text("360°")').first().click();
  await expect(page.getByText('Modo 360°')).toBeVisible();

  // Panel derecho «Autogestiones Oficiales» → Retener Guía (texto exacto)
  await page.getByRole('button', { name: 'Retener Guía', exact: true }).first().click();

  const dialog = page.locator('[role="dialog"]');
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole('checkbox')
    .check();
  await dialog.getByRole('button', { name: 'Retener Guía', exact: true }).click();

  // Resultado pintado desde la respuesta del backend (stub)
  await expect(page.getByText('RETENIDA POR CONTRACARGO')).toBeVisible();
  expect(holdCalls).toBe(1);
});
});
