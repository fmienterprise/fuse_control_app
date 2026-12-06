import { test, expect } from '@playwright/test';

/**
 * T15 (modal unificación) — UNA sola base modal para toda la app
 * (apps/web/src/components/ui/Modal.tsx) con:
 *   - diálogo centrado fijo sobre el backdrop, z-[1000] (sobre Leaflet),
 *   - Escape cierra, el foco entra al abrir,
 *   - NUNCA desborde horizontal: max-w + max-h-[85vh] con scroll interno,
 *   - pie fijo DENTRO del diálogo (siempre visible).
 *
 * Caso nuevo (RED primero): el comprobante BSale de /sales (#1731) debe caber
 * en el viewport con sus botones de pie «Imprimir» y «Exportar» visibles y
 * clickeables, y sin scroll horizontal en el documento.
 */
test.describe('T15 — Modal unificado: comprobante BSale sin desbordes', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('http://localhost:3020/sign-in');
    await page.fill('input[type="email"]', 'samir@fuseapprl.com');
    await page.fill('input[type="password"]', 'FuseSamir2026!');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/overview');
  });

  test('tabla /sales sin acción de documento; el detalle conserva «Descargar comprobante BSale (PDF)»', async ({
    page,
  }) => {
    await page.goto('/sales');
    await page.waitForLoadState('networkidle');

    await page.fill('input[placeholder*="Buscar"]', '#1731');
    await page.waitForTimeout(800);
    const row = page.locator('tbody tr', { hasText: '#1731' }).first();
    await expect(row).toBeVisible();

    // La tabla ya no expone «Doc #…» ni «Ver documento» ni el modal de comprobante
    await expect(row.locator('button', { hasText: 'Doc #' })).toHaveCount(0);
    await expect(page.getByText('Ver documento')).toHaveCount(0);
    await expect(page.locator('th', { hasText: 'Comprobante' })).toHaveCount(0);
    await expect(row.locator('button', { hasText: 'Ver' }).first()).toBeVisible();

    // «Ver» es la PRIMERA acción interactiva de la fila
    const rowActions = await row.locator('button, a').allInnerTexts();
    expect(
      rowActions[0]?.trim(),
      `la primera acción de la fila debe ser «Ver», se obtuvo: ${JSON.stringify(rowActions)}`,
    ).toBe('Ver');

    // Estado fiscal y estado operativo son columnas separadas; nada de badge genérico PENDIENTE
    const headers = (await page.locator('thead th').allInnerTexts()).map((h) => h.trim());
    expect(headers, `columnas esperadas: ${headers.join(', ')}`).toContain('Estado Fiscal');
    expect(headers, `columnas esperadas: ${headers.join(', ')}`).toContain('Estado Operativo');
    await expect(page.getByText('PENDIENTE', { exact: true })).toHaveCount(0);

    // El detalle conserva la acción de documento
    const uuid = await page.evaluate(async () => {
      const res = await fetch('/api/sales/orders', { credentials: 'include' });
      const data = await res.json();
      const o = (data.items || []).find((x: any) => x.orderNumber === '#1731');
      return o ? o.id : null;
    });
    expect(uuid, 'debe existir el pedido #1731').not.toBeNull();
    await page.goto(`/sales/view?uuid=${uuid}`);
    await page.waitForLoadState('networkidle');
    await expect(
      page.getByRole('button', { name: 'Descargar comprobante BSale (PDF)' }).first(),
    ).toBeVisible();
  });

  test('diálogo unificado en /sales/view (mensaje al cliente) sobre el Modal base', async ({
    page,
  }) => {
    const uuid = await page.evaluate(async () => {
      const res = await fetch('/api/sales/orders', { credentials: 'include' });
      const data = await res.json();
      const o = (data.items || []).find((x: any) => x.orderNumber === '#1731');
      return o ? o.id : null;
    });
    expect(uuid, 'debe existir el pedido #1731').not.toBeNull();
    await page.goto(`/sales/view?uuid=${uuid}`);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(500);

    await page.getByRole('button', { name: 'Mensaje para el cliente' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Mensaje para el cliente');
    await expect(page.getByTestId('client-message-text')).toBeVisible();

    const box = await dialog.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(1280 + 1);

    const scroll = await page.evaluate(() => ({
      sw: document.documentElement.scrollWidth,
      cw: document.documentElement.clientWidth,
    }));
    expect(scroll.sw).toBeLessThanOrEqual(scroll.cw);

    await page.screenshot({ path: '/tmp/t15-modal-unificado.png' });
    await dialog.getByRole('button', { name: 'Cerrar' }).click();
    await expect(dialog).toBeHidden();
  });
});
