import { test, expect, Page } from '@playwright/test';
import { execSync } from 'node:child_process';

/**
 * T22 — Pulido de la tarjeta «Guía · PIN de recojo» (/sales/view), pedido
 * textual del usuario sobre las capturas:
 *
 *  (1) «SI YA SE ACTIVO, MOSTRALO UNOS INSTANTES Y LUEGO QUITARLO»: el éxito
 *      «Sesión lista ✅» es un TOAST fugaz (~4 s) y la tarjeta NO acumula
 *      chips ni la línea de instrucción permanente.
 *  (2) «ESOS 2 BADGES ESTAN MAL COLOCADOS, MUY PEGADOS»: los badges Guía/PIN
 *      se verifican por CAJAS DELIMITADAS (bounding boxes): sin solaparse y
 *      con separación real entre ellos.
 *  (3) «ELIMINASTE EL TIMELINE DEL ENVIO»: la tarjeta «Seguimiento del
 *      envío» SIEMPRE está visible (Olva #1727 y envío Olva #1731 — courier
 *      persistido en T28) con el nombre correcto en español; eventos reales
 *      con fecha cuando la courier los
 *      devuelve (stub del contrato T19) y «Aún sin eventos del courier»
 *      cuando no hay. Nunca se oculta, nunca se inventa un evento.
 *  (4) Ficha honesta: dinero peruano («S/ 22.00») y un bulto real — nunca
 *      «Flete courier: 22» ni «Bulto: — · Provincia».
 *
 * TODO se STUBBEA con page.route: ninguna prueba toca la courier real ni
 * emite guías; los datos de pedido (bulto/flete) son los reales de la BD.
 */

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

/** Separación mínima exigida entre los dos badges (no «muy pegados»). */
const MIN_GAP_PX = 4;

/** SQL plano (patrón de la suite): #1727 debe estar DESPACHADO para que el
 *  panel consulte el seguimiento a la courier. Se fotografía y se restaura. */
const psql = (sql: string): string =>
  execSync(`docker exec fuse-postgres psql -U postgres -d fuse_control_db -t -A -c ${JSON.stringify(sql)}`, {
    encoding: 'utf8',
  }).trim();

let pristineFlow1727 = '';

test.beforeAll(() => {
  pristineFlow1727 = psql(
    `SELECT COALESCE(shipping_flow_state,'') FROM orders_journal WHERE "orderNumber"='#1727'`,
  );
  psql(`UPDATE orders_journal SET shipping_flow_state='DISPATCHED' WHERE "orderNumber"='#1727'`);
});

test.afterAll(() => {
  try {
    psql(
      `UPDATE orders_journal SET shipping_flow_state=${
        pristineFlow1727 ? `'${pristineFlow1727}'` : 'NULL'
      } WHERE "orderNumber"='#1727'`,
    );
  } catch {
    // best-effort: sin BD el propio test ya habría fallado antes
  }
});

