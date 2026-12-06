import { test, expect, Page } from '@playwright/test';
import { execSync } from 'node:child_process';

/**
 * T17 — Arreglo de las dos desviaciones de la demo T16:
 *
 *  1. La tarjeta «Guía · PIN de recojo» muestra la guía REAL persistida
 *     (GET /api/sales/orders fusiona shipping_guide_number /
 *     shipping_security_code) y conserva el estado pendiente SOLO cuando no
 *     existe guía: nunca se oculta un dato real, nunca se inventa uno.
 *     REGLA FUSE (2026-11-24): OLVA es envío a DOMICILIO — NO EXISTE PIN en
 *     Olva, así que para sus pedidos (#1727, #1731) la vista NO renderiza
 *     NINGÚN elemento de PIN (badge, campo ni mención de texto) y el diálogo
 *     «Registrar guía manual» es SOLO número de guía. Shalom (#1732, PIN
 *     PC3K) conserva su badge y su campo de PIN intactos.
 *  2. «Registrar guía manual»: UI nueva para
 *     POST /api/shipping/shipments/:orderNumber/register-guide (antes solo
 *     existía el endpoint), con diálogo unificado + confirmación success y
 *     registro real auditado (GUIDE_REGISTERED_MANUALLY).
 *
 * Reglas: los tests usan un valor de prueba obvio (TEST-REG-0001) sobre el
 * pedido #1731 (sin guía) y lo revierten con SQL al terminar — la BD queda
 * exactamente como estaba (guía/PIN/carrier/origen + la fila de auditoría
 * generada por el propio test). Como #1731 tiene hoy una guía REAL de la
 * courier, el beforeAll la oculta con el MISMO mecanismo de snapshot/restore
 * (T22, Option C) y el afterAll la devuelve intacta. El caso Shalom (#1732)
 * oculta SOLO su guía para abrir el diálogo y la devuelve con GUARD en el
 * finally y en afterAll (documento/ose irrecuperables: nunca se nulan).
 */

const TEST_GUIDE = 'TEST-REG-0001';
const SHOT_GUIDE = '/tmp/t17-guia-real.png';
const SHOT_REGISTER = '/tmp/t17-registro-manual.png';

const psql = (sql: string): string =>
  execSync(
    `docker exec fuse-postgres psql -U postgres -d fuse_control_db -t -A -F'|' -c ${JSON.stringify(sql)}`,
    { encoding: 'utf8' },
  ).trim();

const literal = (value: string) => (value ? `'${value.replace(/'/g, "''")}'` : 'NULL');

interface GuideCols {
  carrier: string;
  guide: string;
  pin: string;
  source: string;
  emitted: string;
  /**
   * Documento courier (PDF/data-URI) — INCLUIDO en el snapshot: es el dato
   * IRRECUPERABLE de #1731 (2026-11-24). Sin esta columna, un run que pise
   * `shipping_document_url` deja el PDF de la courier en NULL para siempre.
   */
  document: string;
  /** OSE id (Shalom) — misma razón: se fotografía y se devuelve intacto. */
  oseId: string;
}

/** Fotografía COMPLETA de las columnas de guía de un pedido (default #1731). */
const readGuideColumns = (orderNumber = '#1731'): GuideCols => {
  const out = psql(
    `SELECT COALESCE(shipping_carrier,''), COALESCE(shipping_guide_number,''), ` +
      `COALESCE(shipping_security_code,''), COALESCE(shipping_emission_source,''), ` +
      `COALESCE(shipping_emitted_at::text,''), COALESCE(shipping_document_url,''), ` +
      `COALESCE(shipping_ose_id,'') ` +
      `FROM orders_journal WHERE "orderNumber"='${orderNumber}'`,
  );
  const [carrier = '', guide = '', pin = '', source = '', emitted = '', document = '', oseId = ''] =
    out.split('|');
  return { carrier, guide, pin, source, emitted, document, oseId };
};

/** Devuelve un pedido a las columnas dadas (snapshot previo a la mutación). */
const restoreGuideColumns = (cols: GuideCols, orderNumber = '#1731') => {
  psql(
    `UPDATE orders_journal SET shipping_carrier=${literal(cols.carrier)}, ` +
      `shipping_guide_number=${literal(cols.guide)}, ` +
      `shipping_security_code=${literal(cols.pin)}, ` +
      `shipping_emission_source=${literal(cols.source)}, ` +
      `shipping_emitted_at=${literal(cols.emitted)}, ` +
      `shipping_document_url=${literal(cols.document)}, ` +
      `shipping_ose_id=${literal(cols.oseId)} ` +
      `WHERE "orderNumber"='${orderNumber}'`,
  );
  // Solo la fila de auditoría que creó ESTE test (valor de prueba), nunca una
  // auditoría real previa.
  psql(
    `DELETE FROM audit_logs WHERE "actionCode"='GUIDE_REGISTERED_MANUALLY' ` +
      `AND "payloadDiff"->>'guideNumber'=${literal(TEST_GUIDE)}`,
  );
};

