import { test, expect, Page } from '@playwright/test';

/**
 * T26 — Aviso de BULTO en «Seguimiento del envío» (/sales/view):
 *
 *  (1) sendable:false → bloque VISIBLE `role="alert"` con el veredicto de la
 *      API VERBATIM + la categoría máxima («La ruta admite hasta…») + las
 *      tres decisiones del EQUIPO como botones de texto inertes. Al hacer
 *      clic NO cambia agencia ni courier y NO registra guía: cero auto-ruteo.
 *  (2) sendable:true → línea tranquila «Bulto: Caja M (20×25×15 cm / 0.8 kg)
 *      — la ruta lo admite» con la categoría máxima sutil debajo.
 *  (3) sin datos reales → estado vacío honesto («Bulto: pendiente» / nada):
 *      NUNCA una medida inventada.
 *
 * El mock usa la RESPUESTA REAL de GET /api/shipping/shipments (se consulta a
 * la API viva y solo se pisa el `boxFit` del pedido elegido con el DTO T26
 * verbatim de abajo); el resto de las fichas sigue siendo dato real.
 */

const VERDICT =
  'Tu bulto de 25 × 8 × 30 cm no cabe en ninguna categoría que admita esta ruta: decide con tu equipo — otra sucursal, otra courier o registra la guía manualmente';
const MAX_MESSAGE = 'La ruta admite hasta Caja M (24×30×20 cm / 5 kg)';

/** DTO T26 verbatim — bulto NO enviado por la ruta (sobre el bulto por defecto). */
const NOT_SENDABLE_BOXFIT = {
  box: { width: 25, height: 8, length: 30, weight: 0.8, source: 'default_package', tier: null },
  route: { origin: 175, destiny: 14, known: true },
  maxCategoryOnRoute: {
    id: 1093,
    title: 'Caja Paquete M',
    label: 'Caja M',
    limitsCmKg: { widthCm: 24, heightCm: 30, lengthCm: 20, weightKg: 5 },
  },
  selectedCategory: null,
  sendable: false,
  message: MAX_MESSAGE,
  verdict: VERDICT,
  reason: null,
};

/** DTO T26 verbatim — bulto que SÍ cabe en la ruta (Caja M cotizada). */
const SENDABLE_BOXFIT = {
  box: { width: 20, height: 25, length: 15, weight: 0.8, source: 'quoted_tier', tier: 'Caja M' },
  route: { origin: 175, destiny: 8, known: true },
  maxCategoryOnRoute: {
    id: 1093,
    title: 'Caja Paquete M',
    label: 'Caja M',
    limitsCmKg: { widthCm: 24, heightCm: 30, lengthCm: 20, weightKg: 5 },
  },
  selectedCategory: {
    id: 1093,
    title: 'Caja Paquete M',
    label: 'Caja M',
    limitsCmKg: { widthCm: 24, heightCm: 30, lengthCm: 20, weightKg: 5 },
  },
  sendable: true,
  message: MAX_MESSAGE,
  verdict: null,
  reason: null,
};

const login = async (page: Page): Promise<void> => {
  await page.goto('/sign-in');
  await page.fill('input[type="email"]', 'samir@fuseapprl.com');
  await page.fill('input[type="password"]', 'FuseSamir2026!');
  await page.click('button[type="submit"]');
  await page.waitForURL('**/overview');
};

const openOrderView = async (page: Page, orderNumber: string): Promise<void> => {
  const uuid = await page.evaluate(async (num) => {
    const res = await fetch('/api/sales/orders', { credentials: 'include' });
    const data = await res.json();
    const o = (data.items || []).find((x: any) => x.orderNumber === num);
    return o ? o.id : null;
  }, orderNumber);
  expect(uuid, `debe existir el pedido ${orderNumber}`).not.toBeNull();
  await page.goto(`/sales/view?uuid=${uuid}`);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(500);
};

/**
 * Pisa SOLO el `boxFit` de un pedido sobre la respuesta REAL de
 * GET /api/shipping/shipments (shape real de la API, sin inventar fichas).
 */
