import { test, expect, Page } from '@playwright/test';
import { execSync } from 'node:child_process';

/**
 * T15 — Acciones REALES del flujo con persistencia + auditoría.
 *
 * Walks completos sobre pedidos reales:
 *   #1725 (recojo, doc 49): confirm-quote → prepare → deliver-store
 *   #1727 (envío,  doc 50): confirm-quote → prepare → dispatch (guía real 46003610-26)
 *
 * En cada paso se exige:
 *   1. el diálogo de confirmación aparece ANTES de ejecutar la acción,
 *   2. la fase (shipping_flow_state) avanza tras confirmar,
 *   3. el historial lista los eventos auditados con quién + cuándo.
 *
 * El estado de flujo se reinicia con SQL plano (las columnas son AÑADIDAS;
 * el estado fiscal COMPLETED jamás se toca) para que el walk sea repetible.
 */
const resetFlowState = () => {
  execSync(
    `docker exec fuse-postgres psql -U postgres -d fuse_control_db -c "UPDATE orders_journal SET shipping_flow_state=NULL, \\"responsibleName\\"=NULL, \\"responsibleAt\\"=NULL, quote_bulto=NULL, quote_zona=NULL, quote_tariff_pen=NULL WHERE \\"orderNumber\\" IN ('#1725','#1727','#1731')"`,
    { stdio: 'ignore' },
  );
};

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

const psqlValue = (sql: string): string =>
  execSync(
    `docker exec fuse-postgres psql -U postgres -d fuse_control_db -t -A -c ${JSON.stringify(sql)}`,
    { encoding: 'utf8' },
  ).trim();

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
  execSync(
    `docker exec fuse-postgres psql -U postgres -d fuse_control_db -c ${JSON.stringify(
      `UPDATE orders_journal SET shipping_flow_state=${lit(cols.flow)}, ` +
        `"responsibleName"=${lit(cols.responsibleName)}, ` +
        `"responsibleAt"=${
          cols.responsibleAt ? `${lit(cols.responsibleAt)}::timestamp` : 'NULL'
        }, ` +
        `quote_bulto=${lit(cols.bulto)}, quote_zona=${lit(cols.zona)}, ` +
        `quote_tariff_pen=${lit(cols.tariff)} WHERE "orderNumber"='${orderNumber}'`,
    )}`,
    { stdio: 'ignore' },
  );
};

const USER_NAME = 'Samir (Dirección FUSE)';

/**
 * T22 (Option C) — #1731 tiene HOY una guía REAL de la courier (emitida por
 * fuera de esta suite). El caso «sin guía persistida» la exige ausente: se
 * oculta SOLO durante este spec y se restaura en afterAll (BD sin cambios).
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
  execSync(
    `docker exec fuse-postgres psql -U postgres -d fuse_control_db -c ${JSON.stringify(
      `UPDATE orders_journal SET shipping_carrier=${lit(cols.carrier)}, ` +
        `shipping_guide_number=${lit(cols.guide)}, shipping_security_code=${lit(cols.security)}, ` +
        `shipping_emission_source=${lit(cols.source)}, shipping_emitted_at=${lit(cols.emitted)}, ` +
        `shipping_document_url=${lit(cols.document)}, shipping_ose_id=${lit(cols.oseId)} ` +
        `WHERE "orderNumber"='#1731'`,
    )}`,
    { stdio: 'ignore' },
  );
};

/** Oculta SOLO la guía: el documento courier jamás se nula (irrecoverable). */
const hideGuide1731 = (cols: Guide1731Cols): Guide1731Cols => ({ ...cols, guide: '' });

let pristineGuide1731: Guide1731Cols | null = null;

/** Captura el panel completo: el scroll del detalle es interno (no fullPage). */
const screenshotFullPanel = async (page: Page, path: string) => {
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
  await page.screenshot({ path });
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
  await page.waitForTimeout(500);
  return uuid as string;
};