/**
 * Estado SIN guía… pero CON su documento courier intacto y CON su courier:
 * ocultar la guía jamás nula `shipping_document_url`/`shipping_ose_id` (el PDF
 * no se puede volver a descargar, ver preventGuide en register-guide). El
 * carrier NO se borra: #1731 sigue siendo Olva mientras está sin guía (la
 * vista debe seguir resolviendo Olva → cero superficie PIN). Así un run
 * matado a mitad del spec deja el PDF aunque la guía siga oculta.
 */
const hideGuideCols = (cols: GuideCols): GuideCols => ({
  ...cols,
  guide: '',
  pin: '',
  source: '',
  emitted: '',
});

/** Estado vacío por defecto (solo antes de que exista un snapshot real). */
const EMPTY_COLS: GuideCols = {
  carrier: '',
  guide: '',
  pin: '',
  source: '',
  emitted: '',
  document: '',
  oseId: '',
};

/** Snapshot PRISTINO de #1731, capturado ANTES de que cualquier test muté. */
let originalCols: GuideCols = EMPTY_COLS;

/** Estado de flujo previo (T19): la fase de la courier es requisito del test. */
let originalFlowState = '';

const readFlowState = (orderNumber = '#1731'): string =>
  psql(
    `SELECT COALESCE(shipping_flow_state,'') FROM orders_journal WHERE "orderNumber"='${orderNumber}'`,
  );

const writeFlowState = (value: string, orderNumber = '#1731'): void => {
  psql(
    `UPDATE orders_journal SET shipping_flow_state=${value ? `'${value}'` : 'NULL'} ` +
      `WHERE "orderNumber"='${orderNumber}'`,
  );
};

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
  await page.waitForTimeout(500);
  return order;
};

test.beforeAll(() => {
  const current = readGuideColumns();
  if (current.guide === TEST_GUIDE) {
    // Run interrumpido de este mismo test: se limpia el valor de prueba.
    // El documento courier (si existe) NO se toca: es irrecoverable.
    restoreGuideColumns(hideGuideCols(current));
  }
  // Snapshot PRISTINO: se captura antes de mutar y se restaura al final
  // (incluye `shipping_document_url`: la pérdida de ese PDF en #1731 fue el
  // DATA LOSS de 2026-11-24).
  originalCols = readGuideColumns();
  // T22 (Option C) — #1731 tiene HOY una guía REAL de la courier (emitida por
  // fuera de esta suite): se oculta SOLO durante este spec, porque los casos
  // exigen el estado «sin guía», y se devuelve con `originalCols` en afterAll.
  if (originalCols.guide) restoreGuideColumns(hideGuideCols(originalCols));
  // T19: «Registrar guía manual» solo existe en la fase de la courier — el
  // test garantiza esa fase (se restaura en afterAll) para poder verificarla
  // aunque se ejecute en solitario.
  originalFlowState = readFlowState();
  if (!originalFlowState) writeFlowState('QUOTE_CONFIRMED');
});

test.afterAll(() => {
  // Best-effort: la restauración se repite para no dejar residuos
  try {
    restoreGuideColumns(originalCols);
  } catch {
    // Sin BD no hay nada que restaurar (el test ya habría fallado)
  }
  try {
    writeFlowState(originalFlowState);
  } catch {
    // best-effort
  }
  // ASERCIÓN de restauración: el PDF courier es irrecoverable, así que si el
  // snapshot no volvió íntegro el suite FALLA en lugar de silenciar la pérdida.
  try {
    const after = readGuideColumns();
    if (after.document !== originalCols.document) {
      throw new Error(
        `GUARD: shipping_document_url de #1731 no se restauró ` +
          `(snapshot ${originalCols.document.length} chars → ${after.document.length} chars). ` +
          'El documento courier no se puede volver a descargar.',
      );
    }
    if (originalCols.guide && after.guide !== originalCols.guide) {
      throw new Error(
        `GUARD: shipping_guide_number de #1731 no se restauró ` +
          `(${originalCols.guide} → ${after.guide || 'NULL'}).`,
      );
    }
  } catch (err: any) {
    if (String(err?.message || '').startsWith('GUARD:')) throw err;
    // Sin BD no hay nada que verificar
  }
});

