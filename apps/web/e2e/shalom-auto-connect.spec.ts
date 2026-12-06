import { test, expect, Page } from '@playwright/test';

/**
 * T18c — «Importar sesión Shalom» SIN MODAL (contrato nuevo, decidido por el
 * usuario): el botón NO abre asistente ni diálogo. El clic dispara la captura
 * validada DIRECTAMENTE (POST /api/shipping/couriers/shalom-session/capture):
 *
 *  - ÉXITO → toast fugaz «Sesión lista ✅» (se quita solo a los ~4 s) y la
 *    etiqueta `shalom-session-state` queda en el estado conectado.
 *  - FALLO → toast/alerta honesto con el mensaje REAL del portal; la tarjeta
 *    NUNCA queda en verde.
 *  - En NINGÚN punto del flujo aparece un `role="dialog"` (el asistente con
 *    la jerarquía de opciones ya no forma parte de este flujo).
 *
 * TODO se STUBBEA con page.route: ninguna prueba toca pro.shalom.pe ni
 * ejecuta el script de captura real.
 */
const stubSessionEndpoint = (page: Page, manual: { importedAt: string | null; valid: boolean }) =>
  page.route('**/api/shipping/couriers/session', (route) =>
    route.fulfill({
      json: {
        shalom: {
          configured: true,
          ok: false,
          httpStatus: 401,
          captchaSolverConfigured: false,
          manualSession: { ...manual, importedBy: 'Samir (Dirección FUSE)' },
        },
        olva: { registryToken: { ok: false }, extranet: { ok: false } },
        shopify: { configured: true },
      },
    }),
  );

/**
 * El endpoint de captura tarda un poco (el script real tarda ~1 min).
 * Devuelve el registro de los POST realmente recibidos: es la prueba de que
 * la captura corrió, sin tocar el portal.
 */
const stubCaptureEndpoint = (page: Page, body: Record<string, unknown>, delayMs = 700) => {
  const calls: Array<Record<string, unknown>> = [];
  void page.route('**/api/shipping/couriers/shalom-session/capture', async (route) => {
    calls.push(route.request().postDataJSON());
    await new Promise((r) => setTimeout(r, delayMs));
    return route.fulfill({ json: body });
  });
  return { calls };
};

const openOrderView = async (page: Page, orderNumber: string) => {
  const uuid = await page.evaluate(async (num) => {
    const res = await fetch('/api/sales/orders', { credentials: 'include' });
    const data = await res.json();
    const o = (data.items || []).find((x: any) => x.orderNumber === num);
    return o ? o.id : null;
  }, orderNumber);
  expect(uuid, `debe existir el pedido ${orderNumber}`).not.toBeNull();
  await page.goto(`/sales/view?uuid=${uuid}`);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(400);
};

/** Contrato nuevo: este flujo NUNCA abre un diálogo (ni siquiera durante la captura). */
const expectNoDialog = async (page: Page) => {
  await expect(page.getByRole('dialog')).toHaveCount(0);
};

