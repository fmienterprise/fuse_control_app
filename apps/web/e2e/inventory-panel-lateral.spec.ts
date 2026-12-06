import { test, expect } from '@playwright/test';

// Unidades 1–4 — rediseño estructural y cableado end-to-end de /inventory (artboard 03-panel-lateral).
// Cubre: banda teal, columna «Precio web» honesta (sin avisos inline de paridad),
// botón «Gestionar» íntegro sin recortes, chips de semáforo + etiqueta, panel lateral
// en orden aprobado, precios reales BSale vs Shopify (Alineados / Difiere S/ X / fuente caída),
// historial real de movimientos BSale (con saldo o null honesto) y los 3 botones de ajuste/publicación.

test.describe('Inventory — panel lateral end-to-end (Unidades 1–4)', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/inventory/prices*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          available: true,
          sources: {
            bsale: { ok: true, available: true },
            shopify: { ok: true, available: true },
          },
          total: 3,
          items: [
            {
              sku: 'BCK-BURG-S',
              variantId: '454102231',
              shopifyVariantId: '454102231',
              shopifyProductId: '8552196931684',
              bsaleVariantId: 146417,
              productName: 'Hoodie Blackroot Burgundy',
              sizeLabel: 'S',
              bsale: { price: 89.0, netPrice: 75.42, ok: true, available: true },
              shopify: { price: 89.0, compareAtPrice: null, ok: true, available: true },
              parity: { aligned: true, difference: 0 },
            },
            {
              sku: 'BCK-BURG-M',
              variantId: '454102232',
              shopifyVariantId: '454102232',
              shopifyProductId: '8552196931684',
              bsaleVariantId: 146418,
              productName: 'Hoodie Blackroot Burgundy',
              sizeLabel: 'M',
              bsale: { price: 89.0, netPrice: 75.42, ok: true, available: true },
              shopify: { price: 99.5, compareAtPrice: 119.0, ok: true, available: true },
              parity: { aligned: false, difference: 10.5 },
            },
            {
              sku: 'BCK-BURG-L',
              variantId: '454102233',
              shopifyVariantId: '454102233',
              shopifyProductId: '8552196931684',
              bsaleVariantId: 146419,
              productName: 'Hoodie Blackroot Burgundy',
              sizeLabel: 'L',
              bsale: {
                price: null,
                netPrice: null,
                ok: false,
                available: false,
                reason: 'BSALE_PRICE_MISSING',
              },
              shopify: { price: 89.0, compareAtPrice: null, ok: true, available: true },
              parity: null,
            },
          ],
        }),
      });
    });

    await page.route('**/api/inventory/history*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          available: true,
          sku: 'BCK-BURG-L',
          variantId: '454102233',
          bsaleVariantId: 146419,
          total: 2,
          items: [
            {
              date: '2026-11-24T10:42:00.000Z',
              type: 'ajuste',
              quantityDelta: -2,
              balance: null,
              source: 'BSale',
              detail: 'Ajuste de Stock: Conteo de almacén',
            },
            {
              date: '2026-11-22T11:20:00.000Z',
              type: 'ingreso',
              quantityDelta: 15,
              balance: 15,
              source: 'BSale',
              detail: 'Guía #123 — Recepción taller',
            },
          ],
        }),
      });
    });

    await page.goto('/sign-in');
    await page.locator('#email').fill('samir@fuseapprl.com');
    await page.locator('#password').fill('FuseSamir2026!');
    await page.getByRole('button', { name: /Iniciar Sesión/i }).click();
    await page.waitForURL('**/overview', { timeout: 10000 });
    await page.goto('/inventory');
    await expect(page.locator('text=Stock y Existencias').first()).toBeVisible();
  });

  test('estructura del artboard, botón Gestionar sin recorte, precios BSale vs Shopify e historial real', async ({
    page,
  }) => {
    // 1. Banda teal #072C2C en el encabezado de la tabla (igual que /sales)
    const thead = page.locator('thead').first();
    await expect(thead).toHaveCSS('background-color', 'rgb(7, 44, 44)');

    // 2. Columnas del artboard, incluidas «Precio web» y «Acción»
    for (const col of [
      'Prenda',
      'Físico',
      'Retención web',
      'Disponible web',
      'Precio web',
      'Semáforo',
      'Publicado',
      'Acción',
    ]) {
      await expect(thead.locator(`th:text-is("${col}")`)).toBeVisible();
    }

    // 3. Cero fórmulas crudas (antes: «min(-2, 3) = 0»)
    expect(await page.locator('body').innerText()).not.toContain('min(');

    // 4. Ningún aviso de diferencia de precio inline en la tabla principal
    const table = page.locator('table').first();
    const tableText = await table.innerText();
    expect(tableText).not.toMatch(/Alineados|Difiere|difiere/);

    // 5. Línea de estado de sincronización honesta presente
    await expect(page.getByTestId('inventory-sync-status')).toBeVisible();

    const rows = page.locator('tbody tr').filter({ hasText: 'Gestionar' });
    await rows.first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
    test.skip((await rows.count()) === 0, 'El entorno no tiene variantes de inventario cargadas');

    // 5b. El botón «Gestionar» muestra su texto completo sin cortarse («Gestion»)
    const manageBtn = page.getByTestId('inventory-manage-row').first();
    await expect(manageBtn).toBeVisible();
    await expect(manageBtn).toHaveText('Gestionar');
    const btnClipCheck = await manageBtn.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const section = el.closest('section');
      const table = el.closest('table');
      const secRect = section ? section.getBoundingClientRect() : rect;
      return {
        text: (el.textContent || '').trim(),
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        rightMarginPx: Math.round(secRect.right - rect.right),
        tableFitsSection: table && section ? table.scrollWidth <= section.clientWidth : true,
        fitsInsideSection: rect.left >= secRect.left && rect.right <= secRect.right - 4,
      };
    });
    expect(btnClipCheck.text).toBe('Gestionar');
    expect(btnClipCheck.scrollWidth).toBeLessThanOrEqual(btnClipCheck.clientWidth + 1);
    expect(btnClipCheck.tableFitsSection).toBe(true);
    expect(btnClipCheck.fitsInsideSection).toBe(true);

    // 6. Semáforo = chips por talla + etiqueta de texto (nunca color solo)
    const sem = page.getByTestId('inventory-sem').first();
    await expect(sem.locator('span[title^="Talla"]')).not.toHaveCount(0);
    await expect(sem).toContainText(/En stock|Poco stock|Agotado|talla agotada/);

    // 7. Panel lateral: Precios BSale vs Shopify reales (Alineados, Difiere S/ 10.50, y reason verbatim cuando parity es null)
    const pricesTable = page.getByTestId('inventory-prices-table');
    await expect(pricesTable).toBeVisible();
    await expect(pricesTable).toContainText('S/ 89.00');
    await expect(pricesTable).toContainText('S/ 99.50');
    await expect(pricesTable).toContainText('Alineados');
    await expect(pricesTable).toContainText('Difiere S/ 10.50');
    await expect(pricesTable).toContainText('Sin precio en BSale');

    // 8. Panel lateral: Historial de stock real (movimientos con fecha, tipo, delta y saldo o null honesto)
    const historyList = page.getByTestId('inventory-history-list');
    await expect(historyList).toBeVisible();
    await expect(historyList).toContainText('Ajuste físico');
    await expect(historyList).toContainText('saldo no reportado');
    await expect(historyList).toContainText('−2');
    await expect(historyList).toContainText('Ingreso');
    await expect(historyList).toContainText('quedó en 15 uds');
    await expect(historyList).toContainText('+15');

    // 9. Orden del panel: identidad → tallas → gestión → estado por talla → precios → historial
    const panel = page.getByTestId('inventory-manage-panel');
    const landmarks = [
      panel.locator('h3'),
      panel.getByRole('group', { name: 'Elegir talla' }),
      panel.getByRole('region', { name: /Gestionar existencias de la talla/ }),
      panel.getByRole('heading', { name: 'Estado por talla' }),
      panel.getByRole('heading', { name: /Precios/ }),
      panel.getByRole('heading', { name: /Historial de stock/ }),
    ];
    let previousY = -Infinity;
    for (const landmark of landmarks) {
      const box = await landmark.boundingBox();
      expect(box, 'sección del panel visible').not.toBeNull();
      expect(box!.y).toBeGreaterThan(previousY);
      previousY = box!.y;
    }

    // 10. Chips de talla accesibles (aria-pressed), copy BSale y gestión primero
    const sizeChip = panel.getByRole('group', { name: 'Elegir talla' }).getByRole('button').first();
    await expect(sizeChip).toHaveAttribute('aria-pressed', /true|false/);
    await expect(panel.getByText(/Nueva cantidad física \(talla/)).toBeVisible();
    await expect(panel.getByText('Motivo del ajuste')).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Guardar ajuste' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Publicar en web' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Despublicar' })).toBeVisible();
    await expect(panel.getByTestId('inventory-bsale-copy')).toContainText(
      'El stock físico de BSale se corrige en su plataforma',
    );
  });

  test('fuentes caídas en precios e historial muestran el motivo verbatim (cero datos inventados)', async ({
    page,
  }) => {
    await page.route('**/api/inventory/prices*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: false,
          available: false,
          reason: 'bsale: BSALE_READ_FAILED: GET /variants.json → 503 Service Unavailable',
          sources: {
            bsale: {
              ok: false,
              available: false,
              reason: 'BSALE_READ_FAILED: GET /variants.json → 503 Service Unavailable',
            },
            shopify: { ok: true, available: true },
          },
          total: 0,
          items: [],
        }),
      });
    });

    await page.route('**/api/inventory/history*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: false,
          available: false,
          reason: 'BSALE_READ_FAILED: GET /stocks/receptions.json → 503 Service Unavailable',
          sku: 'BCK-BURG-L',
          variantId: '454102233',
          bsaleVariantId: 146419,
          total: 0,
          items: [],
        }),
      });
    });

    await page.goto('/inventory');
    const rows = page.locator('tbody tr').filter({ hasText: 'Gestionar' });
    await rows.first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
    test.skip((await rows.count()) === 0, 'El entorno no tiene variantes de inventario cargadas');

    await expect(page.getByTestId('inventory-prices-reason')).toContainText(
      'GET /variants.json → 503 Service Unavailable',
    );
    await expect(page.getByTestId('inventory-history-empty')).toContainText(
      'GET /stocks/receptions.json → 503 Service Unavailable',
    );
  });

  test('los 3 botones del panel confirman con diálogo y muestran el resultado honesto (Guardar ajuste, Publicar en web, Despublicar)', async ({
    page,
  }) => {
    const rows = page.locator('tbody tr').filter({ hasText: 'Gestionar' });
    await rows.first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
    test.skip((await rows.count()) === 0, 'El entorno no tiene variantes de inventario cargadas');

    const adjustmentCalls: any[] = [];
    const publishCalls: any[] = [];

    await page.route('**/api/inventory/adjustments', async (route) => {
      const body = route.request().postDataJSON();
      adjustmentCalls.push(body);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          persisted: true,
          appliedToShop: false,
          sku: body?.sku ?? null,
          variantId: body?.variantId ?? '',
          sizeLabel: body?.sizeLabel ?? null,
          newQuantity: body?.newQuantity ?? 0,
          reason: 'Ajuste registrado en FUSE; la escritura en la tienda está deshabilitada',
          message: 'Ajuste registrado en FUSE; la escritura en la tienda está deshabilitada',
        }),
      });
    });

    await page.route('**/api/inventory/publish', async (route) => {
      const body = route.request().postDataJSON();
      publishCalls.push(body);
      const isPub = body?.action === 'publish';
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          persisted: true,
          appliedToShop: true,
          action: body?.action,
          targetQuantity: isPub ? 3 : 0,
          reason: isPub ? 'STOCK_PUBLISHED' : 'STOCK_UNPUBLISHED',
          message: isPub
            ? 'Disponibilidad publicada en la tienda web (3 uds) y registrada en FUSE.'
            : 'Variante despublicada en la tienda web (0 uds) y registrada en FUSE.',
        }),
      });
    });

    const panel = page.getByTestId('inventory-manage-panel');

    // 1. Guardar ajuste (primary confirmation dialog -> honest disabled-writes result)
    await panel.getByTestId('inventory-new-qty').fill('2');
    await panel
      .getByTestId('inventory-adjust-reason')
      .fill('Conteo físico de almacén — diferencia detectada 24/11');
    await panel.getByTestId('inventory-save-adjust').click();

    const adjustDlg = page.getByRole('dialog').filter({ hasText: 'Guardar ajuste de existencias' });
    await expect(adjustDlg).toBeVisible();
    await expect(adjustDlg).toContainText('El stock físico de BSale se corrige en su plataforma');
    expect(adjustmentCalls).toHaveLength(0);

    await adjustDlg.getByRole('button', { name: 'Guardar ajuste' }).click();
    await expect(adjustDlg).toBeHidden();

    expect(adjustmentCalls).toHaveLength(1);
    expect(adjustmentCalls[0]).toMatchObject({
      newQuantity: 2,
      reason: 'Conteo físico de almacén — diferencia detectada 24/11',
    });
    await expect(page.getByTestId('inventory-action-status')).toHaveText(
      'Ajuste registrado en FUSE; la escritura en la tienda está deshabilitada',
    );
    await expect(page.getByTestId('inventory-action-toast')).toContainText(
      'Ajuste registrado en FUSE; la escritura en la tienda está deshabilitada',
    );

    // 2. Publicar en web (success confirmation dialog -> published result)
    await panel.getByTestId('inventory-publish').click();
    const pubDlg = page.getByRole('dialog').filter({ hasText: 'Publicar en web' });
    await expect(pubDlg).toBeVisible();
    await pubDlg.getByRole('button', { name: 'Publicar en web' }).click();
    await expect(pubDlg).toBeHidden();

    expect(publishCalls).toHaveLength(1);
    expect(publishCalls[0]).toMatchObject({ action: 'publish' });
    await expect(page.getByTestId('inventory-action-status')).toContainText(
      'Disponibilidad publicada en la tienda web (3 uds) y registrada en FUSE.',
    );
    await expect(page.getByTestId('inventory-action-toast')).toContainText(
      'Disponibilidad publicada en la tienda web (3 uds) y registrada en FUSE.',
    );

    // 3. Despublicar (danger confirmation dialog -> unpublished 0 uds result)
    await panel.getByTestId('inventory-unpublish').click();
    const unpubDlg = page.getByRole('dialog').filter({ hasText: 'Despublicar en web' });
    await expect(unpubDlg).toBeVisible();
    await unpubDlg.getByRole('button', { name: 'Despublicar' }).click();
    await expect(unpubDlg).toBeHidden();

    expect(publishCalls).toHaveLength(2);
    expect(publishCalls[1]).toMatchObject({ action: 'unpublish' });
    await expect(page.getByTestId('inventory-action-status')).toContainText(
      'Variante despublicada en la tienda web (0 uds) y registrada en FUSE.',
    );
    await expect(page.getByTestId('inventory-action-toast')).toContainText(
      'Variante despublicada en la tienda web (0 uds) y registrada en FUSE.',
    );
  });
});