test.describe('T15 — Acciones reales del flujo (persistencia + auditoría)', () => {
  test.beforeAll(() => {
    // T28 — foto de flujo/cotización ANTES de blanquear (se restaura en afterAll)
    try {
      for (const orderNumber of FLOW_SNAPSHOT_ORDERS) {
        PRISTINE_FLOW_COLS[orderNumber] = readFlowCols(orderNumber);
      }
    } catch {
      // best-effort: sin BD el propio test dirá la verdad
    }
    resetFlowState();
    try {
      pristineGuide1731 = readGuide1731();
      if (pristineGuide1731.guide) writeGuide1731(hideGuide1731(pristineGuide1731));
    } catch {
      // best-effort: sin BD el propio test dirá la verdad
    }
  });

  test.afterAll(() => {
    try {
      // T28 — flujos/cotizaciones tal como estaban: la tarifa real de #1731
      // y los flujos de #1725/#1727 NO quedan blanqueados por la suite.
      for (const orderNumber of FLOW_SNAPSHOT_ORDERS) {
        const cols = PRISTINE_FLOW_COLS[orderNumber];
        if (cols) writeFlowCols(orderNumber, cols);
      }
    } catch {
      // best-effort: los flujos se devuelven aunque el run haya fallado
    }
    try {
      // La guía real se devuelve aunque el run haya fallado (try/finally del
      // suite: afterAll corre también cuando los tests fallan).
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
  });

  test.beforeEach(async ({ page }) => {
    await page.goto('http://localhost:3020/sign-in');
    await page.fill('input[type="email"]', 'samir@fuseapprl.com');
    await page.fill('input[type="password"]', 'FuseSamir2026!');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/overview');
  });

  test('recojo #1725: confirmar cotización → alistado → entrega en mostrador, con diálogo previo e historial (#1725)', async ({
    page,
  }) => {
    await openOrderView(page, '#1725');
    const hero = page.getByTestId('sales-hero-action');

    // (1) Fase 1 — flujo sin iniciar: «Confirmar cotización» HABILITADO
    await expect(page.getByTestId('hero-phase')).toContainText(/1 de 6 · Pedido recibido/);
    await expect(hero).toBeEnabled();
    await expect(hero).toHaveText('Confirmar cotización');

    // (2) El diálogo de consecuencia aparece ANTES de la acción (sin avance aún)
    await hero.click();
    const quoteDlg = page.getByRole('dialog').filter({ hasText: 'Confirmar cotización' });
    await expect(quoteDlg).toBeVisible();
    await expect(quoteDlg).toContainText('S/ 0.00'); // flete de recojo
    await expect(quoteDlg).toContainText('#1725');
    await expect(quoteDlg).toContainText('¿Confirmar?');
    await page.screenshot({ path: '/tmp/t15-confirm.png' });
    await expect(page.getByTestId('hero-phase')).toContainText(/1 de 6/); // aún sin avanzar

    await quoteDlg.getByRole('button', { name: 'Confirmar cotización' }).click();

    // (3) La fase AVANZA: QUOTE_CONFIRMED → 3 (alistar)
    await expect(page.getByTestId('hero-phase')).toContainText(/3 de 6 · Alistar pedido/, { timeout: 15000 });
    await expect(hero).toHaveText('Alistar pedido');

    // (4) Alistado: diálogo con CAMPO DE NOMBRE; vacío = confirmar bloqueado
    await hero.click();
    const prepDlg = page.getByRole('dialog').filter({ hasText: 'Alistar pedido' });
    await expect(prepDlg).toBeVisible();
    const nameInput = page.getByTestId('prepare-name-input');
    await expect(nameInput).toBeVisible();
    const prepConfirm = prepDlg.getByRole('button', { name: 'Alistar pedido' });
    await expect(prepConfirm).toBeDisabled();
    await nameInput.fill('Farid (Almacén FUSE)');
    await expect(prepConfirm).toBeEnabled();
    await expect(page.getByTestId('hero-phase')).toContainText(/3 de 6/); // aún sin avanzar
    await prepConfirm.click();

    // (5) PREPARED → fase 5 (entregar en mostrador)
    await expect(page.getByTestId('hero-phase')).toContainText(/5 de 6 · Entregar en mostrador/, {
      timeout: 15000,
    });
    await expect(hero).toHaveText('Entregar en mostrador');

    // (6) Entrega en mostrador: checkbox DNI físico; sin marcar = confirmar bloqueado
    await hero.click();
    const delDlg = page.getByRole('dialog').filter({ hasText: 'Entregar en mostrador' });
    await expect(delDlg).toBeVisible();
    await expect(delDlg).toContainText('Confirmo que el cliente presentó su DNI físico');
    const delConfirm = delDlg.getByRole('button', { name: 'Entregar en mostrador' });
    await expect(delConfirm).toBeDisabled();
    await delDlg.getByRole('checkbox').check();
    await expect(delConfirm).toBeEnabled();
    await expect(page.getByTestId('hero-phase')).toContainText(/5 de 6/); // aún sin avanzar
    await delConfirm.click();

    // (7) DELIVERED_STORE → flujo completado (6/6)
    await expect(page.getByTestId('hero-phase')).toContainText(/6 de 6 · Reflejar en BSale/, {
      timeout: 15000,
    });
    await expect(hero).toHaveText('Sin acciones pendientes');
    await expect(hero).toBeDisabled();

    // (8) Historial: eventos auditados con quién (usuario real) + cuándo
    await page.getByRole('button', { name: 'Ver historial de esta venta' }).click();
    const hist = page.getByRole('dialog').filter({ hasText: 'Historial de la venta' });
    await expect(hist).toBeVisible();

    const quoted = hist.getByTestId('hist-event').filter({ hasText: 'Cotización confirmada' }).first();
    await expect(quoted).toBeVisible({ timeout: 10000 });
    await expect(quoted).toContainText(USER_NAME);
    await expect(quoted).toContainText(/\d{2}\/\d{2}\/\d{4}/);

    const prepared = hist.getByTestId('hist-event').filter({ hasText: 'Pedido alistado' }).first();
    await expect(prepared).toBeVisible();
    await expect(prepared).toContainText('Farid (Almacén FUSE)'); // el texto lleva el responsable
    await expect(prepared).toContainText(USER_NAME); // el «quién» es quien operó

    const delivered = hist.getByTestId('hist-event').filter({ hasText: 'Entregado en mostrador' }).first();
    await expect(delivered).toBeVisible();
    await expect(delivered).toContainText(USER_NAME);

    await hist.getByRole('button', { name: 'Cerrar' }).click();
    await screenshotFullPanel(page, '/tmp/t15-flow-recojo.png');
  });

  test('envío #1727: confirmar cotización → alistado → despacho con su guía real, con diálogo previo e historial (#1727)', async ({
    page,
  }) => {
    await openOrderView(page, '#1727');
    const hero = page.getByTestId('sales-hero-action');

    // Guía real persistida (emitida por la courier — requisito del despacho)
    const order = await page.evaluate(async () => {
      const res = await fetch('/api/sales/orders', { credentials: 'include' });
      const data = await res.json();
      return (data.items || []).find((x: any) => x.orderNumber === '#1727') || null;
    });
    expect(order).not.toBeNull();
    expect(order.shippingFlowState, 'el walk parte con flujo sin iniciar').toBeNull();
    expect(order.shippingGuideNumber, '#1727 debe tener su guía real persistida').toBe(
      '46003610-26',
    );

    // (1) Fase 1 — «Confirmar cotización» habilitado con controles reales
    await expect(page.getByTestId('hero-phase')).toContainText(/1 de 6 · Elegir courier/);
    await expect(hero).toBeEnabled();
    await expect(hero).toHaveText('Confirmar cotización');
    await expect(page.getByTestId('courier-select')).toHaveValue('olva'); // variante 453 real

    // (2) Diálogo con courier/bulto/zona/tarifa ANTES de la acción
    await hero.click();
    const quoteDlg = page.getByRole('dialog').filter({ hasText: 'Confirmar cotización' });
    await expect(quoteDlg).toBeVisible();
    await expect(quoteDlg).toContainText('Olva Courier');
    await expect(quoteDlg).toContainText('Caja XS');
    await expect(quoteDlg).toContainText('#1727');
    await expect(quoteDlg).toContainText(/S\/\s?\d/);
    await expect(page.getByTestId('hero-phase')).toContainText(/1 de 6/); // aún sin avanzar

    await quoteDlg.getByRole('button', { name: 'Confirmar cotización' }).click();

    // (3) QUOTE_CONFIRMED + guía persistida → fase 5 (alistar) — #1727 es
    //     OLVA: su flujo son 6 fases SIN la fase de PIN de Shalom
    await expect(page.getByTestId('hero-phase')).toContainText(/5 de 6 · Alistar pedido/, { timeout: 15000 });
    await expect(hero).toHaveText('Alistar pedido');

    // (4) Alistado con campo de nombre
    await hero.click();
    const prepDlg = page.getByRole('dialog').filter({ hasText: 'Alistar pedido' });
    await expect(prepDlg).toBeVisible();
    const nameInput = page.getByTestId('prepare-name-input');
    await expect(nameInput).toBeVisible();
    const prepConfirm = prepDlg.getByRole('button', { name: 'Alistar pedido' });
    await expect(prepConfirm).toBeDisabled();
    await nameInput.fill('Farid (Almacén FUSE)');
    await expect(prepConfirm).toBeEnabled();
    await prepConfirm.click();

    // (5) PREPARED → fase 6 (despachar)
    await expect(page.getByTestId('hero-phase')).toContainText(/6 de 6 · Despachar/, { timeout: 15000 });
    await expect(hero).toHaveText('Despachar');

    // (6) Despacho: el diálogo muestra la guía REAL 46003610-26
    await hero.click();
    const dispDlg = page.getByRole('dialog').filter({ hasText: 'Despachar envío' });
    await expect(dispDlg).toBeVisible();
    await expect(dispDlg).toContainText('46003610-26');
    await expect(dispDlg).toContainText('Farid (Almacén FUSE)');
    await expect(page.getByTestId('hero-phase')).toContainText(/6 de 6/); // aún sin avanzar
    await dispDlg.getByRole('button', { name: 'Despachar' }).click();

    // (7) DISPATCHED → flujo completado (7/7)
    await expect(hero).toHaveText('Sin acciones pendientes', { timeout: 15000 });
    await expect(hero).toBeDisabled();

    // (8) Historial: cotización + alistado + despacho con guía, quién + cuándo
    await page.getByRole('button', { name: 'Ver historial de esta venta' }).click();
    const hist = page.getByRole('dialog').filter({ hasText: 'Historial de la venta' });
    await expect(hist).toBeVisible();

    const dispatched = hist
      .getByTestId('hist-event')
      .filter({ hasText: 'Despachado — guía 46003610-26' })
      .first();
    await expect(dispatched).toBeVisible({ timeout: 10000 });
    await expect(dispatched).toContainText(USER_NAME);
    await expect(dispatched).toContainText(/\d{2}\/\d{2}\/\d{4}/);

    const prepared = hist.getByTestId('hist-event').filter({ hasText: 'Pedido alistado' }).first();
    await expect(prepared).toBeVisible();
    await expect(prepared).toContainText(USER_NAME);

    await hist.getByRole('button', { name: 'Cerrar' }).click();
    await screenshotFullPanel(page, '/tmp/t15-flow-envio.png');
  });

  test('fase 4 sin guía: el hero ofrece «Emitir guía con Olva» y el respaldo manual sigue disponible (nunca acciones falsas)', async ({
    page,
  }) => {
    // #1731 es envío SIN guía con courier OLVA persistido: tras confirmar la
    // cotización el pedido queda en la fase de la courier con la acción real
    // de emisión habilitada (Olva no necesita sesión de Shalom) y el registro
    // manual de guía como respaldo de la MISMA fase.
    // T22: la sesión Shalom se STUBBEA como «sin importar» (mismo patrón que
    // las specs Shalom) para no depender del probe en vivo de pro.shalom.pe.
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
    await quoteDlg.getByRole('button', { name: 'Confirmar cotización' }).click();

    // QUOTE_CONFIRMED sin guía → fase 4 (documento de la courier): la acción
    // de emisión es la del courier persistido (Olva) y queda DISPONIBLE
    await expect(page.getByTestId('hero-phase')).toContainText(/4 de 6 · Documento de la courier/, {
      timeout: 15000,
    });
    await expect(hero).toHaveText('Emitir guía con Olva');
    await expect(hero, 'Olva no necesita sesión de Shalom').toBeEnabled();
    await expect(page.getByTestId('hero-cta-reason')).toContainText('Olva Courier');
    // …y el respaldo manual de la MISMA fase sigue disponible
    await expect(page.getByTestId('btn-register-guide')).toBeEnabled();
  });
});
