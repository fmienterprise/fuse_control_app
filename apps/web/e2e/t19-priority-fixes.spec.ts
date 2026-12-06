import { test, expect, Page } from '@playwright/test';
import { execSync } from 'node:child_process';

/**
 * T19 — PRIORITY FIX BUNDLE (feedback del usuario sobre las capturas de la demo):
 *
 *  (a) Rótulo 4×6: el botón «Imprimir rótulo» vive en el PIE FIJO del modal
 *      (nunca bajo el pliegue) y la etiqueta imprime la guía REAL cuando existe
 *      (guía + código de barras Code39 de la guía); «pendiente» solo si no hay.
 *  (b) Consistencia de courier: con Olva elegido, la FICHA y la COTIZACIÓN
 *      muestran datos de Olva (bulto/tarifa de la calculadora real) — ni una
 *      mención a Shalom.
 *  (c) Fase 4 (Documento de la courier): el hero ofrece la acción real
 *      «Emitir guía con Olva» y, con la respuesta de emit-guide stubbeada, la
 *      fase AVANZA (4 → 6).
 *  (d) «Registrar guía manual»: NO disponible en la fase 1; disponible cuando
 *      el pedido llega a la fase de la courier (tras confirmar la cotización).
 *  (e) Cero jerga técnica en la UI renderizada: ningún texto «HU-xx».
 *  (f) Timeline del envío → «Seguimiento del envío»: eventos reales de la
 *      courier cuando los devuelve y, sin datos, la tarjeta SIGUE visible
 *      con su estado vacío honesto (T22: la tarjeta nunca se oculta).
 *
 * Reglas: los casos (c)/(d)/(f) preparan su estado con SQL plano y lo
 * restituyen (patrón de sales-flow-actions.spec.ts); (c) STUBBEA la respuesta
 * de emit-guide y de GET /api/sales/orders, por lo que NO emite guías reales.
 */

const psql = (sql: string): void => {
  execSync(
    `docker exec fuse-postgres psql -U postgres -d fuse_control_db -c ${JSON.stringify(sql)}`,
    { stdio: 'ignore' },
  );
};

const psqlValue = (sql: string): string =>
  execSync(
    `docker exec fuse-postgres psql -U postgres -d fuse_control_db -t -A -c ${JSON.stringify(sql)}`,
    { encoding: 'utf8' },
  ).trim();

interface FlowCols {
  flow: string;
  carrier: string;
  guide: string;
  /**
   * PIN/source/emitted/DOCUMENTO/ose: el snapshot de guía es COMPLETO porque
   * el PDF courier es irrecoverable (DATA LOSS #1731): nada lo nula y todo
   * se devuelve íntegro en afterAll.
   */
  security: string;
  source: string;
  emitted: string;
  document: string;
  oseId: string;
  bulto: string;
  zona: string;
  tariff: string;
}

const readFlowCols = (orderNumber: string): FlowCols => {
  const out = execSync(
    `docker exec fuse-postgres psql -U postgres -d fuse_control_db -t -A -F'|' -c ${JSON.stringify(
      `SELECT COALESCE(shipping_flow_state,''), COALESCE(shipping_carrier,''), ` +
        `COALESCE(shipping_guide_number,''), COALESCE(shipping_security_code,''), ` +
        `COALESCE(shipping_emission_source,''), COALESCE(shipping_emitted_at::text,''), ` +
        `COALESCE(shipping_document_url,''), COALESCE(shipping_ose_id,''), ` +
        `COALESCE(quote_bulto,''), ` +
        `COALESCE(quote_zona,''), COALESCE(quote_tariff_pen,'') ` +
        `FROM orders_journal WHERE "orderNumber"='${orderNumber}'`,
    )}`,
    { encoding: 'utf8' },
  ).trim();
  const [
    flow = '',
    carrier = '',
    guide = '',
    security = '',
    source = '',
    emitted = '',
    document = '',
    oseId = '',
    bulto = '',
    zona = '',
    tariff = '',
  ] = out.split('|');
  return { flow, carrier, guide, security, source, emitted, document, oseId, bulto, zona, tariff };
};

const lit = (v: string) => (v ? `'${v.replace(/'/g, "''")}'` : 'NULL');