const stubBoxFit = async (page: Page, orderNumber: string, boxFit: unknown): Promise<void> => {
  const real: any = await page.evaluate(async () => {
    const res = await fetch('/api/shipping/shipments', { credentials: 'include' });
    return await res.json();
  });
  const items: any[] = real?.items || [];
  expect(
    items.find((i) => i.orderNumber === orderNumber),
    `debe existir el envío real de ${orderNumber}`,
  ).toBeTruthy();
  const patched = {
    ...real,
    items: items.map((i) => (i.orderNumber === orderNumber ? { ...i, boxFit } : i)),
  };
  await page.route('**/api/shipping/shipments', (route) => route.fulfill({ json: patched }));
};

/** Todo endpoint que podría mutar agencia/courier/guía queda REGISTRADO. */
const watchMutations = async (page: Page): Promise<string[]> => {
  const hits: string[] = [];
  await page.route('**/api/shipping/shipments/change-destination', (route) => {
    hits.push('change-destination');
    return route.continue();
  });
  await page.route('**/api/shipping/shipments/*/register-guide', (route) => {
    hits.push('register-guide');
    return route.continue();
  });
  // Solo ESCRITURAS a la courier (los GET de estado de sesión son de arranque
  // del panel y no son mutaciones de ruta/pago).
  await page.route('**/api/shipping/couriers/**', (route) => {
    const method = route.request().method();
    if (method !== 'GET' && method !== 'HEAD') {
      hits.push(`courier:${method} ${route.request().url()}`);
    }
    return route.continue();
  });
  return hits;
};

test('T26 · sendable=false → role=alert con el veredicto verbatim y las decisiones del equipo SIN auto-ruteo', async ({
  page,
}) => {
  test.setTimeout(120000);
  await login(page);
  const mutations = await watchMutations(page);
  await stubBoxFit(page, '#1729', NOT_SENDABLE_BOXFIT);
  await openOrderView(page, '#1729');

  const track = page.locator('section[aria-label="Seguimiento del envío"]');
  await expect(track, 'la tarjeta de seguimiento nunca se oculta').toBeVisible();

  // (1) Advertencia VISIBLE: role=alert + veredicto VERBATIM + categoría máxima
  const alert = track.locator('[role="alert"][data-testid="boxfit-warning"]');
  await expect(alert, 'sendable=false debe pintar la advertencia').toBeVisible();
  await expect(alert.getByTestId('boxfit-verdict')).toHaveText(VERDICT);
  await expect(alert.getByTestId('boxfit-message')).toHaveText(MAX_MESSAGE);
  await expect(alert).toContainText(MAX_MESSAGE);
  // Nombres en español llano: cero jerga de la API en la UI
  const alertText = await alert.innerText();
  expect(alertText).not.toContain('boxFit');
  expect(alertText).not.toContain('sendable');
  expect(alertText).not.toContain('verdict');

  // Las tres decisiones existen como botones de TEXTO del equipo
  await expect(alert.getByTestId('boxfit-decision-sucursal')).toHaveText('Otra sucursal');
  await expect(alert.getByTestId('boxfit-decision-courier')).toHaveText('Otra courier');
  await expect(alert.getByTestId('boxfit-decision-manual')).toHaveText('Registrar guía manual');

  const ficha = page.locator('section[aria-label="Ficha del envío"]');
  const fichaBefore = await ficha.innerText();
  // Línea courier·guía de la tarjeta: lo único que probaríamos como "cambio"
  // de ruta (la info del clic SE añade abajo, eso es el feedback esperado).
  const trackCarrierBefore = await track.locator('p').first().innerText();
  await alert.screenshot({ path: '/tmp/t26-boxfit-alerta.png' });

  // Clic en «Otra sucursal» → solo información; NO cambia agencia ni courier
  await alert.getByTestId('boxfit-decision-sucursal').click();
  await expect(alert.getByTestId('boxfit-decision-info')).toContainText(
    'Decisión del equipo: Otra sucursal',
  );
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Clic en «Otra courier» → solo información; NO cambia agencia ni courier
  await alert.getByTestId('boxfit-decision-courier').click();
  await expect(alert.getByTestId('boxfit-decision-info')).toContainText(
    'Decisión del equipo: Otra courier',
  );
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Ficha intacta y línea courier SIN cambios tras los dos clics (jamás auto-rutea)
  expect(await ficha.innerText(), 'la ficha no cambia de courier/agencia').toBe(fichaBefore);
  expect(
    await track.locator('p').first().innerText(),
    'la línea de courier de la tarjeta no cambia',
  ).toBe(trackCarrierBefore);

  // «Registrar guía manual» abre el DIÁLOGO existente (decisión del equipo)
  await alert.getByTestId('boxfit-decision-manual').click();
  await expect(page.getByTestId('register-guide-dialog')).toBeVisible();
  expect(await ficha.innerText(), 'abrir el diálogo no cambia courier/agencia').toBe(fichaBefore);
  expect(mutations, 'cero escrituras de agencia/courier/guía por los chips').toEqual([]);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('register-guide-dialog')).toHaveCount(0);
  expect(await ficha.innerText(), 'cerrar el diálogo no cambia courier/agencia').toBe(fichaBefore);
  expect(mutations, 'cero escrituras tras cerrar el diálogo').toEqual([]);
});