test.describe('T18c — «Importar sesión Shalom» directo (sin modal)', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('http://localhost:3020/sign-in');
    await page.fill('input[type="email"]', 'samir@fuseapprl.com');
    await page.fill('input[type="password"]', 'FuseSamir2026!');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/overview');
  });

  test('el botón corre la captura directa SIN modal: «Sesión lista ✅» sale como toast y la tarjeta queda conectada', async ({
    page,
  }) => {
    await stubSessionEndpoint(page, { importedAt: null, valid: false });
    const capture = stubCaptureEndpoint(page, {
      ok: true,
      message: 'Sesión lista ✅',
      importedAt: '2026-11-23T16:00:00.000Z',
    });

    await openOrderView(page, '#1731');
    const state = page.getByTestId('shalom-session-state');
    await expect(state).toContainText('sin importar');

    // 1) El clic NO abre ningún diálogo (ya no hay asistente en este flujo)
    await page.getByTestId('btn-import-shalom-session').click();
    await expectNoDialog(page);

    // 2) La captura corre DIRECTA: un solo POST …/capture con { headed: false }
    await expect.poll(() => capture.calls.length).toBe(1);
    expect(capture.calls[0]).toEqual({ headed: false });
    // …y mientras corre sigue sin aparecer un diálogo
    await expectNoDialog(page);

    // 3) Éxito honesto: el toast fugaz de la página muestra «Sesión lista ✅»
    const toast = page.getByTestId('shalom-session-toast');
    await expect(toast).toContainText('Sesión lista ✅', { timeout: 15000 });
    await expect(toast.getByTestId('shalom-auto-result')).toHaveClass(/emerald/);
    await expect(toast.getByTestId('shalom-auto-result')).toHaveText('Sesión lista ✅');

    // 4) La tarjeta pasa al estado conectado
    await expect(state).toContainText('activa desde');

    // 5) El flujo termina sin ningún diálogo
    await expectNoDialog(page);
  });

  test('fallo honesto: el toast muestra el mensaje real del portal y la tarjeta nunca queda en verde', async ({
    page,
  }) => {
    await stubSessionEndpoint(page, { importedAt: null, valid: false });
    const capture = stubCaptureEndpoint(page, {
      ok: false,
      message: 'Verificación de seguridad fallida. Intenta de nuevo.',
      suggestion:
        'Si Shalom rechazó la verificación automática, vuelve a intentarlo con el navegador abierto.',
    });

    await openOrderView(page, '#1731');
    const state = page.getByTestId('shalom-session-state');
    await expect(state).toContainText('sin importar');

    // 1) Click directo: sin diálogo ni asistente
    await page.getByTestId('btn-import-shalom-session').click();
    await expectNoDialog(page);

    // 2) La captura corrió igual (el POST existe, pero el portal rechazó)
    await expect.poll(() => capture.calls.length).toBe(1);
    expect(capture.calls[0]).toEqual({ headed: false });

    // 3) Resultado HONESTO: el motivo real del portal, como alerta (no verde)
    const toast = page.getByTestId('shalom-session-toast');
    await expect(toast).toContainText('Verificación de seguridad fallida. Intenta de nuevo.', {
      timeout: 15000,
    });
    const alert = toast.getByRole('alert');
    await expect(alert).toHaveText('Verificación de seguridad fallida. Intenta de nuevo.');
    await expect(alert).toHaveClass(/#DC2626/);

    // 4) La tarjeta NUNCA se pone en verde sin sesión
    await expect(state).toContainText('sin importar');
    await expectNoDialog(page);

    await page.screenshot({ path: '/tmp/t18c-fallo.png' });
  });

  test('sin asistente en ningún momento: un solo POST, toast efímero (~4 s) y la etiqueta conectada persiste', async ({
    page,
  }) => {
    await stubSessionEndpoint(page, { importedAt: null, valid: false });
    const capture = stubCaptureEndpoint(page, {
      ok: true,
      message: 'Sesión lista ✅',
      importedAt: '2026-11-23T16:00:00.000Z',
    });

    await openOrderView(page, '#1731');
    const state = page.getByTestId('shalom-session-state');
    const button = page.getByTestId('btn-import-shalom-session');
    const toast = page.getByTestId('shalom-session-toast');

    await button.click();
    await expectNoDialog(page);

    await expect.poll(() => capture.calls.length).toBe(1);
    await expect(toast).toContainText('Sesión lista ✅', { timeout: 15000 });
    await expect(state).toContainText('activa desde');
    await expectNoDialog(page);

    // El toast es FUGAZ: se quita solo (lo único que queda es la etiqueta)
    await expect(toast).toHaveCount(0, { timeout: 9000 });
    await expect(state).toContainText('activa desde');

    // Ni el toast ni la reaparición de un asistente disparan otra captura
    expect(capture.calls).toHaveLength(1);
    await expectNoDialog(page);
    await expect(button).toBeEnabled();
  });
});