const writeFlowCols = (orderNumber: string, c: FlowCols) => {
  psql(
    `UPDATE orders_journal SET shipping_flow_state=${lit(c.flow)}, ` +
      `shipping_carrier=${lit(c.carrier)}, shipping_guide_number=${lit(c.guide)}, ` +
      `shipping_security_code=${lit(c.security)}, shipping_emission_source=${lit(c.source)}, ` +
      `shipping_emitted_at=${lit(c.emitted)}, shipping_document_url=${lit(c.document)}, ` +
      `shipping_ose_id=${lit(c.oseId)}, ` +
      `quote_bulto=${lit(c.bulto)}, quote_zona=${lit(c.zona)}, quote_tariff_pen=${lit(c.tariff)} ` +
      `WHERE "orderNumber"='${orderNumber}'`,
  );
};

/** Estado inicial que necesitan los casos (se restaura en afterAll). */
const PRISTINE: Record<string, FlowCols> = {};

const login = async (page: Page): Promise<void> => {
  await page.goto('/sign-in');
  await page.fill('input[type="email"]', 'samir@fuseapprl.com');
  await page.fill('input[type="password"]', 'FuseSamir2026!');
  await page.click('button[type="submit"]');
  await page.waitForURL('**/overview');
};

const getOrder = (page: Page, orderNumber: string) =>
  page.evaluate(async (num) => {
    const res = await fetch('/api/sales/orders', { credentials: 'include' });
    const data = await res.json();
    return (data.items || []).find((x: any) => x.orderNumber === num) || null;
  }, orderNumber);

const openOrderView = async (page: Page, orderNumber: string) => {
  const order = await getOrder(page, orderNumber);
  expect(order, `debe existir el pedido ${orderNumber}`).not.toBeNull();
  await page.goto(`/sales/view?uuid=${order.id}`);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(600);
  return order;
};

/** Amplía el viewport a la altura real del panel (scroll interno) y captura. */
const shotPanel = async (page: Page, path: string): Promise<void> => {
  const contentHeight = await page.evaluate(() => {
    const el = document.querySelector('div.flex-1.overflow-y-auto');
    return el ? el.scrollHeight : 0;
  });
  if (contentHeight > 0) {
    await page.setViewportSize({ width: 1440, height: Math.min(contentHeight + 10, 4200) });
    await page.waitForTimeout(500);
  }
  await page.screenshot({ path });
  await page.setViewportSize({ width: 1280, height: 720 });
};

test.beforeAll(() => {
  // #1728 — fase 1 (cotización sin confirmar) para (b) y (d)
  PRISTINE['#1728'] = readFlowCols('#1728');
  psql(
    `UPDATE orders_journal SET shipping_flow_state=NULL, shipping_carrier=NULL, ` +
      `shipping_guide_number=NULL, quote_bulto=NULL, quote_zona=NULL, quote_tariff_pen=NULL ` +
      `WHERE "orderNumber"='#1728'`,
  );
  // #1732 — fase 4 (cotización confirmada, sin guía, courier Olva) para (c) y (d)
  PRISTINE['#1732'] = readFlowCols('#1732');
  psql(
    `UPDATE orders_journal SET shipping_flow_state='QUOTE_CONFIRMED', shipping_carrier='olva', ` +
      `shipping_guide_number=NULL WHERE "orderNumber"='#1732'`,
  );
  // #1727 — DESPACHADO con guía real para (f) seguimiento
  PRISTINE['#1727'] = readFlowCols('#1727');
  psql(
    `UPDATE orders_journal SET shipping_flow_state='DISPATCHED' WHERE "orderNumber"='#1727'`,
  );
  // #1731 — T22 (Option C): tiene HOY una guía REAL de la courier; el caso (a)
  // necesita el estado «pendiente» del rótulo, así que se oculta SOLO durante
  // este spec y `afterAll` la devuelve con writeFlowCols (BD intacta).
  PRISTINE['#1731'] = readFlowCols('#1731');
  psql(
    `UPDATE orders_journal SET shipping_guide_number=NULL WHERE "orderNumber"='#1731'`,
  );
});

