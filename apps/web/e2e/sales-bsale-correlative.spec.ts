import { test, expect } from '@playwright/test';

/**
 * T3a — S6/S7: el botón «Descargar comprobante BSale (PDF)» del detalle
 * muestra el CORRELATIVO real de BSale (serialNumber), nunca el ID interno
 * («Doc #…»). Si BSale no devuelve correlativo, la UI muestra el texto
 * honesto «Comprobante sin correlativo».
 */
test.describe('T3a — correlativo real del comprobante BSale', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('http://localhost:3020/sign-in');
    await page.fill('input[type="email"]', 'samir@fuseapprl.com');
    await page.fill('input[type="password"]', 'FuseSamir2026!');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/overview');
  });

  test('el detalle muestra el correlativo de BSale o el fallback honesto', async ({ page }) => {
    const uuid = await page.evaluate(async () => {
      const res = await fetch('/api/sales/orders', { credentials: 'include' });
      const data = await res.json();
      const order = (data.items || []).find((x: any) => x.bsaleDocumentId);
      return order ? order.id : null;
    });
    expect(uuid, 'debe existir un pedido con documento BSale').not.toBeNull();

    await page.goto(`/sales/view?uuid=${uuid}`);
    await page.waitForLoadState('networkidle');

    const correlative = page.getByTestId('bsale-correlative').first();
    await expect(correlative).toBeVisible();

    const text = (await correlative.innerText()).trim();
    // Nunca el ID interno del documento.
    expect(text).not.toMatch(/Doc\s*#/i);
    // O bien el correlativo real de BSale, o bien el fallback honesto.
    expect(text).toMatch(/Comprobante sin correlativo|[A-Za-z0-9][A-Za-z0-9-]*\d[A-Za-z0-9-]*/);
  });
});
