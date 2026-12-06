import { test, expect } from '@playwright/test';

const MAPPINGS_FIXTURE = {
  metrics: {
    total: 5,
    confirmed: 2,
    autoSku: 1,
    reviewReq: 1,
    missingSku: 1,
  },
  items: [
    {
      id: 'map-1',
      shopifyVariantId: '454102231',
      shopifyProductId: '8552196931684',
      shopifySku: 'BS-10022-S',
      bsaleProductId: 701,
      bsaleVariantId: 146417,
      bsaleSku: 'BS-10022-S',
      productName: 'Hoodie Boxy Angelus',
      size: 'S',
      imageUrl: null,
      matchStatus: 'MATCH_CONFIRMADO',
      sharedGroupId: null,
      verifiedAt: '2026-11-23T09:14:00.000Z',
    },
    {
      id: 'map-2',
      shopifyVariantId: '454102232',
      shopifyProductId: '8552196931684',
      shopifySku: 'BS-10022-M',
      bsaleProductId: 701,
      bsaleVariantId: 146418,
      bsaleSku: 'BS-10022-M',
      productName: 'Hoodie Boxy Angelus',
      size: 'M',
      imageUrl: null,
      matchStatus: 'MATCH_CONFIRMADO',
      sharedGroupId: null,
      verifiedAt: '2026-11-23T09:14:00.000Z',
    },
    {
      id: 'map-3',
      shopifyVariantId: '454102233',
      shopifyProductId: '8552196931684',
      shopifySku: 'BS-10022-L',
      bsaleProductId: 701,
      bsaleVariantId: 146419,
      bsaleSku: 'BS-10022',
      productName: 'Hoodie Boxy Angelus',
      size: 'L',
      imageUrl: null,
      matchStatus: 'REVIEW_REQUIRED',
      sharedGroupId: null,
      verifiedAt: '2026-11-23T09:14:00.000Z',
    },
    {
      id: 'map-4',
      shopifyVariantId: '454102240',
      shopifyProductId: '8552196931700',
      shopifySku: 'POL-MAR-M',
      bsaleProductId: 702,
      bsaleVariantId: 146430,
      bsaleSku: 'POL-MAR-M',
      productName: 'Polo Oversize Marvel',
      size: 'M',
      imageUrl: null,
      matchStatus: 'AUTO_SKU',
      sharedGroupId: null,
      verifiedAt: null,
    },
    {
      id: 'map-5',
      shopifyVariantId: '454102250',
      shopifyProductId: '8552196931800',
      shopifySku: null,
      bsaleProductId: 703,
      bsaleVariantId: 146440,
      bsaleSku: 'BS-10024',
      productName: 'Polo Raglan Skull',
      size: 'Única',
      imageUrl: null,
      matchStatus: 'REVIEW_REQUIRED',
      sharedGroupId: null,
      verifiedAt: null,
    },
  ],
};