test.afterAll(() => {
  for (const [orderNumber, cols] of Object.entries(PRISTINE)) {
    try {
      writeFlowCols(orderNumber, cols);
    } catch {
      // best-effort: sin BD no hay nada que restaurar
    }
  }
  // GUARD: el documento courier de #1731 debe volver ÍNTEGRO; si no, el
  // suite FALLA en lugar de silenciar una pérdida irreversible.
  const pristine1731 = PRISTINE['#1731'];
  if (pristine1731?.guide) {
    try {
      const after = readFlowCols('#1731');
      if (
        after.guide !== pristine1731.guide ||
        after.document !== pristine1731.document
      ) {
        throw new Error(
          `GUARD: columnas de guía de #1731 no restauradas ` +
            `(guía ${pristine1731.guide} → ${after.guide || 'NULL'}; ` +
            `documento ${pristine1731.document.length} → ${after.document.length} chars)`,
        );
      }
    } catch (err: any) {
      if (String(err?.message || '').startsWith('GUARD:')) throw err;
    }
  }
});

test.beforeEach(async ({ page }) => {
  await login(page);
});

test.describe('T19 · Prioridades del usuario sobre las capturas de la demo', () => {
  test('(a) Rótulo: «Imprimir rótulo» SIEMPRE visible en el pie fijo + guía REAL con su código de barras', async ({
    page,
  }) => {
    const order = await openOrderView(page, '#1727');
    expect(order.shippingGuideNumber, '#1727 debe tener guía real').toBeTruthy();
    const guide = String(order.shippingGuideNumber);

    await page.getByTestId('btn-rotulo').click();
    const rotulo = page.getByTestId('rotulo-dialog');
    await expect(rotulo).toBeVisible();

    // El botón vive en el <footer> del Modal (el contenido scrollea, el pie no)
    const printBtn = rotulo.getByTestId('print-rotulo');
    await expect(printBtn).toBeVisible();
    await expect(printBtn).toHaveText(/Imprimir rótulo/);
    await expect(rotulo.locator('footer').getByTestId('print-rotulo')).toBeVisible();
    await expect(printBtn, 'el botón debe estar sin hacer scroll (nunca bajo el pliegue)').toBeInViewport();

    // La etiqueta imprime la guía REAL + su código de barras Code39
    await expect(rotulo).toContainText(`Guía: ${guide}`);
    const barcodes = rotulo.locator('svg[data-barcode="code39"]');
    const labels: string[] = [];
    for (let i = 0; i < (await barcodes.count()); i++) {
      labels.push((await barcodes.nth(i).getAttribute('aria-label')) || '');
    }
    expect(
      labels.some((l) => l.includes(guide)),
      `un código de barras debe representar la guía real ${guide} (labels: ${labels.join(' | ')})`,
    ).toBe(true);

    await page.screenshot({ path: '/tmp/t19-rotulo.png' });

    await rotulo.getByRole('button', { name: 'Cerrar' }).click();
    await expect(rotulo).toBeHidden();

    // Sin guía (#1731) la etiqueta queda «pendiente» — nunca una guía inventada
    await openOrderView(page, '#1731');
    await page.getByTestId('btn-rotulo').click();
    const pending = page.getByTestId('rotulo-dialog');
    await expect(pending).toContainText('Guía: pendiente');
    expect(await pending.innerText(), 'sin guía no se imprime ningún número').not.toMatch(
      /Guía: \d{5,}/,
    );
    await pending.getByRole('button', { name: 'Cerrar' }).click();
  });

  test('(b) Con Olva elegido, la ficha y la cotización muestran datos de Olva (cero menciones a Shalom)', async ({
    page,
  }) => {
    const order = await openOrderView(page, '#1728');
    expect(order.shippingFlowState, '#1728 arranca en fase 1').toBeNull();

    const courierSelect = page.getByTestId('courier-select');
    await expect(courierSelect).toBeVisible();
    await courierSelect.selectOption('olva');
    await expect(courierSelect).toHaveValue('olva');

    // Tarifa oficial OLVA · Caja XS · Lima/Callao (calculadora real §4)
    const quote = page.getByTestId('quote-amount');
    await expect(quote).toHaveText('S/ 13.00 – 16.00');

    const ficha = page.locator('section[aria-label="Ficha del envío"]');
    await expect(ficha).toBeVisible();
    const fichaText = await ficha.innerText();
    expect(fichaText.toLowerCase(), 'la ficha no puede citar a Shalom con Olva elegido').not.toContain(
      'shalom',
    );
    expect(fichaText).toContain('Olva Courier');
    expect(fichaText, 'el flete debe ser la tarifa oficial del courier elegido').toContain(
      'S/ 13.00 – 16.00',
    );
    expect(fichaText, 'sin datos fabricados de bulto/peso').not.toContain('0.6 kg');

    // La zona de cotización tampoco nombra a la courier no elegida (se excluye
    // el propio selector, que por definición lista las couriers disponibles)
    const quoteZoneText = await page
      .getByTestId('envio-quote-controls')
      .evaluate((el) => {
        const clone = el.cloneNode(true) as HTMLElement;
        clone.querySelectorAll('select, option').forEach((n) => n.remove());
        return (clone.innerText || '').toLowerCase();
      });
    expect(quoteZoneText, 'la cotización no puede citar a Shalom con Olva elegido').not.toContain(
      'shalom',
    );

    await shotPanel(page, '/tmp/t19-courier-consistencia.png');
  });

  test('(c) Fase 4 ofrece «Emitir guía con Olva» y, al confirmar, la fase AVANZA (stub emit-guide)', async ({
    page,
  }) => {
    let emittedGuide: string | null = null;

    // Stub de POST /api/shipping/shipments/:orderNumber/emit-guide (respuesta real
    // del endpoint, sin tocar la courier) + espejo de la guía en GET /api/sales/orders
    // para que el panel refresque la fase como lo haría con una guía persistida.
    await page.route('**/api/shipping/shipments/*/emit-guide', async (route) => {
      expect(route.request().method()).toBe('POST');
      emittedGuide = 'TEST-EMIT-T19';
      await route.fulfill({
        json: {
          success: true,
          carrier: 'olva',
          guideNumber: 'TEST-EMIT-T19',
          persisted: true,
          emissionSource: 'courier_api',
          paymentMode: 'PREPAID',
          orderNumber: '#1732',
        },
      });
    });
    await page.route('**/api/sales/orders', async (route) => {
      const res = await route.fetch();
      const data = await res.json();
      if (emittedGuide) {
        for (const item of data.items || []) {
          if (item.orderNumber === '#1732') {
            item.shippingGuideNumber = emittedGuide;
            item.shippingFlowState = 'QUOTE_CONFIRMED';
          }
        }
      }
      await route.fulfill({ json: data });
    });

    await openOrderView(page, '#1732');
    // #1732 está preparado por el spec con courier OLVA → 6 fases sin PIN
    await expect(page.getByTestId('hero-phase')).toContainText(
      'Fase 4 de 6 · Documento de la courier',
    );

    const hero = page.getByTestId('sales-hero-action');
    await expect(hero, 'la fase 4 debe ofrecer la acción real de emisión').toHaveText(
      'Emitir guía con Olva',
    );
    await expect(hero).toBeEnabled();
    await expect(page.getByTestId('hero-cta-reason')).toContainText('Olva');

    await page.screenshot({ path: '/tmp/t19-fase4.png' });

    await hero.click();
    const confirm = page.getByRole('dialog').filter({ hasText: 'Emitir guía con Olva' });
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText('#1732');
    await expect(confirm).toContainText('¿Confirmar?');
    await expect(page.getByTestId('hero-phase')).toContainText('Fase 4 de 6'); // aún sin avanzar

    await confirm.getByRole('button', { name: 'Emitir guía con Olva' }).click();

    await expect(page.getByTestId('hero-phase')).toContainText(
      'Fase 5 de 6 · Alistar pedido',
      { timeout: 20000 },
    );
    await expect(hero).toHaveText('Alistar pedido');
    await expect(page.getByTestId('emit-guide-result')).toContainText('TEST-EMIT-T19');
    expect(emittedGuide, 'el endpoint de emisión fue invocado').toBe('TEST-EMIT-T19');
  });

  test('(d) «Registrar guía manual»: NO en la fase 1 · SÍ en la fase de la courier', async ({
    page,
  }) => {
    // Fase 1 (cotización sin confirmar): el respaldo manual NO está disponible
    await openOrderView(page, '#1728');
    await expect(page.getByTestId('hero-phase')).toContainText('Fase 1 de 6 · Elegir courier');
    const early = page.getByTestId('btn-register-guide');
    await expect(early, 'en fase 1 no se puede registrar una guía').toBeDisabled();
    await expect(page.getByTestId('btn-register-guide-reason')).toContainText('fase de la courier');

    // Fase 4 (documento de la courier, sin guía): SÍ está disponible
    await openOrderView(page, '#1732');
    await expect(page.getByTestId('hero-phase')).toContainText(
      'Fase 4 de 6 · Documento de la courier',
    );
    const ready = page.getByTestId('btn-register-guide');
    await expect(ready, 'en la fase de la courier el respaldo manual está disponible').toBeEnabled();

    // Con guía ya emitida (#1727) sigue deshabilitado con su motivo
    await openOrderView(page, '#1727');
    await expect(page.getByTestId('btn-register-guide')).toBeDisabled();
    await expect(page.getByTestId('btn-register-guide-reason')).toContainText(
      String((await getOrder(page, '#1727')).shippingGuideNumber),
    );
  });

  test('(e) Cero jerga técnica en la UI renderizada: ningún «HU-xx» ni códigos de auditoría', async ({
    page,
  }) => {
    const assertNoJargon = async (where: string) => {
      const text = await page.locator('body').innerText();
      expect(text, `${where} no debe contener códigos HU-xx`).not.toMatch(/HU-\d+/);
      expect(text, `${where} no debe exponer códigos de auditoría`).not.toMatch(
        /GUIDE_REGISTERED_MANUALLY|GUIDE_EMITTED/,
      );
    };

    for (const orderNumber of ['#1725', '#1727', '#1731']) {
      await openOrderView(page, orderNumber);
      await assertNoJargon(`detalle ${orderNumber}`);

      await page.getByRole('button', { name: 'Ver historial de esta venta' }).click();
      const hist = page.getByTestId('hist-dialog');
      await expect(hist).toBeVisible();
      await assertNoJargon(`historial ${orderNumber}`);
      await hist.getByRole('button', { name: 'Cerrar' }).click();
    }

    // Diálogo de registro manual (fase de la courier) con su confirmación
    await openOrderView(page, '#1732');
    const registerBtn = page.getByTestId('btn-register-guide');
    await expect(registerBtn).toBeEnabled();
    await registerBtn.click();
    const dialog = page.getByRole('dialog').filter({ hasText: 'Registrar guía manual' });
    await expect(dialog).toBeVisible();
    await assertNoJargon('diálogo de registro manual');
    await page.getByTestId('register-guide-number').fill('T19-JARGON-0001');
    await page.getByTestId('register-guide-next').click();
    const confirm = page.getByRole('dialog').filter({ hasText: 'Confirmar registro' });
    await expect(confirm).toBeVisible();
    await assertNoJargon('confirmación de registro manual');
    await confirm.getByRole('button', { name: 'Cancelar' }).click();
    await dialog.getByRole('button', { name: 'Cancelar' }).click();
  });

  test('(f) Timeline del envío → «Seguimiento del envío»: eventos reales o vacío honesto (tarjeta SIEMPRE visible)', async ({
    page,
  }) => {
    const trackingUrl = '**/api/shipping/shipments/*/tracking';
    const realEvents = {
      available: true,
      orderNumber: '#1727',
      carrier: 'olva',
      guideNumber: '46003610-26',
      status: 'in_transit',
      statusLabel: 'En camino al destino',
      estimatedDelivery: '2026-11-23T08:30:00-05:00',
      events: [
        {
          at: '2026-11-22T09:45:00-05:00',
          description: 'Carga despachada hacia Chiclayo',
          location: 'PANAMERICANA NORTE',
        },
        {
          at: '2026-11-22T14:20:00-05:00',
          description: 'En tránsito hacia la sede destino',
          location: 'TRUJILLO',
        },
      ],
    };

    // 1) La courier SÍ devuelve seguimiento → la tarjeta se pinta con eventos reales
    await page.route(trackingUrl, (route) => route.fulfill({ json: realEvents }));
    await openOrderView(page, '#1727');
    await expect(page.getByTestId('hero-phase')).toContainText('6 de 6');

    const card = page.locator('section[aria-label="Seguimiento del envío"]');
    await expect(card, 'con datos reales la tarjeta de seguimiento se muestra').toBeVisible({
      timeout: 15000,
    });
    await expect(card).toContainText('En camino al destino');
    await expect(card).toContainText('Carga despachada hacia Chiclayo');
    await expect(card).toContainText('TRUJILLO');
    expect(
      await page.locator('body').innerText(),
      'sin el placeholder muerto de siempre',
    ).not.toContain('Los eventos del courier aparecen al emitir la guía');

    await card.screenshot({ path: '/tmp/t19-timeline.png' });

    // 2) La courier NO devuelve datos → la tarjeta SIGUE VISIBLE (T22) con
    //    su estado vacío honesto — nunca un placeholder muerto, nunca oculta
    await page.unroute(trackingUrl);
    await page.route(trackingUrl, (route) =>
      route.fulfill({
        json: {
          available: false,
          orderNumber: '#1727',
          reason: 'sin_datos_de_la_courier',
        },
      }),
    );
    await page.reload();
    await page.waitForLoadState('networkidle');
    const emptyCard = page.locator('section[aria-label="Seguimiento del envío"]');
    await expect(
      emptyCard,
      'sin datos reales la tarjeta de seguimiento NO desaparece (T22)',
    ).toBeVisible();
    await expect(emptyCard.getByTestId('tracking-empty')).toHaveText(
      'Aún sin eventos del courier',
    );
    expect(await page.locator('body').innerText()).not.toContain(
      'Los eventos del courier aparecen al emitir la guía',
    );
  });

  test('(g) T19b — «Emitir guía con Olva» en #1732: el backend emite con OLVA (jamás con Shalom)', async ({
    page,
  }) => {
    // Emisión REAL contra la courier: el registro oficial de Olva crea un
    // envío de verdad, así que solo se hace UNA VEZ por entorno (la evidencia
    // queda en audit_logs + en la captura); después de la primera vez el caso
    // se salta para no repetir envíos reales en cada corrida.
    test.setTimeout(150000);
    const previous = psqlValue(
      `SELECT count(*) FROM audit_logs WHERE "actionCode"='GUIDE_EMITTED' ` +
        `AND "payloadDiff"->>'orderNumber'='#1732'`,
    );
    test.skip(
      Number(previous) > 0,
      'ya se emitió una guía real de Olva para #1732 en esta BD (evidencia capturada en /tmp/t19b-carrier-fix.png): no se repite el envío real',
    );

    await openOrderView(page, '#1732');
    const hero = page.getByTestId('sales-hero-action');
    await expect(hero).toHaveText('Emitir guía con Olva');
    await page.screenshot({ path: '/tmp/t19b-carrier-fix-hero.png' });

    await hero.click();
    const confirm = page.getByRole('dialog').filter({ hasText: 'Emitir guía con Olva' });
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText('#1732');
    await confirm.getByRole('button', { name: 'Emitir guía con Olva' }).click();

    const chip = page.getByTestId('emit-guide-result');
    const error = page.getByTestId('hero-action-error');
    await expect(chip.or(error).first(), 'debe haber chip de éxito o error honesto').toBeVisible({
      timeout: 120000,
    });

    const outcome = (await chip.count()) > 0 ? await chip.innerText() : await error.innerText();
    expect(outcome, 'el resultado debe ser de Olva, jamás de Shalom').not.toMatch(/Shalom/i);
    expect(
      outcome,
      'resultado: guía de Olva emitida o error honesto de la courier',
    ).toMatch(/Guía emitida|OLVA|HTTP|guía/i);

    await shotPanel(page, '/tmp/t19b-carrier-fix.png');
  });

  test('(h) T19b — si el request pide otra courier que la cotizada → 400 honesto y NO se emite', async ({
    page,
  }) => {
    // Prueba REAL del backend sin efectos secundarios: #1732 está cotizado con
    // Olva, así que pedir Shalom debe ser rechazado ANTES de tocar cualquier
    // courier (regla 2 de T19b) y sin persistir nada.
    await openOrderView(page, '#1732');

    const result = await page.evaluate(async () => {
      const res = await fetch('/api/shipping/shipments/%231732/emit-guide', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ carrier: 'shalom' }),
      });
      return { status: res.status, body: await res.json().catch(() => null) };
    });

    expect(result.status, 'conflicto courier → 400 (nunca emitir con la equivocada)').toBe(400);
    const message = String(result.body?.message ?? JSON.stringify(result.body));
    expect(message, 'el 400 debe nombrar ambas couriers sin elegir una en silencio').toContain(
      'Olva',
    );
    expect(message).toContain('Shalom');
    expect(message).toContain('#1732');

    // …y no se persistió ninguna guía por ese intento
    const order = await getOrder(page, '#1732');
    expect(order.shippingGuideNumber).toBeNull();
    expect(order.shippingCarrier).toBe('olva');
  });
});
