import { test, expect, Page } from '@playwright/test';
import { execSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';

/**
 * T16 — DEMO COMPLETA DEL FLUJO DE VENTA (aceptación del ciclo L15/L16).
 *
 * Tres paseos (walks) con UNA captura por paso en pruebas/demo-flujo-venta/,
 * numeradas en orden de paseo (01…21):
 *
 *   Walk A — RECOJO EN TIENDA (#1725, George Albert Ccapa Chambi):
 *     lista /sales (fecha de compra real) → detalle (datos + productos con
 *     imagen) → observación real (publicar + eliminar con confirmación danger)
 *     → «Confirmar cotización» → «Alistar pedido» (HU-010, nombre) →
 *     «Entregar en mostrador» (HU-008, checkbox DNI) → historial → comprobante
 *     BSale «Doc #65930».
 *
 *   Walk B — ENVÍO POR COURIER (#1727, Fabrizio, guía OLVA REAL 46003610-26):
 *     preselección real (variante 453) → calculadora «Cotizar» con tarifas
 *     oficiales → «Confirmar cotización» → tarjeta Guía·PIN + rótulo 4×6 →
 *     mensaje al cliente → alistado → «Despachar» con la guía REAL →
 *     historial → comprobante BSale «Doc #65928».
 *
 *   Walk C — SHALOM (#1731, captura directa sin modal):
 *     «Importar sesión Shalom» (captura automática con toast de resultado) →
 *     respaldo manual de guía (estado honesto) → estados pendientes «Guía:
 *     pendiente de emisión».
 *
 * Reglas de la demo: datos reales (nunca guías/PIN/números inventados); solo
 * se mutan shipping_flow_state + la observación de demostración (que se borra
 * en el propio paso 4 y se limpia en afterAll). El estado de flujo se
 * reinicia con SQL plano en beforeAll para que la demo sea repetible
 * (patrón de sales-flow-actions.spec.ts).
 */

const SHOT_DIR = '/home/farid/farid_trabajos/proyectos/fuse_app/pruebas/demo-flujo-venta';
const USER_NAME = 'Samir (Dirección FUSE)';
const DEMO_COMMENT = 'Observación de demostración — flujo recojo';
const PREPARER = 'María Quispe';
const OLVA_GUIDE = '46003610-26';
const DEFAULT_VIEWPORT = { width: 1280, height: 720 };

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

/**
 * T28 — columnas de flujo/cotización de UN pedido (las que `resetFlowState`
 * blanquea). Se fotografían ANTES del reset y se devuelven en afterAll: la
 * suite jamás pisa la tarifa real de #1731 (S/ 22.00) ni deja en NULL los
 * flujos de #1725/#1727.
 */
interface FlowCols {
  flow: string;
  responsibleName: string;
  responsibleAt: string;
  bulto: string;
  zona: string;
  tariff: string;
}

const FLOW_SNAPSHOT_ORDERS = ['#1725', '#1727', '#1731'];
const PRISTINE_FLOW_COLS: Record<string, FlowCols> = {};

const lit = (value: string): string =>
  value ? `'${value.replace(/'/g, "''")}'` : 'NULL';

const readFlowCols = (orderNumber: string): FlowCols => {
  const out = psqlValue(
    `SELECT COALESCE(shipping_flow_state,''), COALESCE("responsibleName",''), ` +
      `COALESCE("responsibleAt"::text,''), COALESCE(quote_bulto,''), ` +
      `COALESCE(quote_zona,''), COALESCE(quote_tariff_pen,'') ` +
      `FROM orders_journal WHERE "orderNumber"='${orderNumber}'`,
  );
  const [
    flow = '',
    responsibleName = '',
    responsibleAt = '',
    bulto = '',
    zona = '',
    tariff = '',
  ] = out.split('|');
  return { flow, responsibleName, responsibleAt, bulto, zona, tariff };
};

const writeFlowCols = (orderNumber: string, cols: FlowCols): void => {
  psql(
    `UPDATE orders_journal SET shipping_flow_state=${lit(cols.flow)}, ` +
      `"responsibleName"=${lit(cols.responsibleName)}, ` +
      `"responsibleAt"=${cols.responsibleAt ? `${lit(cols.responsibleAt)}::timestamp` : 'NULL'}, ` +
      `quote_bulto=${lit(cols.bulto)}, quote_zona=${lit(cols.zona)}, ` +
      `quote_tariff_pen=${lit(cols.tariff)} WHERE "orderNumber"='${orderNumber}'`,
  );
};

/** Reinicia SOLO las columnas de flujo AÑADIDAS (el estado fiscal jamás se toca). */
const resetFlowState = () => {
  psql(
    `UPDATE orders_journal SET shipping_flow_state=NULL, "responsibleName"=NULL, "responsibleAt"=NULL, quote_bulto=NULL, quote_zona=NULL, quote_tariff_pen=NULL WHERE "orderNumber" IN ('#1725','#1727','#1731')`,
  );
};

/**
 * T22 (Option C) — #1731 tiene HOY una guía REAL de la courier (emitida por
 * fuera de esta suite). Los pasos C2/C3 necesitan el estado «sin guía», así
 * que la guía se oculta SOLO durante este spec y se restaura en afterAll:
 * la BD queda exactamente como estaba (patrón de snapshot/restore de la suite).
 *
 * El snapshot es COMPLETO (carrier + guía + PIN + source + emitted +
 * DOCUMENTO courier + OSE): el PDF no se puede volver a descargar (DATA LOSS
 * #1731, 2026-11-24), por eso se fotografía entero y se devuelve íntegro.
 */
interface Guide1731Cols {
  carrier: string;
  guide: string;
  security: string;
  source: string;
  emitted: string;
  document: string;
  oseId: string;
}

const readGuide1731 = (): Guide1731Cols => {
  const out = execSync(
    `docker exec fuse-postgres psql -U postgres -d fuse_control_db -t -A -F'|' -c ${JSON.stringify(
      `SELECT COALESCE(shipping_carrier,''), COALESCE(shipping_guide_number,''), ` +
        `COALESCE(shipping_security_code,''), COALESCE(shipping_emission_source,''), ` +
        `COALESCE(shipping_emitted_at::text,''), COALESCE(shipping_document_url,''), ` +
        `COALESCE(shipping_ose_id,'') FROM orders_journal WHERE "orderNumber"='#1731'`,
    )}`,
    { encoding: 'utf8' },
  ).trim();
  const [
    carrier = '',
    guide = '',
    security = '',
    source = '',
    emitted = '',
    document = '',
    oseId = '',
  ] = out.split('|');
  return { carrier, guide, security, source, emitted, document, oseId };
};

const writeGuide1731 = (cols: Guide1731Cols): void => {
  psql(
    `UPDATE orders_journal SET shipping_carrier=${lit(cols.carrier)}, ` +
      `shipping_guide_number=${lit(cols.guide)}, shipping_security_code=${lit(cols.security)}, ` +
      `shipping_emission_source=${lit(cols.source)}, shipping_emitted_at=${lit(cols.emitted)}, ` +
      `shipping_document_url=${lit(cols.document)}, shipping_ose_id=${lit(cols.oseId)} ` +
      `WHERE "orderNumber"='#1731'`,
  );
};

/** Oculta SOLO la guía: el documento courier jamás se nula (irrecoverable). */
const hideGuide1731 = (cols: Guide1731Cols): Guide1731Cols => ({ ...cols, guide: '' });

let pristineGuide1731: Guide1731Cols | null = null;

const login = async (page: Page): Promise<void> => {
  await page.goto('/sign-in');
  await page.fill('input[type="email"]', 'samir@fuseapprl.com');
  await page.fill('input[type="password"]', 'FuseSamir2026!');
  await page.click('button[type="submit"]');
  await page.waitForURL('**/overview');
};

const shot = async (page: Page, file: string): Promise<void> => {
  await page.screenshot({ path: `${SHOT_DIR}/${file}.png` });
};

/**
 * Captura del panel completo: el scroll del detalle es interno (contenedor
 * overflow-y-auto), por lo que se amplía el viewport a la altura real del
 * contenido y se restaura el viewport por defecto después.
 */
const shotPanel = async (page: Page, file: string): Promise<void> => {
  const contentHeight = await page.evaluate(() => {
    const el = document.querySelector('div.flex-1.overflow-y-auto');
    return el ? el.scrollHeight : 0;
  });
  if (contentHeight > 0) {
    await page.setViewportSize({ width: 1440, height: Math.min(contentHeight + 10, 4200) });
    await page.waitForTimeout(600);
  }
  await page.evaluate(() => {
    const el = document.querySelector('div.flex-1.overflow-y-auto');
    if (el) el.scrollTop = 0;
  });
  await page.screenshot({ path: `${SHOT_DIR}/${file}.png` });
  await page.setViewportSize(DEFAULT_VIEWPORT);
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
  await page.waitForTimeout(500);
  return order;
};

/** Busca el pedido en /sales y devuelve su fila (la fila «Ver» está en la primera página). */
const openSalesRow = async (page: Page, orderNumber: string) => {
  await page.goto('/sales');
  await page.waitForLoadState('networkidle');
  await page.fill('input[placeholder*="Buscar"]', orderNumber);
  await page.waitForTimeout(800);
  const row = page.locator('tbody tr', { hasText: orderNumber }).first();
  await expect(row).toBeVisible();
  return row;
};

/** Comprobante BSale: la tabla /sales ya no lo expone; el detalle conserva la descarga PDF. */
const expectDocumentOnlyInDetail = async (page: Page, orderNumber: string) => {
  const row = await openSalesRow(page, orderNumber);
  await expect(row.locator('button', { hasText: 'Doc #' })).toHaveCount(0);
  await expect(page.getByText('Ver documento')).toHaveCount(0);
  await openOrderView(page, orderNumber);
  const action = page.getByRole('button', { name: 'Descargar comprobante BSale (PDF)' }).first();
  await expect(action).toBeVisible();
  return action;
};

test.beforeAll(() => {
  mkdirSync(SHOT_DIR, { recursive: true });
  // T28 — foto de flujo/cotización ANTES de blanquear (se restaura en afterAll)
  try {
    for (const orderNumber of FLOW_SNAPSHOT_ORDERS) {
      PRISTINE_FLOW_COLS[orderNumber] = readFlowCols(orderNumber);
    }
  } catch {
    // best-effort: sin BD el propio test dirá la verdad
  }
  resetFlowState();
  // T22 (Option C): se preserva la guía real de #1731 y se oculta durante la demo
  try {
    pristineGuide1731 = readGuide1731();
    if (pristineGuide1731.guide) writeGuide1731(hideGuide1731(pristineGuide1731));
  } catch {
    // best-effort: sin BD el propio test dirá la verdad
  }
  // Run interrumpido de una demo anterior: no quedan observaciones huérfanas
  try {
    psql(`DELETE FROM order_observations WHERE text = ${JSON.stringify(DEMO_COMMENT)}`);
  } catch {
    // best-effort
  }
});

test.beforeEach(async ({ page }) => {
  await login(page);
});

test.afterAll(() => {
  // T28 — se devuelven los flujos/cotizaciones tal como estaban: la tarifa
  // real de #1731 y los flujos de #1725/#1727 NO quedan blanqueados.
  try {
    for (const orderNumber of FLOW_SNAPSHOT_ORDERS) {
      const cols = PRISTINE_FLOW_COLS[orderNumber];
      if (cols) writeFlowCols(orderNumber, cols);
    }
  } catch {
    // best-effort
  }
  // T22 (Option C): se devuelve a #1731 su guía real (la BD no queda alterada)
  try {
    if (pristineGuide1731?.guide) writeGuide1731(pristineGuide1731);
  } catch {
    // best-effort
  }
  // GUARD: guía + documento courier deben volver ÍNTEGROS; si no, el suite
  // FALLA en lugar de silenciar una pérdida irreversible.
  if (pristineGuide1731?.guide) {
    try {
      const after = readGuide1731();
      if (
        after.guide !== pristineGuide1731.guide ||
        after.document !== pristineGuide1731.document
      ) {
        throw new Error(
          `GUARD: columnas de guía de #1731 no restauradas ` +
            `(guía ${pristineGuide1731.guide} → ${after.guide || 'NULL'}; ` +
            `documento ${pristineGuide1731.document.length} → ${after.document.length} chars)`,
        );
      }
    } catch (err: any) {
      if (String(err?.message || '').startsWith('GUARD:')) throw err;
    }
  }
  // Limpieza best-effort de la observación de demostración (ya se borra en el
  // paso A4; aquí se cubre un run interrumpido a mitad de walk).
  try {
    psql(`DELETE FROM order_observations WHERE text = ${JSON.stringify(DEMO_COMMENT)}`);
  } catch {
    // sin filas que borrar: nada que hacer
  }
});

// ---------------------------------------------------------------------------
// Walk A — RECOJO EN TIENDA (#1725, George Albert Ccapa Chambi)
// ---------------------------------------------------------------------------
test.describe('T16 · Walk A — RECOJO EN TIENDA (pedido #1725)', () => {
  test('A1 · /sales: el pedido #1725 con su Fecha de Compra real, botón Ver sin acción de documento', async ({
    page,
  }) => {
    await page.goto('/sales');
    await page.waitForLoadState('networkidle');

    // Métrica real: el total de pedidos registrados (vivo; 109 al planificar la
    // demo y 110 al ejecutarla: el poller ingirió #1732 en caliente)
    const allFilter = page.locator('button', { hasText: 'Todas (' });
    await expect(allFilter).toBeVisible();
    await expect(allFilter).toContainText(/Todas \(\d{3,}\)/);
    // Columna corregida (S1): fecha de COMPRA de Shopify, no la de ingestión
    await expect(page.locator('th', { hasText: 'Fecha de Compra' })).toBeVisible();

    const row = await openSalesRow(page, '#1725');
    await expect(row).toContainText('17/11/2026'); // compra real: 17/11/2026 01:37 (es-PE)
    await expect(row).toContainText('George Albert Ccapa Chambi');
    await expect(row).toContainText('Recojo en Tienda');
    await expect(row.locator('button', { hasText: 'Doc #' })).toHaveCount(0);
    await expect(row.locator('button', { hasText: 'Ver' }).first()).toBeVisible();

    await shot(page, '01-a-lista-ventas-1725');
  });

  test('A2 · Detalle: Datos del pedido + productos con imagen real de Shopify', async ({ page }) => {
    const row = await openSalesRow(page, '#1725');
    await row.locator('button', { hasText: 'Ver' }).first().click();
    await page.waitForURL('**/sales/view?uuid=*', { timeout: 10000 });

    await expect(page.getByRole('heading', { name: 'Datos del pedido' })).toBeVisible();
    await expect(page.getByText('George Albert Ccapa Chambi')).toBeVisible();
    await expect(page.getByText('72188944', { exact: true })).toBeVisible();
    await expect(page.getByText('17/11/2026').first()).toBeVisible(); // Fecha de compra real
    await expect(page.getByTestId('hero-phase')).toContainText('Fase 1 de 6 · Pedido recibido');

    const section = page.getByTestId('col-productos');
    await expect(section).toBeVisible();
    const img = section.locator('img[src^="http"]').first();
    await expect(img, '#1725 debe mostrar la imagen real del producto').toBeVisible({
      timeout: 10000,
    });
    await expect(img).toHaveAttribute('width', '44');

    await shotPanel(page, '02-a-detalle-datos-productos');
  });

  test('A3 · Observaciones: publicar «Observación de demostración — flujo recojo» con autor y hora', async ({
    page,
  }) => {
    // El POST espera el espejo a BSale (llamadas de red reales) antes de
    // responder: se da margen para que la lentitud de BSale no vuelva frágil
    // a la demo (el guardado local no depende de ese espejo).
    test.setTimeout(60000);
    await openOrderView(page, '#1725');

    const textarea = page.locator('#obsInput');
    await expect(textarea).toBeEnabled();
    await textarea.fill(DEMO_COMMENT);
    await page.getByRole('button', { name: 'Guardar comentario' }).click();

    const entry = page
      .getByTestId('obs-entry')
      .filter({ hasText: DEMO_COMMENT })
      .first();
    await expect(entry, 'la observación real debe aparecer en el panel').toBeVisible({
      timeout: 30000,
    });
    await expect(entry).toContainText(USER_NAME); // autor real de la sesión
    await expect(entry).toContainText(/\d{2}\/\d{2}\/\d{4}/); // hora real del servidor

    await shotPanel(page, '03-a-observacion-publicada');
  });

  test('A4 · Eliminar la observación exige confirmación DANGER (capturada) y la borra', async ({
    page,
  }) => {
    await openOrderView(page, '#1725');

    const entry = page
      .getByTestId('obs-entry')
      .filter({ hasText: DEMO_COMMENT })
      .first();
    await expect(entry).toBeVisible();

    await entry.getByRole('button', { name: 'Eliminar' }).click();
    const dialog = page.getByRole('dialog').filter({ hasText: 'Eliminar comentario' });
    await expect(dialog, 'el diálogo danger debe aparecer ANTES de borrar').toBeVisible();
    await expect(dialog).toContainText(`¿Eliminar la observación de ${USER_NAME}?`);
    await expect(dialog).toContainText('Esta acción queda registrada en el historial.');
    const confirmBtn = dialog.getByRole('button', { name: 'Eliminar', exact: true });
    await expect(confirmBtn).toBeVisible();
    const confirmBg = await confirmBtn.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(confirmBg, 'el botón de confirmar debe ser danger (#DC2626)').toBe('rgb(220, 38, 38)');
    await expect(entry, 'sin borrado inmediato al abrir el diálogo').toBeVisible();

    await shot(page, '04-a-eliminar-observacion-dialogo');

    await confirmBtn.click();
    await expect(entry, 'tras confirmar, la observación se elimina').toBeHidden({ timeout: 10000 });
  });

  test('A5 · Hero «Confirmar cotización»: diálogo success con flete S/ 0.00 → confirmar', async ({
    page,
  }) => {
    await openOrderView(page, '#1725');
    const hero = page.getByTestId('sales-hero-action');

    await expect(page.getByTestId('hero-phase')).toContainText('Fase 1 de 6 · Pedido recibido');
    await expect(hero).toBeEnabled();
    await expect(hero).toHaveText('Confirmar cotización');

    await hero.click();
    const dialog = page.getByRole('dialog').filter({ hasText: 'Confirmar cotización' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('S/ 0.00'); // flete de recojo
    await expect(dialog).toContainText('#1725');
    await expect(dialog).toContainText('¿Confirmar?');
    await expect(page.getByTestId('hero-phase')).toContainText('Fase 1 de 6'); // aún sin avanzar

    await shot(page, '05-a-confirmar-cotizacion-dialogo');

    await dialog.getByRole('button', { name: 'Confirmar cotización' }).click();
    await expect(page.getByTestId('hero-phase')).toContainText('Fase 3 de 6 · Alistar pedido', {
      timeout: 15000,
    });
    await expect(hero).toHaveText('Alistar pedido');
  });

  test('A6 · «Alistar pedido» (HU-010): diálogo con campo de nombre → «María Quispe» → confirmar', async ({
    page,
  }) => {
    await openOrderView(page, '#1725');
    const hero = page.getByTestId('sales-hero-action');

    await expect(hero).toHaveText('Alistar pedido');
    await hero.click();
    const dialog = page.getByRole('dialog').filter({ hasText: 'Alistar pedido' });
    await expect(dialog).toBeVisible();
    const nameInput = page.getByTestId('prepare-name-input');
    await expect(nameInput).toBeVisible();
    const confirm = dialog.getByRole('button', { name: 'Alistar pedido' });
    await expect(confirm, 'sin nombre no se puede confirmar').toBeDisabled();
    await nameInput.fill(PREPARER);
    await expect(confirm).toBeEnabled();
    await expect(page.getByTestId('hero-phase')).toContainText('Fase 3 de 6'); // aún sin avanzar

    await shot(page, '06-a-alistar-dialogo-nombre');

    await confirm.click();
    await expect(page.getByTestId('hero-phase')).toContainText('Fase 5 de 6 · Entregar en mostrador', {
      timeout: 15000,
    });
    await expect(hero).toHaveText('Entregar en mostrador');
  });

  test('A7 · «Entregar en mostrador»: diálogo con checkbox DNI marcado → confirmar (6/6)', async ({
    page,
  }) => {
    // La entrega refleja en BSale (llamadas de red reales) antes de responder:
    // margen para que la lentitud de BSale no vuelva frágil a la demo.
    test.setTimeout(90000);
    await openOrderView(page, '#1725');
    const hero = page.getByTestId('sales-hero-action');

    await expect(hero).toHaveText('Entregar en mostrador');
    await hero.click();
    const dialog = page.getByRole('dialog').filter({ hasText: 'Entregar en mostrador' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Confirmo que el cliente presentó su DNI físico');
    const confirm = dialog.getByRole('button', { name: 'Entregar en mostrador' });
    await expect(confirm, 'sin el checkbox de DNI no se puede confirmar').toBeDisabled();
    await dialog.getByRole('checkbox').check();
    await expect(confirm).toBeEnabled();
    await expect(page.getByTestId('hero-phase')).toContainText('Fase 5 de 6'); // aún sin avanzar

    await shot(page, '07-a-entregar-mostrador-dialogo-dni');

    await confirm.click();
    await expect(page.getByTestId('hero-phase')).toContainText('Fase 6 de 6 · Reflejar en BSale', {
      timeout: 30000,
    });
    await expect(hero).toHaveText('Sin acciones pendientes');
    await expect(hero).toBeDisabled();
  });

  test('A8 · Estado final: flujo 6/6 y historial con cada evento (usuario + hora)', async ({
    page,
  }) => {
    await openOrderView(page, '#1725');
    const hero = page.getByTestId('sales-hero-action');
    await expect(page.getByTestId('hero-phase')).toContainText('Fase 6 de 6 · Reflejar en BSale');
    await expect(hero).toBeDisabled();

    await page.getByRole('button', { name: 'Ver historial de esta venta' }).click();
    const hist = page.getByTestId('hist-dialog');
    await expect(hist).toBeVisible();

    const quoted = hist.getByTestId('hist-event').filter({ hasText: 'Cotización confirmada' }).first();
    await expect(quoted).toBeVisible({ timeout: 10000 });
    await expect(quoted).toContainText(USER_NAME);
    await expect(quoted).toContainText(/\d{2}\/\d{2}\/\d{4}/);

    const prepared = hist.getByTestId('hist-event').filter({ hasText: 'Pedido alistado' }).first();
    await expect(prepared).toBeVisible();
    await expect(prepared).toContainText(PREPARER); // el texto lleva el responsable
    await expect(prepared).toContainText(USER_NAME); // el «quién» es quien operó
    await expect(prepared).toContainText(/\d{2}\/\d{2}\/\d{4}/);

    const delivered = hist.getByTestId('hist-event').filter({ hasText: 'Entregado en mostrador' }).first();
    await expect(delivered).toBeVisible();
    await expect(delivered).toContainText(USER_NAME);

    // La observación eliminada conserva su traza auditada (usuario + hora)
    const obsEvent = hist.getByTestId('hist-event').filter({ hasText: DEMO_COMMENT }).first();
    await expect(obsEvent).toBeVisible();

    await shot(page, '08-a-historial-final');
  });

  test('A9 · Comprobante BSale «Doc #65930»: solo en el detalle, no en /sales', async ({ page }) => {
    await expectDocumentOnlyInDetail(page, '#1725');

    await shot(page, '09-a-comprobante-bsale');
  });
});

// ---------------------------------------------------------------------------
// Walk B — ENVÍO POR COURIER (#1727, Fabrizio, guía Olva real 46003610-26)
// ---------------------------------------------------------------------------
test.describe('T16 · Walk B — ENVÍO POR COURIER (pedido #1727, Olva real)', () => {
  test('B1 · Detalle #1727: preselección real de courier (Olva, variante 453) y fase 1/6 (Olva sin fase de PIN)', async ({
    page,
  }) => {
    const order = await openOrderView(page, '#1727');
    expect(order.shippingFlowState, 'el walk parte con flujo sin iniciar').toBeNull();
    expect(order.shippingServiceVariantId, 'preselección real de Shopify').toBe(453);
    expect(order.shippingGuideNumber, 'la guía Olva real está persistida').toBe(OLVA_GUIDE);

    await expect(page.getByText('Fabrizio Rodriguez Dominguez', { exact: true })).toBeVisible();
    await expect(page.getByTestId('hero-phase')).toContainText('Fase 1 de 6 · Elegir courier');

    const courierSelect = page.getByTestId('courier-select');
    await expect(courierSelect).toBeVisible();
    await expect(courierSelect).toHaveValue('olva');
    await expect(page.getByTestId('quote-amount')).toContainText('S/ 13.00'); // tarifa oficial Olva

    await shotPanel(page, '10-b-detalle-courier-preseleccion');
  });

  test('B2 · Paso 1 «Elegir courier» + paso 2 «Cotizar»: calculadora con tarifas oficiales', async ({
    page,
  }) => {
    await openOrderView(page, '#1727');

    const steps = page.locator('section[aria-label="Fases del flujo"] ol li');
    await expect(steps.nth(0)).toContainText('Elegir courier');
    await expect(steps.nth(1)).toContainText('Cotizar');

    const controls = page.getByTestId('envio-quote-controls');
    await expect(controls).toBeVisible();
    await expect(page.getByText('Paso 1 · Elegir courier')).toBeVisible();
    await expect(page.getByText('Paso 2 · Cotizar — Tipo de bulto')).toBeVisible();

    // Tarifa oficial Olva · Caja XS · Lima/Callao (tabla §4)
    const quote = page.getByTestId('quote-amount');
    await expect(quote).toContainText('S/ 13.00');

    // La cotización depende del courier: Shalom publica otra tarifa oficial
    const courierSelect = page.getByTestId('courier-select');
    await courierSelect.selectOption('shalom');
    await expect(quote).toContainText('S/ 12.00'); // Shalom · Paquete S hasta 2 kg
    await courierSelect.selectOption('olva');
    await expect(quote).toContainText('S/ 13.00');

    // …y del tipo de bulto: Sobre es más barato en la misma tabla
    const pkg = page.getByTestId('quote-package');
    await pkg.selectOption('sobre');
    await expect(quote).toContainText('S/ 9.90'); // Olva · Sobre · Lima/Callao
    await pkg.selectOption('caja_xs');
    await expect(quote).toContainText('S/ 13.00');
    await expect(page.getByTestId('courier-select')).toHaveValue('olva'); // vuelve a la preselección

    await shotPanel(page, '11-b-calculadora-tarifas');
  });

  test('B3 · «Confirmar cotización»: diálogo success con la tarifa oficial → confirmar', async ({
    page,
  }) => {
    await openOrderView(page, '#1727');
    const hero = page.getByTestId('sales-hero-action');

    await expect(hero).toBeEnabled();
    await expect(hero).toHaveText('Confirmar cotización');
    await hero.click();

    const dialog = page.getByRole('dialog').filter({ hasText: 'Confirmar cotización' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Olva Courier');
    await expect(dialog).toContainText('Caja XS');
    await expect(dialog).toContainText('#1727');
    await expect(dialog).toContainText(/S\/\s?13/); // tarifa oficial vigente
    await expect(dialog).toContainText('¿Confirmar?');
    await expect(page.getByTestId('hero-phase')).toContainText('Fase 1 de 6'); // aún sin avanzar

    await shot(page, '12-b-confirmar-cotizacion-dialogo');

    await dialog.getByRole('button', { name: 'Confirmar cotización' }).click();
    await expect(page.getByTestId('hero-phase')).toContainText('Fase 5 de 6 · Alistar pedido', {
      timeout: 15000,
    });
    await expect(hero).toHaveText('Alistar pedido');
  });

  test('B4a · Tarjeta de guía: la guía REAL 46003610-26 con CERO mención de PIN (Olva = domicilio, T17)', async ({
    page,
  }) => {
    await openOrderView(page, '#1727');

    const guideCard = page.locator('section[aria-label="Guía y PIN"]');
    await expect(guideCard).toBeVisible();
    await expect(page.getByTestId('shalom-session-state')).toContainText('Sesión Shalom');
    // T17 (desviación 2 resuelta): la guía real persistida se muestra en la
    // tarjeta — antes el contrato T13 la ocultaba con «pendiente de emisión».
    await expect(page.getByTestId('guide-real')).toHaveText(`Guía: ${OLVA_GUIDE}`);
    await expect(page.getByTestId('guide-pending')).toHaveCount(0);
    // Olva es envío a DOMICILIO: la tarjeta NO muestra ningún badge ni
    // mención de PIN (antes solo se verificaba «sin dígitos inventados»)
    const cardText = await guideCard.innerText();
    expect(cardText, 'la tarjeta de un envío Olva no contiene la palabra PIN').not.toMatch(
      /\bPIN\b/,
    );
    await expect(page.getByTestId('pin-real')).toHaveCount(0);
    await expect(page.getByTestId('pin-missing')).toHaveCount(0);
    await expect(page.getByTestId('pin-pending')).toHaveCount(0);
    // Entrega estimada: el endpoint no expone ETA real de la courier → estado honesto
    await expect(page.getByTestId('eta-no-real')).toContainText('Entrega estimada:');
    // Con guía ya persistida el registro manual queda deshabilitado con motivo
    await expect(page.getByTestId('btn-register-guide')).toBeDisabled();
    await expect(page.getByTestId('btn-register-guide-reason')).toContainText(OLVA_GUIDE);

    await shotPanel(page, '13-b-guia-pin-estado');
  });

  test('B4b · Rótulo 4×6 en modal imprimible con código de barras Code39', async ({ page }) => {
    await openOrderView(page, '#1727');

    const rotuloBtn = page.getByTestId('btn-rotulo');
    await expect(rotuloBtn).toBeEnabled();
    await rotuloBtn.click();
    const rotulo = page.getByTestId('rotulo-dialog');
    await expect(rotulo).toBeVisible();
    await expect(rotulo.locator('svg[data-barcode="code39"]')).toBeAttached();
    await expect(rotulo).toContainText('Olva Courier');
    await expect(rotulo).toContainText('#1727');
    await expect(rotulo).toContainText('Fabrizio Rodriguez Dominguez');
    await expect(rotulo.getByTestId('print-rotulo')).toBeVisible();
    await expect(rotulo.getByRole('button', { name: 'Imprimir rótulo' })).toBeVisible();

    await shot(page, '14-b-rotulo-4x6-modal');

    await rotulo.getByRole('button', { name: 'Cerrar' }).click();
    await expect(rotulo).toBeHidden();
  });

  test('B5 · «Mensaje para el cliente»: mensaje real compuesto + enlace WhatsApp', async ({
    page,
  }) => {
    await openOrderView(page, '#1727');

    await page.getByRole('button', { name: 'Mensaje para el cliente' }).click();
    const dialog = page.getByTestId('client-message-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('#1727');
    const body = page.getByTestId('client-message-text');
    const text = (await body.innerText()).trim();
    expect(text.length, 'el cuerpo del mensaje no puede estar vacío').toBeGreaterThan(0);
    expect(text).toContain('Fabrizio Rodriguez Dominguez');
    expect(text).toContain('Olva Courier');
    // T19b — con guía emitida el mensaje la informa (antes decía solo
    // «te los compartiremos al emitirlos», incluso con guía ya emitida)
    expect(text).toContain(`Tu guía: ${OLVA_GUIDE}`);

    const wa = dialog.getByRole('link', { name: /WhatsApp/i });
    await expect(wa).toBeVisible();
    const href = await wa.getAttribute('href');
    expect(href).toContain('https://wa.me/51');
    expect(href).toContain(encodeURIComponent('#1727'));

    await shot(page, '15-b-mensaje-cliente');

    await dialog.getByRole('button', { name: 'Cerrar' }).click();
    await expect(dialog).toBeHidden();
  });

  test('B6 · Alistado (HU-010) y «Despachar» con la guía REAL 46003610-26 → confirmar (6/6)', async ({
    page,
  }) => {
    // El despacho refleja en BSale (llamadas de red reales) antes de responder:
    // margen para que la lentitud de BSale no vuelva frágil a la demo.
    test.setTimeout(120000);
    await openOrderView(page, '#1727');
    const hero = page.getByTestId('sales-hero-action');

    await expect(page.getByTestId('hero-phase')).toContainText('Fase 5 de 6 · Alistar pedido');
    await expect(hero).toHaveText('Alistar pedido');

    // Alistado: campo de nombre obligatorio
    await hero.click();
    const prepDlg = page.getByRole('dialog').filter({ hasText: 'Alistar pedido' });
    await expect(prepDlg).toBeVisible();
    const nameInput = page.getByTestId('prepare-name-input');
    await expect(nameInput).toBeVisible();
    const prepConfirm = prepDlg.getByRole('button', { name: 'Alistar pedido' });
    await expect(prepConfirm).toBeDisabled();
    await nameInput.fill(PREPARER);
    await expect(prepConfirm).toBeEnabled();
    await prepConfirm.click();
    await expect(page.getByTestId('hero-phase')).toContainText('Fase 6 de 6 · Despachar', {
      timeout: 15000,
    });
    await expect(hero).toHaveText('Despachar');

    // Despacho: el diálogo muestra la guía REAL persistida de Olva
    await hero.click();
    const dispDlg = page.getByRole('dialog').filter({ hasText: 'Despachar envío' });
    await expect(dispDlg).toBeVisible();
    await expect(dispDlg).toContainText(OLVA_GUIDE);
    await expect(dispDlg).toContainText(PREPARER);
    await expect(page.getByTestId('hero-phase')).toContainText('Fase 6 de 6'); // aún sin avanzar

    await shot(page, '16-b-despachar-dialogo-guia-real');

    await dispDlg.getByRole('button', { name: 'Despachar' }).click();
    await expect(hero).toHaveText('Sin acciones pendientes', { timeout: 60000 });
    await expect(hero).toBeDisabled();
    await expect(page.getByTestId('hero-phase')).toContainText('Fase 6 de 6');
  });

  test('B7 · Historial completo: cotización, alistado y despacho con guía (usuario + hora)', async ({
    page,
  }) => {
    await openOrderView(page, '#1727');

    await page.getByRole('button', { name: 'Ver historial de esta venta' }).click();
    const hist = page.getByTestId('hist-dialog');
    await expect(hist).toBeVisible();

    const quoted = hist.getByTestId('hist-event').filter({ hasText: 'Cotización confirmada' }).first();
    await expect(quoted).toBeVisible({ timeout: 10000 });
    await expect(quoted).toContainText('Olva Courier');
    await expect(quoted).toContainText(USER_NAME);
    await expect(quoted).toContainText(/\d{2}\/\d{2}\/\d{4}/);

    const prepared = hist.getByTestId('hist-event').filter({ hasText: 'Pedido alistado' }).first();
    await expect(prepared).toBeVisible();
    await expect(prepared).toContainText(PREPARER);
    await expect(prepared).toContainText(USER_NAME);

    const dispatched = hist
      .getByTestId('hist-event')
      .filter({ hasText: `Despachado — guía ${OLVA_GUIDE}` })
      .first();
    await expect(dispatched).toBeVisible();
    await expect(dispatched).toContainText(USER_NAME);
    await expect(dispatched).toContainText(/\d{2}\/\d{2}\/\d{4}/);

    await shot(page, '17-b-historial-final');
  });

  test('B8 · Comprobante BSale «Doc #65928»: solo en el detalle, no en /sales', async ({ page }) => {
    await expectDocumentOnlyInDetail(page, '#1727');

    await shot(page, '18-b-comprobante-bsale');
  });
});

// ---------------------------------------------------------------------------
// Walk C — SHALOM (#1731): contrato NUEVO de «Importar sesión Shalom» (sin
// modal, decidido por el usuario) + respaldo honesto de guía
// ---------------------------------------------------------------------------

/** Estado de la sesión stubbeado (sin importar): la demo no depende del probe en vivo. */
const stubShalomSession = (page: Page) =>
  page.route('**/api/shipping/couriers/session', (route) =>
    route.fulfill({
      json: {
        shalom: {
          configured: true,
          ok: false,
          httpStatus: 401,
          manualSession: { importedAt: null, valid: false, importedBy: null },
        },
        olva: { registryToken: { ok: false }, extranet: { ok: false } },
        shopify: { configured: true },
      },
    }),
  );

/** Captura stubbeada: devuelve los POST realmente recibidos (sin tocar pro.shalom.pe). */
const stubShalomCapture = (page: Page, body: Record<string, unknown>, delayMs = 1500) => {
  const calls: Array<Record<string, unknown>> = [];
  void page.route('**/api/shipping/couriers/shalom-session/capture', async (route) => {
    calls.push(route.request().postDataJSON());
    await new Promise((r) => setTimeout(r, delayMs));
    return route.fulfill({ json: body });
  });
  return { calls };
};

/** Contrato nuevo: el botón NUNCA abre un diálogo (ni siquiera durante la captura). */
const expectNoDialog = async (page: Page) => {
  await expect(page.getByRole('dialog')).toHaveCount(0);
};

test.describe('T16 · Walk C — SHALOM con captura directa (pedido #1731)', () => {
  test('C1 · «Importar sesión Shalom»: captura directa SIN modal (toast de éxito + tarjeta conectada)', async ({
    page,
  }) => {
    stubShalomSession(page);
    const capture = stubShalomCapture(page, {
      ok: true,
      message: 'Sesión lista ✅',
      importedAt: '2026-11-23T16:00:00.000Z',
    });
    await openOrderView(page, '#1731');

    await expect(page.getByTestId('hero-phase')).toContainText('Fase 1 de 6 · Elegir courier');
    const state = page.getByTestId('shalom-session-state');
    await expect(state).toContainText('sin importar');
    const button = page.getByTestId('btn-import-shalom-session');
    await expect(button).toBeVisible();

    await button.click();
    // 1) Sin modal/asistente en NINGUNA fase del flujo
    await expectNoDialog(page);
    // 2) Feedback ocupado mientras la captura corre (hasta 2 min sin avisar
    //    sería inaceptable)
    await expect(button).toBeDisabled();
    await expect(button).toHaveText('Conectando con Shalom…');
    // 3) La captura corrió DIRECTA: un solo POST …/capture con { headed: false }
    await expect.poll(() => capture.calls.length).toBe(1);
    expect(capture.calls[0]).toEqual({ headed: false });
    await expectNoDialog(page);
    // 4) Resultado honesto como TOAST fugaz + tarjeta conectada
    const toast = page.getByTestId('shalom-session-toast');
    await expect(toast).toContainText('Sesión lista ✅', { timeout: 15000 });
    await expect(state).toContainText('activa desde');
    await expect(button).toBeEnabled();
    await expectNoDialog(page);

    await shot(page, '19-c-importar-sesion-shalom');
  });

  test('C2 · Respaldo manual de guía: estado honesto «Documento de la courier pendiente»', async ({
    page,
  }) => {
    // T28 — #1731 es un envío con courier OLVA persistido: la emisión NO
    // depende de la sesión de Shalom, así que el hero ofrece la acción real
    // «Emitir guía con Olva» (habilitada) con su motivo honesto. La rama
    // «Shalom sin sesión → bloqueado» ya no aplica a este pedido: lo que sigue
    // garantizado aquí es la FASE 4 + el respaldo manual de guía disponible
    // (nunca una acción falsa ni un paso de courier inventado).
    // T22: el estado de la sesión se STUBBEA como «sin importar» para no
    // depender del probe en vivo de pro.shalom.pe.
    await page.route('**/api/shipping/couriers/session', (route) =>
      route.fulfill({
        json: {
          shalom: {
            configured: true,
            ok: false,
            httpStatus: 401,
            manualSession: { importedAt: null, valid: false, importedBy: null },
          },
          olva: { registryToken: { ok: false }, extranet: { ok: false } },
        },
      }),
    );
    await openOrderView(page, '#1731');
    const hero = page.getByTestId('sales-hero-action');

    await expect(hero).toHaveText('Confirmar cotización');
    await hero.click();
    const quoteDlg = page.getByRole('dialog').filter({ hasText: 'Confirmar cotización' });
    await expect(quoteDlg).toBeVisible();
    await expect(quoteDlg).toContainText('#1731');
    await expect(quoteDlg).toContainText('¿Confirmar?');
    await quoteDlg.getByRole('button', { name: 'Confirmar cotización' }).click();

    await expect(page.getByTestId('hero-phase')).toContainText(
      'Fase 4 de 6 · Documento de la courier',
      { timeout: 15000 },
    );
    // T28 — courier persistido = Olva: la emisión con Olva no exige sesión
    // Shalom, por eso la acción está DISPONIBLE (antes este pedido era Shalom
    // por modalidad y la acción venía bloqueada).
    await expect(hero).toHaveText('Emitir guía con Olva');
    await expect(hero, 'Olva no necesita sesión de Shalom').toBeEnabled();
    await expect(page.getByTestId('hero-cta-reason')).toContainText('Olva Courier');
    // …y el respaldo manual de la MISMA fase queda disponible
    await expect(page.getByTestId('btn-register-guide')).toBeEnabled();

    await shot(page, '20-c-respaldo-registro-guia-honesto');
  });

  test('C3 · Estados pendientes honestos: «Guía: pendiente de emisión» + ETA y CERO PIN (Olva)', async ({
    page,
  }) => {
    await openOrderView(page, '#1731');

    const guideCard = page.locator('section[aria-label="Guía y PIN"]');
    await expect(guideCard).toBeVisible();
    await expect(page.getByTestId('guide-pending')).toHaveText('Guía: pendiente de emisión');
    // Regla FUSE: #1731 es OLVA (domicilio) → ningún badge ni mención de PIN
    await expect(page.getByTestId('pin-pending')).toHaveCount(0);
    await expect(page.getByTestId('pin-real')).toHaveCount(0);
    await expect(page.getByTestId('pin-missing')).toHaveCount(0);
    await expect(page.getByTestId('eta-pending')).toContainText(
      'Entrega estimada: se calcula con la guía',
    );
    const cardText = await guideCard.innerText();
    expect(cardText, 'la tarjeta Olva no contiene la palabra PIN').not.toMatch(/\bPIN\b/);
    expect(
      await page.locator('body').innerText(),
      'la vista Olva no renderiza NINGÚN PIN',
    ).not.toMatch(/\bPIN\b/);
    // T17 (desviación 1 resuelta): sin guía el registro manual está disponible
    await expect(page.getByTestId('btn-register-guide')).toBeEnabled();
    await expect(page.getByTestId('guide-real')).toHaveCount(0);

    // Sin datos reales de la courier la tarjeta SIGUE VISIBLE (T22) con su
    // estado vacío honesto — nunca un placeholder muerto, nunca oculta
    const timeline = page.locator('section[aria-label="Seguimiento del envío"]');
    await expect(timeline).toBeVisible();
    await expect(timeline.getByTestId('tracking-empty')).toHaveText('Aún sin eventos del courier');
    expect(
      await page.locator('body').innerText(),
      'sin placeholder muerto de timeline',
    ).not.toContain('Los eventos del courier aparecen al emitir la guía');

    await shotPanel(page, '21-c-estados-pendientes-guia');
  });
});