test.describe('Mappings (/mappings) — Rediseño con panel lateral, KPIs y filtros reales', () => {
  test('cumple estructura, KPIs con missingSku > 0, pills, buscador limpio, tabla sin IDs crudos, panel lateral y enlace de reporte', async ({
    page,
  }) => {
    const getRequests: string[] = [];
    let syncCalled = 0;

    await page.route('**/api/catalog-mappings/sync-catalog', async (route) => {
      syncCalled += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          autoMatchedCount: 3,
          needsReviewCount: 2,
          orphans: [],
        }),
      });
    });

    await page.route('**/api/catalog-mappings/report', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/csv; charset=utf-8',
        headers: {
          'Content-Disposition': 'attachment; filename="homologacion-sku-2026-11-25.csv"',
        },
        body: '\uFEFFResumen,Total\nVariantes homologadas al 100 %,3\nVariantes con código faltante o con discrepancia,2\n',
      });
    });

    await page.route('**/api/catalog-mappings*', async (route) => {
      const url = route.request().url();
      if (url.includes('/sync-catalog') || url.includes('/report')) {
        await route.fallback();
        return;
      }
      getRequests.push(url);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(MAPPINGS_FIXTURE),
      });
    });

    await page.goto('/sign-in');
    await page.locator('#email').fill('samir@fuseapprl.com');
    await page.locator('#password').fill('FuseSamir2026!');
    await page.getByRole('button', { name: /Iniciar Sesión/i }).click();
    await page.waitForURL('**/overview', { timeout: 10000 });

    await page.goto('/mappings');
    await expect(page.locator('text=Homologación de SKUs').first()).toBeVisible();

    // 1. La línea "Para qué sirve" está visible
    const purposeLine = page.getByTestId('mappings-purpose-line');
    await expect(purposeLine).toBeVisible();
    await expect(purposeLine).toContainText('Para qué sirve:');
    await expect(purposeLine).toContainText(
      'que cada talla y variante tenga el mismo código SKU en la tienda y en BSale',
    );

    // 2. Los 4 KPI muestran los valores del fixture (incluye missingSku > 0)
    await expect(page.getByTestId('kpi-confirmed')).toContainText('Homologadas');
    await expect(page.getByTestId('kpi-confirmed')).toContainText('2');
    await expect(page.getByTestId('kpi-auto-sku')).toContainText('Emparejadas automáticamente');
    await expect(page.getByTestId('kpi-auto-sku')).toContainText('1');
    await expect(page.getByTestId('kpi-review-req')).toContainText('Por confirmar');
    await expect(page.getByTestId('kpi-review-req')).toContainText('1');
    await expect(page.getByTestId('kpi-missing-sku')).toContainText('Sin código en la web');
    await expect(page.getByTestId('kpi-missing-sku')).toContainText('1');

    // 3. Los 5 pills de filtro aparecen con conteo y "Sin código en la web" envía status=MISSING_SKU
    const pillAll = page.getByTestId('filter-pill-ALL');
    const pillConfirmed = page.getByTestId('filter-pill-MATCH_CONFIRMADO');
    const pillAuto = page.getByTestId('filter-pill-AUTO_SKU');
    const pillReview = page.getByTestId('filter-pill-REVIEW_REQUIRED');
    const pillMissing = page.getByTestId('filter-pill-MISSING_SKU');

    await expect(pillAll).toContainText(/Todas\s+5/);
    await expect(pillConfirmed).toContainText(/Homologadas\s+2/);
    await expect(pillAuto).toContainText(/Automáticas\s+1/);
    await expect(pillReview).toContainText(/Por confirmar\s+1/);
    await expect(pillMissing).toContainText(/Sin código en la web\s+1/);

    await pillMissing.click();
    await expect.poll(() => getRequests.some((u) => u.includes('status=MISSING_SKU'))).toBe(true);

    // Volver a "Todas"
    await pillAll.click();

    // 4. El buscador envía search= y NO hay un texto auxiliar de alcance debajo
    const searchInput = page.getByTestId('mappings-search-input');
    await expect(searchInput).toHaveAttribute('placeholder', 'Buscar prenda o código…');
    const searchParent = searchInput.locator('..');
    await expect(searchParent.locator('p, small, span')).toHaveCount(0);

    await searchInput.fill('Angelus');
    await expect.poll(() => getRequests.some((u) => u.includes('search=Angelus'))).toBe(true);
    await searchInput.fill('');

    // 5. La tabla NO contiene "BSale IDs" ni "Shopify Variant ID"
    const table = page.getByTestId('mappings-table');
    await expect(table).toBeVisible();
    const tableText = await table.innerText();
    expect(tableText).not.toContain('BSale IDs');
    expect(tableText).not.toContain('Shopify Variant ID');

    // 6. Una fila REVIEW_REQUIRED abre el panel con la nota de códigos distintos y el botón "Volver a homologar"
    const angelusRow = page.getByTestId('mappings-product-row').filter({ hasText: 'Hoodie Boxy Angelus' });
    await angelusRow.click();

    const panel = page.getByTestId('mappings-manage-panel');
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId('mappings-status-note')).toContainText('Los códigos no coinciden');
    await expect(panel.getByTestId('mappings-status-note')).toContainText(
      'Copia el código de BSale, actualiza la variante en la tienda y vuelve a homologar',
    );
    const rehomologateBtn = panel.getByTestId('mappings-rehomologate-btn');
    await expect(rehomologateBtn).toBeVisible();
    await expect(rehomologateBtn).toHaveText('Volver a homologar');

    await rehomologateBtn.click();
    await expect.poll(() => syncCalled).toBe(1);
    await expect(page.getByTestId('mappings-sync-result')).toContainText(
      'Catálogo sincronizado: 3 variantes emparejadas · 2 por confirmar.',
    );

    // 7. Una fila sin código web muestra "Sin código asignado"
    const missingRow = page.getByTestId('mappings-product-row').filter({ hasText: 'Polo Raglan Skull' });
    await expect(missingRow).toContainText('Sin código asignado');
    await missingRow.click();
    await expect(panel.getByTestId('mappings-status-note')).toContainText(
      'asigna el código en la tienda y vuelve a homologar',
    );

    // 8. El botón de reporte apunta a /api/catalog-mappings/report
    const reportLink = panel.getByTestId('mappings-report-link');
    await expect(reportLink).toBeVisible();
    await expect(reportLink).toHaveText('Descargar reporte (Excel)');
    await expect(reportLink).toHaveAttribute('href', '/api/catalog-mappings/report');
  });

  test('si la API falla, muestra estado de error honesto y no ceros falsos en los KPIs', async ({ page }) => {
    await page.route('**/api/catalog-mappings*', async (route) => {
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Service Unavailable' }),
      });
    });

    await page.goto('/sign-in');
    await page.locator('#email').fill('samir@fuseapprl.com');
    await page.locator('#password').fill('FuseSamir2026!');
    await page.getByRole('button', { name: /Iniciar Sesión/i }).click();
    await page.waitForURL('**/overview', { timeout: 10000 });

    await page.goto('/mappings');
    await expect(page.getByTestId('mappings-load-error')).toBeVisible();
    await expect(page.getByTestId('kpi-confirmed')).toContainText('—');
    await expect(page.getByTestId('kpi-auto-sku')).toContainText('—');
    await expect(page.getByTestId('kpi-review-req')).toContainText('—');
    await expect(page.getByTestId('kpi-missing-sku')).toContainText('—');
  });
});