test('T22 · toast fugaz de sesión, badges sin solaparse, «Seguimiento del envío» siempre visible y ficha honesta', async ({
  page,
}) => {
  test.setTimeout(120000);
  await login(page);

  // ------------------------------------------------------------------
  // (2) + (4) — Badges de la tarjeta y FICHA en #1732 (cotización real)
  // ------------------------------------------------------------------
  await openOrderView(page, '#1732');
  const guideCard = page.locator('section[aria-label="Guía y PIN"]');
  await expect(guideCard).toBeVisible();

  // Badges Guía/PIN (pendientes o reales): cajas delimitadas comparadas 2D
  const guideBadge = guideCard.locator('[data-testid^="guide-"]').first();
  const pinBadge = guideCard.locator('[data-testid^="pin-"]').first();
  await expect(guideBadge, 'la tarjeta siempre muestra el badge de Guía').toBeVisible();
  await expect(pinBadge, 'la tarjeta siempre muestra el badge de PIN').toBeVisible();

  const a = await guideBadge.boundingBox();
  const b = await pinBadge.boundingBox();
  expect(a && b, 'ambos badges deben tener caja delimitada').not.toBeNull();
  const boxA = a!;
  const boxB = b!;
  const overlaps =
    boxA.x < boxB.x + boxB.width &&
    boxB.x < boxA.x + boxA.width &&
    boxA.y < boxB.y + boxB.height &&
    boxB.y < boxA.y + boxA.height;
  expect(overlaps, 'los badges Guía/PIN no deben solaparse').toBe(false);

  // Misma fila → separación horizontal; distinta fila → separación vertical
  const sameRow = boxA.y < boxB.y + boxB.height && boxB.y < boxA.y + boxA.height;
  const gap = sameRow
    ? Math.max(boxB.x - (boxA.x + boxA.width), boxA.x - (boxB.x + boxB.width))
    : Math.max(boxB.y - (boxA.y + boxA.height), boxA.y - (boxB.y + boxB.height));
  expect(gap, `los badges deben tener separación real (gap ${gap}px < ${MIN_GAP_PX}px)`).toBeGreaterThanOrEqual(
    MIN_GAP_PX,
  );

  // Evidencia de los badges (cajas separadas) y de la ficha honesta
  await guideCard.screenshot({ path: '/tmp/t22-card.png' });

  // Ficha: dinero peruano y bulto con nombre real (o «Sin definir» honesto)
  const ficha = page.locator('section[aria-label="Ficha del envío"]');
  await expect(ficha).toBeVisible();
  const fichaText = await ficha.innerText();
  expect(
    fichaText,
    'el flete debe mostrarse como dinero peruano («S/ 22.00»), nunca crudo',
  ).toMatch(/S\/\s?\d+\.\d{2}/);

  const bultoValue = await ficha.evaluate((el) => {
    const rows = Array.from(el.querySelectorAll('div'));
    const row = rows.find(
      (r) => (r.querySelector('span')?.textContent || '').trim() === 'Bulto',
    );
    const spans = row ? Array.from(row.querySelectorAll('span')) : [];
    return (spans[1]?.textContent || '').trim();
  });
  expect(bultoValue, 'la fila Bulto debe existir en la ficha').not.toBe('');
  expect(bultoValue, 'el bulto nunca puede ser «—»').not.toContain('—');
  await ficha.screenshot({ path: '/tmp/t22-ficha.png' });

  // ------------------------------------------------------------------
  // (1) + (3) — Toast fugaz y «Seguimiento del envío» en #1731 (envío Olva,
  // courier persistido en T28: la tarjeta pinta el courier REAL del pedido)
  // ------------------------------------------------------------------
  await page.route('**/api/shipping/couriers/session', (route) =>
    route.fulfill({
      json: {
        shalom: {
          configured: true,
          ok: false,
          httpStatus: 401,
          manualSession: { importedAt: null, valid: false },
        },
        olva: { registryToken: { ok: false }, extranet: { ok: false } },
      },
    }),
  );
  await page.route('**/api/shipping/couriers/shalom-session/capture', async (route) => {
    await new Promise((r) => setTimeout(r, 600));
    return route.fulfill({
      json: { ok: true, message: 'Sesión lista ✅', importedAt: '2026-11-23T16:00:00.000Z' },
    });
  });
  await page.route('**/api/shipping/shipments/*/tracking', (route) =>
    route.fulfill({
      json: {
        available: false,
        orderNumber: '#1731',
        reason: 'sin_datos_de_la_courier',
      },
    }),
  );

  await openOrderView(page, '#1731');
  const importBtn = page.getByTestId('btn-import-shalom-session');
  await importBtn.click();
  // Contrato nuevo: el botón NUNCA abre un asistente ni ningún diálogo
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // El éxito se ve UNOS INSTANTES (toast) y luego desaparece solo (~4 s)
  const toast = page.getByTestId('shalom-session-toast');
  await expect(toast, 'el éxito «Sesión lista ✅» debe mostrarse como toast').toBeVisible({
    timeout: 15000,
  });
  await expect(toast).toContainText('Sesión lista ✅');
  await expect(toast.getByTestId('shalom-auto-result')).toHaveClass(/emerald/);
  await page.waitForTimeout(1500);
  await expect(toast, 'el toast debe seguir visible unos instantes').toBeVisible();
  await expect(toast, 'el toast se quita solo después de ~4 s').toBeHidden({ timeout: 6000 });
  // La desaparición del toast tampoco reaparece ningún asistente
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // La tarjeta queda mínima: sin la instrucción permanente y sin chips apilados
  const cardText = await guideCard.innerText();
  expect(
    cardText,
    'la instrucción de conexión vive solo en el flujo del botón, jamás permanente en la tarjeta',
  ).not.toContain('FUSE abre Shalom, inicia sesión y guarda la sesión sola.');
  expect(
    await guideCard.locator('[data-testid="shalom-auto-result"]').count(),
    'la tarjeta nunca acumula chips de resultado',
  ).toBe(0);
  await expect(page.getByTestId('shalom-session-state')).toContainText('activa desde');

  // Seguimiento en #1731: SIEMPRE visible, vacío honesto sin eventos
  const track1731 = page.locator('section[aria-label="Seguimiento del envío"]');
  await expect(track1731, 'la tarjeta de seguimiento nunca se oculta (#1731)').toBeVisible();
  await expect(track1731.locator('h2')).toHaveText('Seguimiento del envío');
  // T28 — el courier del pedido es Olva (persistido): la tarjeta lo dice tal
  // cual, sin mencionar a otro courier
  await expect(track1731).toContainText('Olva Courier');
  await expect(track1731.getByTestId('tracking-empty')).toHaveText('Aún sin eventos del courier');

  // ------------------------------------------------------------------
  // (3) — Seguimiento con eventos REALES de la courier en #1727 (Olva)
  // ------------------------------------------------------------------
  await page.unroute('**/api/shipping/shipments/*/tracking');
  await page.route('**/api/shipping/shipments/*/tracking', (route) =>
    route.fulfill({
      json: {
        available: true,
        orderNumber: '#1727',
        carrier: 'olva',
        guideNumber: '46003610-26',
        status: 'in_transit',
        statusLabel: 'En camino al destino',
        events: [
          {
            at: '2026-11-22T09:45:00-05:00',
            description: 'Carga despachada hacia Chiclayo',
            location: 'PANAMERICANA NORTE',
          },
        ],
      },
    }),
  );

  await openOrderView(page, '#1727');
  const track1727 = page.locator('section[aria-label="Seguimiento del envío"]');
  await expect(track1727, 'la tarjeta de seguimiento nunca se oculta (#1727)').toBeVisible({
    timeout: 15000,
  });
  await expect(track1727.locator('h2')).toHaveText('Seguimiento del envío');
  await expect(track1727).toContainText('Olva Courier');
  await expect(track1727).toContainText('Carga despachada hacia Chiclayo');
  const event = track1727.getByTestId('tracking-event').first();
  await expect(event, 'los eventos reales se pintan con su fecha').toContainText(/2026/);

  await track1727.screenshot({ path: '/tmp/t22-seguimiento.png' });
});