test('T26 · sendable=true → línea tranquila «Bulto: Caja M … — la ruta lo admite» y sin alerta', async ({
  page,
}) => {
  test.setTimeout(120000);
  await login(page);
  const mutations = await watchMutations(page);
  await stubBoxFit(page, '#1732', SENDABLE_BOXFIT);
  await openOrderView(page, '#1732');

  const track = page.locator('section[aria-label="Seguimiento del envío"]');
  await expect(track).toBeVisible();

  const line = track.getByTestId('boxfit-line');
  await expect(line, 'sendable=true debe pintar la línea tranquila').toHaveText(
    'Bulto: Caja M (20×25×15 cm / 0.8 kg) — la ruta lo admite',
  );
  await expect(
    track.locator('[data-testid="boxfit-warning"]'),
    'con bulto enviabile NUNCA hay advertencia',
  ).toHaveCount(0);
  // La categoría máxima se muestra sutil (en español llano)
  await expect(track.getByTestId('boxfit-message')).toHaveText(MAX_MESSAGE);
  await track.screenshot({ path: '/tmp/t26-boxfit-ok.png' });
  expect(mutations, 'sin escrituras con bulto enviabile').toEqual([]);
});

test('T26 · sin datos reales → estado vacío honesto («Bulto: pendiente»), nunca una medida inventada', async ({
  page,
}) => {
  test.setTimeout(120000);
  await login(page);

  // Shalom sin catálogo/ruta → «Bulto: Caja XS — pendiente» (sin dims inventadas)
  await stubBoxFit(page, '#1731', {
    box: { width: 14, height: 16, length: 18, weight: 0.4, source: 'quoted_tier', tier: 'Caja XS' },
    route: { origin: 175, destiny: 41, known: false },
    maxCategoryOnRoute: null,
    selectedCategory: null,
    sendable: null,
    message: null,
    verdict: null,
    reason: 'sin_datos_de_ruta',
  });
  await openOrderView(page, '#1731');
  const track1731 = page.locator('section[aria-label="Seguimiento del envío"]');
  await expect(track1731.getByTestId('boxfit-pending')).toHaveText('Bulto: Caja XS — pendiente');
  await expect(track1731.locator('[data-testid="boxfit-warning"]')).toHaveCount(0);
  await expect(track1731.locator('[data-testid="boxfit-line"]')).toHaveCount(0);

  // Olva no tiene catálogo de categorías → NADA de bulto (jamás una medida)
  await page.unroute('**/api/shipping/shipments');
  await stubBoxFit(page, '#1727', null);
  await openOrderView(page, '#1727');
  const track1727 = page.locator('section[aria-label="Seguimiento del envío"]');
  await expect(track1727).toBeVisible();
  await expect(track1727.locator('[data-testid^="boxfit-"]')).toHaveCount(0);
});