test('T17 · La tarjeta muestra la guía REAL cuando existe (#1727) y pendiente cuando no (#1731)', async ({
  page,
}) => {
  await login(page);

  // --- Pedido CON guía real persistida (#1727) ---
  const withGuide = await openOrderView(page, '#1727');
  expect(withGuide.shippingGuideNumber, 'la guía real viene de GET /api/sales/orders').toBe(
    '46003610-26',
  );

  const card = page.locator('section[aria-label="Guía y PIN"]');
  await expect(card).toBeVisible();
  await expect(
    page.getByTestId('guide-real'),
    'la guía real persistida debe verse en la tarjeta',
  ).toHaveText(`Guía: ${withGuide.shippingGuideNumber}`);

  // Regla FUSE: #1727 es OLVA (envío a DOMICILIO) → CERO elementos de PIN.
  // Ningún badge (pin-real/pin-missing/pin-pending) y ninguna mención de PIN
  // en el render de la vista.
  await expect(page.getByTestId('pin-real'), 'Olva nunca muestra badge pin-real').toHaveCount(0);
  await expect(page.getByTestId('pin-missing'), 'Olva nunca muestra pin-missing').toHaveCount(0);
  await expect(page.getByTestId('pin-pending'), 'Olva nunca muestra pin-pending').toHaveCount(0);
  const cardText1727 = await card.innerText();
  expect(cardText1727, 'la tarjeta de un envío Olva no menciona PIN').not.toMatch(/\bPIN\b/);
  const body1727 = await page.locator('body').innerText();
  expect(body1727, 'la vista /sales/view de un envío Olva no renderiza NINGÚN PIN').not.toMatch(
    /\bPIN\b/,
  );

  // Entrega estimada: el endpoint no expone ETA real de la courier → estado honesto
  await expect(page.getByTestId('eta-no-real')).toContainText('Entrega estimada:');
  await expect(page.getByTestId('guide-pending')).toHaveCount(0);

  await card.screenshot({ path: SHOT_GUIDE });

  // --- Pedido SIN guía (#1731): el estado pendiente honesto se conserva ---
  const withoutGuide = await openOrderView(page, '#1731');
  expect(withoutGuide.shippingGuideNumber, '#1731 no debe tener guía').toBeNull();
  await expect(page.getByTestId('guide-pending')).toHaveText('Guía: pendiente de emisión');
  await expect(page.getByTestId('pin-pending'), 'Olva sin guía tampoco menciona PIN').toHaveCount(0);
  await expect(page.getByTestId('pin-missing')).toHaveCount(0);
  await expect(page.getByTestId('eta-pending')).toContainText(
    'Entrega estimada: se calcula con la guía',
  );
  await expect(page.getByTestId('guide-real')).toHaveCount(0);
  const body1731 = await page.locator('body').innerText();
  expect(body1731, 'la vista Olva «sin guía» no renderiza NINGÚN PIN').not.toMatch(/\bPIN\b/);
});

test('T17 · «Registrar guía manual» en OLVA: diálogo SOLO con guía (cero PIN) + registro real (#1731)', async ({
  page,
}) => {
  await login(page);
  // try/finally A NIVEL DE TEST: el documento courier de #1731 es
  // IRRECUPERABLE (no existe endpoint de re-descarga), así que el snapshot se
  // devuelve aunque una aserción falle — no solo en afterAll.
  try {
    // Arranque limpio SIN guía (el snapshot real — guía + documento courier —
    // se devuelve en el finally y en afterAll; T22/Option C).
    restoreGuideColumns(hideGuideCols(originalCols));

    const order = await openOrderView(page, '#1731');
    expect(order.shippingGuideNumber, '#1731 arranca sin guía').toBeNull();

    const registerBtn = page.getByTestId('btn-register-guide');
    await expect(registerBtn, 'sin guía el registro manual está disponible').toBeEnabled();
    await registerBtn.click();

    // --- Modal unificado: en OLVA es SOLO número de guía (regla FUSE) ---
    const dialog = page.getByRole('dialog').filter({ hasText: 'Registrar guía manual' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Si la courier te dio la guía por fuera');
    await expect(dialog).toContainText('anótala aquí para continuar con el pedido');
    const guideInput = page.getByTestId('register-guide-number');
    const nextBtn = page.getByTestId('register-guide-next');
    await expect(guideInput).toBeVisible();
    // CERO superficie de PIN para Olva: sin input, sin pista y sin validación
    await expect(page.getByTestId('register-guide-pin'), 'Olva no pide PIN').toHaveCount(0);
    await expect(page.getByTestId('register-guide-pin-error')).toHaveCount(0);
    expect(await dialog.innerText(), 'el diálogo de Olva no menciona PIN').not.toMatch(/\bPIN\b/);
    await expect(nextBtn, 'sin número de guía no se continúa').toBeDisabled();

    await guideInput.fill(TEST_GUIDE);
    await expect(nextBtn, 'con solo la guía ya se puede continuar').toBeEnabled();
    await page.screenshot({ path: SHOT_REGISTER });

    // --- Confirmación success con la consecuencia ANTES de enviar ---
    await nextBtn.click();
    const confirm = page.getByRole('dialog').filter({ hasText: 'Confirmar registro manual' });
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText(TEST_GUIDE);
    await expect(confirm).toContainText('Quedará registrada con tu nombre y hora');
    await expect(confirm).toContainText('¿Confirmar?');
    expect(await confirm.innerText(), 'la confirmación de Olva tampoco menciona PIN').not.toMatch(
      /\bPIN\b/,
    );
    await confirm.getByRole('button', { name: 'Registrar guía', exact: true }).click();

    // --- Éxito: la tarjeta refresca y muestra la guía real registrada (y
    //     NINGÚN badge de PIN aparece: el registro manual de Olva no crea uno) ---
    await expect(page.getByTestId('guide-real')).toHaveText(`Guía: ${TEST_GUIDE}`, {
      timeout: 15000,
    });
    await expect(page.getByTestId('pin-real')).toHaveCount(0);
    await expect(page.getByTestId('pin-missing')).toHaveCount(0);
    await expect(page.getByTestId('pin-pending')).toHaveCount(0);
    await expect(page.getByTestId('register-guide-result')).toContainText(TEST_GUIDE);
    await expect(registerBtn, 'con guía ya no se puede registrar otra').toBeDisabled();
    await expect(page.getByTestId('btn-register-guide-reason')).toContainText(TEST_GUIDE);

    // --- El historial muestra el evento de auditoría real ---
    await page.getByRole('button', { name: 'Ver historial de esta venta' }).click();
    const hist = page.getByTestId('hist-dialog');
    await expect(hist).toBeVisible();
    await expect(
      hist.getByTestId('hist-event').filter({ hasText: 'Guía registrada manualmente' }).first(),
    ).toBeVisible({ timeout: 10000 });
    await hist.getByRole('button', { name: 'Cerrar' }).click();

    // --- Reinicio SQL: la tarjeta vuelve al estado pendiente honesto (la guía
    //     real + el documento courier se devuelven en el finally; aquí NO debe
    //     restaurarse o el estado no es "pendiente") ---
    restoreGuideColumns(hideGuideCols(originalCols));
    await page.reload();
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(500);
    await expect(page.getByTestId('guide-pending')).toHaveText('Guía: pendiente de emisión');
    await expect(page.getByTestId('btn-register-guide')).toBeEnabled();
  } finally {
    restoreGuideColumns(originalCols);
  }
});

test('T17 · Botón «Registrar guía manual» deshabilitado con motivo cuando ya existe guía o es recojo', async ({
  page,
}) => {
  await login(page);

  // Con guía real (#1727): deshabilitado + motivo visible
  await openOrderView(page, '#1727');
  const withGuideBtn = page.getByTestId('btn-register-guide');
  await expect(withGuideBtn).toBeDisabled();
  await expect(page.getByTestId('btn-register-guide-reason')).toContainText('46003610-26');

  // Recojo en tienda (#1725): no lleva guía de courier → también con motivo
  await openOrderView(page, '#1725');
  const recojoBtn = page.getByTestId('btn-register-guide');
  await expect(recojoBtn).toBeDisabled();
  await expect(page.getByTestId('btn-register-guide-reason')).toContainText('Recojo en tienda');
});

// ---------------------------------------------------------------------------
// Shalom (entrega en agencia) — CONTRAPARTE de la regla Olva: el PIN de
// Shalom SÍ existe y no cambia. #1732 tiene guía real 105143111 con PIN real
// PC3K: el badge se verifica con la guía INTACTA y, para poder abrir el
// diálogo, se oculta SOLO la guía con el patrón snapshot/restore + try/finally
// GUARD (documento/ose Shalom también son irrecoverables: se devuelven íntegros
// y un fallo de restauración FALLA el test, nunca silencia la pérdida).
// ---------------------------------------------------------------------------
let originalCols1732: GuideCols = EMPTY_COLS;
let originalFlowState1732 = '';
let ran1732 = false;

test.afterAll(() => {
  if (!ran1732) return;
  try {
    restoreGuideColumns(originalCols1732, '#1732');
    writeFlowState(originalFlowState1732, '#1732');
    const after = readGuideColumns('#1732');
    if (after.guide !== originalCols1732.guide || after.document !== originalCols1732.document) {
      throw new Error(
        `GUARD: columnas de guía de #1732 no se restauraron ` +
          `(${originalCols1732.guide || 'NULL'} → ${after.guide || 'NULL'}; ` +
          `documento ${originalCols1732.document.length} → ${after.document.length} chars)`,
      );
    }
  } catch (err: any) {
    if (String(err?.message || '').startsWith('GUARD:')) throw err;
    // Sin BD no hay nada que restaurar (el test ya habría fallado antes)
  }
});

test('T17 · Shalom (#1732) conserva su PIN: badge «PIN: PC3K» y campo de PIN en el diálogo', async ({
  page,
}) => {
  await login(page);
  originalCols1732 = readGuideColumns('#1732');
  originalFlowState1732 = readFlowState('#1732');
  ran1732 = true;
  try {
    // (1) Con su guía REAL: el badge de PIN de Shalom se pinta tal cual
    const withGuide = await openOrderView(page, '#1732');
    const realPin = String(withGuide.shippingSecurityCode || '').trim();
    expect(realPin, '#1732 es Shalom con PIN real persistido (PC3K)').not.toBe('');
    await expect(page.getByTestId('guide-real')).toHaveText(
      `Guía: ${withGuide.shippingGuideNumber}`,
    );
    await expect(page.getByTestId('pin-real')).toHaveText(`PIN: ${realPin}`);
    await expect(page.getByTestId('pin-missing')).toHaveCount(0);
    expect(
      await page.locator('body').innerText(),
      'la vista de un pedido Shalom SÍ muestra su PIN real',
    ).toContain(`PIN: ${realPin}`);

    // (2) Fase de la courier + guía oculta (snapshot/restore) → el diálogo de
    //     Shalom SÍ pide el PIN (4 caracteres alfanuméricos)
    if (!originalFlowState1732) writeFlowState('QUOTE_CONFIRMED', '#1732');
    restoreGuideColumns(hideGuideCols(originalCols1732), '#1732');
    await page.reload();
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(500);
    await expect(page.getByTestId('guide-pending')).toHaveText('Guía: pendiente de emisión');
    await expect(page.getByTestId('pin-pending')).toContainText('PIN: se genera con la guía');

    const registerBtn = page.getByTestId('btn-register-guide');
    await expect(registerBtn, 'Shalom sin guía sí puede registrarse a mano').toBeEnabled();
    await registerBtn.click();
    const dialog = page.getByRole('dialog').filter({ hasText: 'Registrar guía manual' });
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId('register-guide-number')).toBeVisible();
    const pinInput = page.getByTestId('register-guide-pin');
    await expect(pinInput, 'Shalom conserva su campo de PIN').toBeVisible();

    await page.getByTestId('register-guide-number').fill('T17-SHALOM-0001');
    await pinInput.fill('12');
    await expect(page.getByTestId('register-guide-pin-error')).toContainText('4 caracteres');
    await expect(page.getByTestId('register-guide-next'), 'PIN inválido no se envía').toBeDisabled();
    await pinInput.fill('PC3K');
    await expect(page.getByTestId('register-guide-pin-error')).toHaveCount(0);
    await expect(page.getByTestId('register-guide-next')).toBeEnabled();

    // Nada real se registra: cancelar (la guía se devuelve con GUARD abajo)
    await dialog.getByRole('button', { name: 'Cancelar' }).click();
  } finally {
    restoreGuideColumns(originalCols1732, '#1732');
    writeFlowState(originalFlowState1732, '#1732');
    const after = readGuideColumns('#1732');
    if (
      after.guide !== originalCols1732.guide ||
      after.document !== originalCols1732.document ||
      after.oseId !== originalCols1732.oseId
    ) {
      throw new Error(
        `GUARD: #1732 no volvió íntegra al salir ` +
          `(guía ${originalCols1732.guide || 'NULL'} → ${after.guide || 'NULL'}, ` +
          `documento ${originalCols1732.document.length} → ${after.document.length} chars)`,
      );
    }
  }
});
