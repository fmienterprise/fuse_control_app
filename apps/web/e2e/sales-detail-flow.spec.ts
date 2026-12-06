import { test, expect } from '@playwright/test';
import { execSync } from 'node:child_process';

/**
 * T28 — columnas de flujo/cotización PRISTINAS de #1727. El caso T13
 * blanquea su flujo para arrancar en fase 1; aquí se fotografía ANTES y se
 * devuelve en afterAll: la suite jamás deja en NULL el flujo real de
 * #1727 ni pisa la tarifa guardada.
 */
interface FlowCols {
  flow: string;
  responsibleName: string;
  responsibleAt: string;
  bulto: string;
  zona: string;
  tariff: string;
}

let pristineFlow1727: FlowCols | null = null;

const psqlValue = (sql: string): string =>
  execSync(
    `docker exec fuse-postgres psql -U postgres -d fuse_control_db -t -A -c ${JSON.stringify(sql)}`,
    { encoding: 'utf8' },
  ).trim();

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

/**
 * S2/S3 — Botón "Ver" en la fila de /sales y vista de detalle del pedido.
 * Samir: "BOTON VER EN LA FILA. DENTRO DE VER SE PUEDE VER , DATOS DEL CLIENTE,
 * DETALLE DEL PEDIDO, SI ES RECOJO EN TIENDA TIENE UN FLUJO, SI ES ENVIO TIENE OTRO FLUJO."
 */
test.describe('Registro de Ventas — Botón Ver y detalle del pedido (S2/S3)', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('http://localhost:3020/sign-in');
    await page.fill('input[type="email"]', 'samir@fuseapprl.com');
    await page.fill('input[type="password"]', 'FuseSamir2026!');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/overview');
    await page.goto('/sales');
    await page.waitForLoadState('networkidle');
  });

  test('cada fila tiene botón "Ver" y abre la vista de detalle con cliente, pedido y flujo', async ({
    page,
  }) => {
    // El pedido #1725 es RECOJO EN TIENDA (documentTypeId 49) — debe mostrar su flujo
    await page.fill('input[placeholder*="Buscar"]', '#1725');
    await page.waitForTimeout(800);

    const row = page.locator('tbody tr', { hasText: '#1725' }).first();
    await expect(row).toBeVisible();

    // Botón "Ver" en la fila (S3: "BOTON VER EN LA FILA")
    const verBtn = row.locator('button', { hasText: 'Ver' }).first();
    await expect(verBtn).toBeVisible();
    await verBtn.click();

    // Abre la vista de detalle del pedido (URL navegable)
    await page.waitForURL('**/sales/view?uuid=*', { timeout: 10000 });

    // Datos del cliente (S3)
    await expect(page.getByText('George Albert Ccapa Chambi')).toBeVisible();
    await expect(page.getByText('72188944', { exact: true })).toBeVisible();

    // Detalle del pedido (S3)
    await expect(page.getByText('#1725')).toBeVisible();

    // Bifurcación: este pedido es RECOJO EN TIENDA → su flujo propio (S3)
    await expect(page.getByText(/Recojo en Tienda/i).first()).toBeVisible();
  });

  test('un pedido de ENVÍO muestra el flujo de envío con su módulo logístico (S3/S4)', async ({
    page,
  }) => {
    // #1727 es ENVÍO (documentTypeId 50, Lima)
    await page.fill('input[placeholder*="Buscar"]', '#1727');
    await page.waitForTimeout(800);

    const row = page.locator('tbody tr', { hasText: '#1727' }).first();
    await row.locator('button', { hasText: 'Ver' }).first().click();
    await page.waitForURL('**/sales/view?uuid=*', { timeout: 10000 });

    // Cliente y detalle
    await expect(page.getByText('Fabrizio Rodriguez Dominguez', { exact: true })).toBeVisible();

    // Flujo de envío + módulo logístico individual estilo 360° (S4):
    // fase/timeline del envío y datos de guía o courier
    await expect(page.getByText(/Flujo de Env[ií]o/i).first()).toBeVisible();
    await expect(page.getByText(/Fase|Timeline|Seguimiento/i).first()).toBeVisible();
    await expect(page.getByText(/Gu[ií]a|Courier/i).first()).toBeVisible();
  });

  test('panel operativo: Datos del pedido, historial, timeline y acción heroica (#1727)', async ({
    page,
  }) => {
    // Slice 1 — panel operativo (design/venta-detalle-ux/01-panel-operativo.html)
    await page.fill('input[placeholder*="Buscar"]', '#1727');
    await page.waitForTimeout(800);

    const row = page.locator('tbody tr', { hasText: '#1727' }).first();
    await expect(row).toBeVisible();
    await row.locator('button', { hasText: 'Ver' }).first().click();
    await page.waitForURL('**/sales/view?uuid=*', { timeout: 10000 });

    // (1) Card «Datos del pedido»
    await expect(page.getByRole('heading', { name: 'Datos del pedido' })).toBeVisible();

    // Botón «Ver historial de esta venta» en la cabecera del card
    await expect(page.getByRole('button', { name: 'Ver historial de esta venta' })).toBeVisible();

    // (5) Sin placeholder muerto de timeline: la tarjeta de seguimiento solo
    // existe cuando la courier devuelve datos reales (T19)
    await expect(page.getByText(/Timeline del envío/)).toHaveCount(0);
    await expect(page.getByText(/Los eventos del courier aparecen al emitir la guía/)).toHaveCount(0);

    // (3) Hero de acción: el botón primario de la próxima acción debe ser visible
    await expect(page.getByTestId('sales-hero-action')).toBeVisible();
  });

  // Slice 2 — HU-009: observaciones reales + historial real
  test('HU-009: publicar observación "unir pedidos" la muestra en rojo y en el historial (#1727)', async ({
    page,
  }) => {
    await page.fill('input[placeholder*="Buscar"]', '#1727');
    await page.waitForTimeout(800);

    const row = page.locator('tbody tr', { hasText: '#1727' }).first();
    await expect(row).toBeVisible();
    await row.locator('button', { hasText: 'Ver' }).first().click();
    await page.waitForURL('**/sales/view?uuid=*', { timeout: 10000 });

    const comment = 'Unir el pedido #1727 con el #1728';

    // Formulario habilitado + publicación real
    const textarea = page.locator('#obsInput');
    await expect(textarea).toBeEnabled();
    await textarea.fill(comment);
    await page.getByRole('button', { name: 'Guardar comentario' }).click();

    // Aparece con la alerta roja de "unir pedidos" (kind UNIR_PEDIDOS)
    const alert = page.getByTestId('obs-alert').filter({ hasText: comment });
    await expect(alert).toBeVisible({ timeout: 10000 });
    await expect(alert).toContainText('Unir pedidos');

    // Contador de observaciones refleja el registro real (badge del encabezado;
    // la sección ya no usa colapsables — artboard aprobado). La importación
    // AUTOMÁTICA de BSale puede sumar notas reales mientras el panel carga, así
    // que el badge se compara con la lista REAL renderizada, nunca con un
    // número fijo.
    const obsRows = page.locator('[data-testid="obs-entry"], [data-testid="obs-alert"]');
    await expect
      .poll(
        async () => {
          const rendered = await obsRows.count();
          const badge = await page.locator('#comentarios-pedido h2').innerText();
          return rendered > 0 && badge.includes(String(rendered));
        },
        { timeout: 15000 },
      )
      .toBe(true);

    // También aparece en el historial de la venta (evento real, fuente Usuario)
    await page.getByRole('button', { name: 'Ver historial de esta venta' }).click();
    const histEvents = page.getByTestId('hist-event').filter({ hasText: comment });
    await expect(histEvents.first()).toBeVisible({ timeout: 10000 });
    // El evento de la observación es de fuente Usuario (la auditoría adjunta es Sistema)
    await expect(histEvents.filter({ hasText: 'Usuario' }).first()).toBeVisible();
  });

  // Slice 3 — F2/F3: mensaje honesto al cliente y rótulo 4×6 en MODAL (sin popup)
  // Nota T13: las aserciones originales (guía/PIN dentro del mensaje y rótulo en
  // ventana nueva) se actualizaron al contrato corregido — cero datos simulados y
  // rótulo en modal imprimible (feedback del usuario, fixes 3 y 5).
  test('slice 3: mensaje al cliente honesto y rótulo 4×6 en modal con código de barras (#1727)', async ({
    page,
  }) => {
    // La guía real existe (GET /api/shipping/shipments): el MENSAJE y el RÓTULO
    // no la filtran ni inventan un PIN (cero datos simulados). La tarjeta
    // Guía·PIN sí la muestra — ver T17 en el test «T13» de abajo.
    const shipment = await page.evaluate(async () => {
      const res = await fetch('/api/shipping/shipments', { credentials: 'include' });
      const data = await res.json();
      return (data.items || []).find((s: any) => s.orderNumber === '#1727') || null;
    });
    expect(shipment, 'GET /api/shipping/shipments debe devolver un envío para #1727').not.toBeNull();
    const guide: string = shipment.guideNumber;

    await page.fill('input[placeholder*="Buscar"]', '#1727');
    await page.waitForTimeout(800);
    const row = page.locator('tbody tr', { hasText: '#1727' }).first();
    await expect(row).toBeVisible();
    await row.locator('button', { hasText: 'Ver' }).first().click();
    await page.waitForURL('**/sales/view?uuid=*', { timeout: 10000 });

    // F3 — «Mensaje para el cliente» abre el diálogo con cuerpo no vacío y sin guía/PIN inventados
    await page.getByRole('button', { name: 'Mensaje para el cliente' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('#1727');
    const msgText = await page.getByTestId('client-message-text').innerText();
    expect(msgText.trim().length, 'el cuerpo del mensaje no debe estar vacío').toBeGreaterThan(0);
    // T19b — con guía emitida el mensaje la informa TAL CUAL (nunca inventada)
    expect(msgText, 'el mensaje debe informar la guía real cuando existe').toContain(
      `Tu guía: ${guide}`,
    );
    expect(msgText, 'el mensaje no debe inventar un PIN').not.toMatch(/PIN: \d/);
    expect(msgText).not.toContain('La guía de seguimiento y el PIN de recojo te los compartiremos');

    // Enlace real a WhatsApp con el mensaje compuesto
    const wa = dialog.getByRole('link', { name: /WhatsApp/i });
    await expect(wa).toBeVisible();
    const href = await wa.getAttribute('href');
    expect(href).toContain('https://wa.me/51');
    expect(href).toContain(encodeURIComponent('#1727'));

    await page.screenshot({ path: '/tmp/t9-mensaje.png' });
    await dialog.getByRole('button', { name: 'Cerrar' }).click();
    await expect(dialog).toBeHidden();

    // F2 — «Ver rótulo de envío 4×6» abre un MODAL centrado (sin ventana nueva)
    // con código de barras y la guía REAL cuando existe
    const rotuloBtn = page.getByRole('button', { name: 'Ver rótulo de envío 4×6' });
    await expect(rotuloBtn).toBeEnabled();
    await rotuloBtn.click();
    const rotulo = page.getByTestId('rotulo-dialog');
    await expect(rotulo).toBeVisible();
    await expect(rotulo.locator('svg[data-barcode="code39"]')).toBeAttached();
    await expect(rotulo).toContainText(`Guía: ${guide}`);
    expect(await rotulo.innerText(), 'el rótulo imprime la guía real de la courier').toContain(
      guide,
    );
    // El botón de impresión vive en el pie FIJO del modal (nunca bajo el pliegue)
    await expect(rotulo.locator('footer').getByTestId('print-rotulo')).toBeInViewport();
    await page.screenshot({ path: '/tmp/t9-rotulo.png' });
    await rotulo.getByRole('button', { name: 'Cerrar' }).click();
    await expect(rotulo).toBeHidden();
  });

  // Slice T13 + T17 — feedback de usuario: flujo corregido (courier antes que
  // cotización), tarjeta Guía·PIN con el contrato T17 (guía REAL cuando existe,
  // estado pendiente SOLO cuando no la hay), rótulo en modal (sin popup) y
  // diálogo de mensaje con cuerpo no vacío.
  test('T13: paso 1 «Elegir courier», guía real o pendiente según exista, rótulo en modal y mensaje sin cuerpo vacío (#1727)', async ({
    page,
  }) => {
    // Guía real del endpoint: el test NO asume valores, toma los del endpoint
    const shipment = await page.evaluate(async () => {
      const res = await fetch('/api/shipping/shipments', { credentials: 'include' });
      const data = await res.json();
      return (data.items || []).find((s: any) => s.orderNumber === '#1727') || null;
    });
    expect(shipment, 'GET /api/shipping/shipments debe devolver un envío para #1727').not.toBeNull();
    const guide: string = shipment.guideNumber;

    // Fuente de verdad de la tarjeta: GET /api/sales/orders (T15 fusiona las
    // columnas de flujo, incluido el PIN real)
    const order = await page.evaluate(async () => {
      const res = await fetch('/api/sales/orders', { credentials: 'include' });
      const data = await res.json();
      return (data.items || []).find((x: any) => x.orderNumber === '#1727') || null;
    });
    expect(order, 'debe existir el pedido #1727').not.toBeNull();
    expect(order.shippingGuideNumber, '#1727 debe tener guía real persistida').toBeTruthy();

    // T13 corre con el flujo SIN INICIAR: se reinician solo las columnas de
    // flujo AÑADIDAS (SQL plano) — el estado fiscal jamás se toca.
    // T28 — antes se fotografía el flujo real de #1727 (se restaura en afterAll).
    try {
      pristineFlow1727 = readFlowCols('#1727');
      execSync(
        `docker exec fuse-postgres psql -U postgres -d fuse_control_db -c "UPDATE orders_journal SET shipping_flow_state=NULL, quote_bulto=NULL, quote_zona=NULL, quote_tariff_pen=NULL, \\"responsibleName\\"=NULL, \\"responsibleAt\\"=NULL WHERE \\"orderNumber\\"='#1727'"`,
        { stdio: 'ignore' },
      );
    } catch {
      // best-effort: si la BD no está disponible, el test dirá la verdad
    }

    await page.fill('input[placeholder*="Buscar"]', '#1727');
    await page.waitForTimeout(800);
    const row = page.locator('tbody tr', { hasText: '#1727' }).first();
    await expect(row).toBeVisible();
    await row.locator('button', { hasText: 'Ver' }).first().click();
    await page.waitForURL('**/sales/view?uuid=*', { timeout: 10000 });

    // (a) Flujo corregido: paso 1 «Elegir courier» → paso 2 «Cotizar» (courier primero)
    const steps = page.locator('section[aria-label="Fases del flujo"] ol li');
    await expect(steps.nth(0)).toContainText('Elegir courier');
    await expect(steps.nth(1)).toContainText('Cotizar');

    // T15 — la fase se deriva de shipping_flow_state (no del estado fiscal):
    // #1727 arranca sin cotización confirmada → fase 1, «Confirmar cotización»
    // HABILITADO con sus controles reales (nunca una acción falsa).
    const heroAction = page.getByTestId('sales-hero-action');
    // #1727 es OLVA (domicilio): su flujo son 6 fases SIN la fase de PIN
    await expect(page.getByText(/Fase 1 de 6 · Elegir courier/)).toBeVisible();
    await expect(heroAction).toBeEnabled();
    await expect(heroAction).toHaveText('Confirmar cotización');
    await expect(page.getByTestId('hero-cta-reason')).toContainText('Confirma la tarifa');
    // Selector editable de courier (preselección real: variante 453 = Lima y Callao)
    const courierSelect = page.getByTestId('courier-select');
    await expect(courierSelect).toBeVisible();
    await expect(courierSelect).toHaveValue('olva');
    // Calculadora real de cotización: tarifa oficial visible (S/ X)
    await expect(page.getByTestId('quote-amount')).toContainText(/S\/?\s?\d/);

    // (b) Contrato T17: la guía REAL persistida se muestra en la tarjeta
    // (nunca se oculta un dato real); el PIN solo si la courier lo devolvió.
    const guideCard = page.locator('section[aria-label="Guía y PIN"]');
    await expect(guideCard).toContainText(`Guía: ${order.shippingGuideNumber}`);
    await expect(page.getByTestId('guide-real')).toHaveText(`Guía: ${order.shippingGuideNumber}`);
    const guideCardText = await guideCard.innerText();
    const realPin = String(order.shippingSecurityCode || '').trim();
    if (realPin) {
      expect(guideCardText, 'con PIN real persistido se muestra el PIN real').toContain(
        `PIN: ${realPin}`,
      );
    } else {
      expect(guideCardText, 'no debe aparecer «PIN: <dígitos>» sin PIN real').not.toMatch(
        /PIN: \d/,
      );
    }

    // Seguimiento del envío (T22): la tarjeta SIEMPRE está visible; sin datos
    // reales de la courier muestra su estado vacío honesto (nunca se oculta)
    const timeline = page.locator('section[aria-label="Seguimiento del envío"]');
    await expect(timeline, 'la tarjeta de seguimiento nunca se oculta (T22)').toBeVisible();
    if ((await timeline.getByTestId('tracking-event').count()) === 0) {
      await expect(timeline.getByTestId('tracking-empty')).toHaveText(
        'Aún sin eventos del courier',
      );
    }
    expect(await page.locator('body').innerText()).not.toContain(
      'Los eventos del courier aparecen al emitir la guía',
    );

    // (c) Rótulo: modal centrado (sin popup) con código de barras y la guía REAL
    let popupOpened = false;
    page.on('popup', () => {
      popupOpened = true;
    });
    await page.getByTestId('btn-rotulo').click();
    const rotuloDialog = page.getByTestId('rotulo-dialog');
    await expect(rotuloDialog).toBeVisible();
    await expect(rotuloDialog.locator('svg[data-barcode="code39"]')).toBeAttached();
    await expect(rotuloDialog).toContainText(`Guía: ${guide}`);
    await expect(rotuloDialog.getByTestId('print-rotulo')).toBeVisible();
    expect(popupOpened, 'el rótulo no debe abrir una ventana nueva').toBe(false);
    await rotuloDialog.getByRole('button', { name: 'Cerrar' }).click();
    await expect(rotuloDialog).toBeHidden();

    // (d) Mensaje para el cliente: el cuerpo del diálogo NO está vacío y es honesto
    await page.getByRole('button', { name: 'Mensaje para el cliente' }).click();
    const msgDialog = page.getByTestId('client-message-dialog');
    await expect(msgDialog).toBeVisible();
    const msgBody = page.getByTestId('client-message-text');
    await expect(msgBody).toBeVisible();
    const bodyText = (await msgBody.innerText()).trim();
    expect(bodyText.length, 'el cuerpo del mensaje no debe estar vacío').toBeGreaterThan(0);
    expect(bodyText).toContain('#1727');
    expect(bodyText, 'el mensaje no debe inventar PIN').not.toMatch(/PIN: \d/);
    // T19b — la guía real viaja en el mensaje (nunca una inventada)
    expect(bodyText, 'el mensaje informa la guía real cuando existe').toContain(
      `Tu guía: ${guide}`,
    );
    await msgDialog.getByRole('button', { name: 'Cerrar' }).click();

    // Captura del panel completo: el scroll del detalle es INTERNO (contenedor
    // overflow-y-auto), por lo que fullPage solo alcanza el viewport — se amplía
    // el viewport a la altura real del contenido antes de capturar.
    const contentHeight = await page.evaluate(() => {
      const el = document.querySelector('div.flex-1.overflow-y-auto');
      return el ? el.scrollHeight : 0;
    });
    if (contentHeight > 0) {
      await page.setViewportSize({ width: 1440, height: Math.min(contentHeight + 10, 4200) });
      await page.waitForTimeout(800);
    }
    await page.screenshot({ path: '/tmp/t13-panel.png' });

    // (e) T17 — pedido SIN guía: la tarjeta conserva el estado pendiente
    // honesto (el otro lado del mismo contrato). #1732 ya tiene su guía REAL
    // (105143111, emitida con Caja M), así que se oculta TEMPORALMENTE con el
    // patrón snapshot/restore y se devuelve intacta al final: cero datos
    // reales alterados. El snapshot es COMPLETO (incluye carrier + documento
    // courier + source/emitted/ose): el PDF de una courier no se puede volver
    // a descargar, por eso se fotografía y se restaura en finally.
    const sql = (q: string) =>
      execSync(
        `docker exec fuse-postgres psql -U postgres -d fuse_control_db -t -A -F'|' -c ${JSON.stringify(q)}`,
        { encoding: 'utf8' },
      );
    const original = sql(
      `SELECT coalesce(shipping_carrier,'') || '|' || coalesce(shipping_guide_number,'') || '|' || ` +
        `coalesce(shipping_security_code,'') || '|' || coalesce(shipping_emission_source,'') || '|' || ` +
        `coalesce(shipping_emitted_at::text,'') || '|' || coalesce(shipping_document_url,'') || '|' || ` +
        `coalesce(shipping_ose_id,'') FROM orders_journal WHERE "orderNumber"='#1732'`,
    ).trim();
    sql(
      `UPDATE orders_journal SET shipping_guide_number=NULL, shipping_security_code=NULL, shipping_ose_id=NULL WHERE "orderNumber"='#1732'`,
    );
    try {
      const noGuide = await page.evaluate(async () => {
        const res = await fetch('/api/sales/orders', { credentials: 'include' });
        const data = await res.json();
        return (data.items || []).find((x: any) => x.orderNumber === '#1732') || null;
      });
      expect(noGuide, 'debe existir el pedido #1732').not.toBeNull();
      expect(noGuide.shippingGuideNumber, '#1732 sin guía tras el ocultamiento').toBeNull();
      await page.goto(`/sales/view?uuid=${noGuide.id}`);
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(500);
      await expect(page.getByTestId('guide-pending')).toHaveText('Guía: pendiente de emisión');
      await expect(page.getByTestId('pin-pending')).toContainText('PIN: se genera con la guía');
      await expect(page.getByTestId('eta-pending')).toContainText(
        'Entrega estimada: se calcula con la guía',
      );
      await expect(page.getByTestId('guide-real')).toHaveCount(0);
    } finally {
      const [carrier, g, p, source, emitted, doc, o] = original.split('|');
      sql(
        `UPDATE orders_journal SET shipping_carrier=${carrier ? `'${carrier}'` : 'NULL'}, ` +
          `shipping_guide_number=${g ? `'${g}'` : 'NULL'}, shipping_security_code=${p ? `'${p}'` : 'NULL'}, ` +
          `shipping_emission_source=${source ? `'${source}'` : 'NULL'}, ` +
          `shipping_emitted_at=${emitted ? `'${emitted}'` : 'NULL'}, ` +
          `shipping_document_url=${doc ? `'${doc}'` : 'NULL'}, ` +
          `shipping_ose_id=${o ? `'${o}'` : 'NULL'} WHERE "orderNumber"='#1732'`,
      );
      // GUARD: si el documento courier no volvió íntegro, el suite FALLA en
      // lugar de silenciar una pérdida irreversible.
      const after = sql(
        `SELECT coalesce(shipping_document_url,'') FROM orders_journal WHERE "orderNumber"='#1732'`,
      ).trim();
      if (after !== doc) {
        throw new Error(
          `GUARD: shipping_document_url de #1732 no se restauró ` +
            `(${doc.length} chars → ${after.length} chars).`,
        );
      }
    }
  });

  // Slice T13b — artboard aprobado: sección de dos columnas SIN colapsables +
  // diálogo de confirmación reutilizable con botón DANGER antes de eliminar.
  test('T13b: sección sin colapsables y confirmación danger al eliminar comentario (#1727)', async ({
    page,
  }) => {
    // Comentario temporal creado y borrado por el propio test (no toca datos del usuario)
    const orderId = await page.evaluate(async () => {
      const res = await fetch('/api/sales/orders', { credentials: 'include' });
      const data = await res.json();
      const o = (data.items || []).find((x: any) => x.orderNumber === '#1727');
      return o ? o.id : null;
    });
    expect(orderId, 'debe existir el pedido #1727').not.toBeNull();
    const marker = `T13b comentario temporal ${Date.now()}`;
    await page.evaluate(
      async ({ orderId, marker }) => {
        await fetch(`/api/sales/orders/${orderId}/observations`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: marker }),
        });
      },
      { orderId, marker },
    );

    await page.goto(`/sales/view?uuid=${orderId}`);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(500);

    // (1) Sección aprobada: dos columnas SIEMPRE visibles, sin <details>/<summary>
    await expect(page.getByTestId('col-productos')).toBeVisible();
    await expect(page.getByTestId('col-comentarios')).toBeVisible();
    await expect(page.getByTestId('col-productos')).toContainText('Productos del envío');
    await expect(page.getByTestId('col-comentarios')).toContainText(
      'Comentarios y observaciones',
    );
    expect(await page.locator('details').count(), 'no debe haber elementos <details>').toBe(0);
    expect(await page.locator('summary').count(), 'no debe haber elementos <summary>').toBe(0);

    // (2) Eliminar exige confirmación: sin borrado inmediato + diálogo con botón danger
    const entries = page.locator('[data-testid="obs-entry"], [data-testid="obs-alert"]');
    const entry = page.getByTestId('obs-entry').filter({ hasText: marker });
    await expect(entry).toBeVisible();
    const before = await entries.count();

    await entry.getByRole('button', { name: 'Eliminar' }).click();
    await expect(entry, 'sin borrado inmediato al hacer clic en Eliminar').toBeVisible();
    expect(await entries.count(), 'el conteo no cambia sin confirmar').toBe(before);

    const dialog = page.getByRole('dialog').filter({ hasText: 'Eliminar comentario' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('¿Eliminar la observación de');
    await expect(dialog).toContainText('Esta acción queda registrada en el historial.');

    // Teclado: el foco entra al diálogo
    const focusInDialog = await page.evaluate(
      () => document.activeElement?.closest('[role="dialog"]') !== null,
    );
    expect(focusInDialog, 'el foco debe entrar al diálogo').toBe(true);

    // Botón de confirmación DANGER (#DC2626)
    const confirmBtn = dialog.getByRole('button', { name: 'Eliminar', exact: true });
    await expect(confirmBtn).toBeVisible();
    const confirmBg = await confirmBtn.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(confirmBg, 'el botón de confirmar debe ser danger (#DC2626)').toBe('rgb(220, 38, 38)');

    // Cancelar → la observación sigue presente
    await dialog.getByRole('button', { name: 'Cancelar' }).click();
    await expect(dialog).toBeHidden();
    await expect(entry).toBeVisible();

    // Escape cierra el diálogo sin borrar
    await entry.getByRole('button', { name: 'Eliminar' }).click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(entry).toBeVisible();

    // Confirmar → entonces sí se elimina (borrado optimista con rollback si falla)
    await entry.getByRole('button', { name: 'Eliminar' }).click();
    await confirmBtn.click();
    await expect(entry, 'tras confirmar la observación se elimina').toBeHidden({ timeout: 10000 });
    expect(await entries.count()).toBe(before - 1);
  });

  // Slice T13c — feedback: la red del mapa queda bloqueada a la courier elegida
  // y el encabezado de la tarjeta «Ruta» se compone en dos líneas sin desbordes.
  test('T13c: mapa bloqueado a la courier elegida y encabezado de la ruta sin desbordes (#1727)', async ({
    page,
  }) => {
    const orderId = await page.evaluate(async () => {
      const res = await fetch('/api/sales/orders', { credentials: 'include' });
      const data = await res.json();
      const o = (data.items || []).find((x: any) => x.orderNumber === '#1727');
      return o ? o.id : null;
    });
    expect(orderId, 'debe existir el pedido #1727').not.toBeNull();
    await page.goto(`/sales/view?uuid=${orderId}`);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1200);

    const routeCard = page.locator('section[aria-label="Ruta del envío"]');
    await expect(routeCard).toBeVisible();

    // (a) Red bloqueada a la courier elegida (#1727 → variante453 → Olva):
    //     no se ofrecen los chips de las dos redes, solo la courier elegida
    const networkChips = routeCard.getByRole('button', {
      name: /(Todas|Shalom|Olva) \(\d+\)/,
    });
    expect(
      await networkChips.count(),
      'no deben ofrecerse los chips de las dos couriers',
    ).toBe(0);
    await expect(
      routeCard.getByText('Olva Courier', { exact: false }).first(),
      'la courier elegida debe mostrarse como red única',
    ).toBeVisible();
    // La ruta origen → destino queda visible en el encabezado
    await expect(routeCard.getByText(/→/).first()).toBeVisible();

    // (b) Sin desbordes: la fila de encabezado y cada uno de sus hijos caben
    //     dentro del ancho de la tarjeta
    const header = page.getByTestId('map-header');
    await expect(header).toBeVisible();
    const cardBox = await routeCard.boundingBox();
    const headerBox = await header.boundingBox();
    expect(cardBox, 'bounding box de la tarjeta de ruta').not.toBeNull();
    expect(headerBox, 'bounding box del encabezado del mapa').not.toBeNull();
    expect(headerBox!.x).toBeGreaterThanOrEqual(cardBox!.x - 1);
    expect(headerBox!.x + headerBox!.width).toBeLessThanOrEqual(
      cardBox!.x + cardBox!.width + 1,
    );
    const kids = await header.locator(':scope > *').all();
    expect(kids.length, 'el encabezado debe tener sus dos líneas').toBeGreaterThan(1);
    for (const kid of kids) {
      const b = await kid.boundingBox();
      expect(b, 'hijo del encabezado con bounding box').not.toBeNull();
      expect(b!.x).toBeGreaterThanOrEqual(cardBox!.x - 1);
      expect(b!.x + b!.width).toBeLessThanOrEqual(cardBox!.x + cardBox!.width + 1);
    }

    await routeCard.screenshot({ path: '/tmp/t13c-mapa.png' });
  });

  // Slice T11 — imágenes reales de producto en «Productos del envío»
  // Primero se pregunta a la API (en la sesión de la página) qué pedido tiene una
  // línea con imageUrl. Si la tienda no tiene ninguna imagen, se exige el
  // placeholder honesto (nunca se inventan imágenes).
  test('imágenes reales de Shopify en «Productos del envío» (o placeholder honesto)', async ({
    page,
  }) => {
    const target = await page.evaluate(async () => {
      const res = await fetch('/api/sales/orders', { credentials: 'include' });
      const data = await res.json();
      const items: any[] = data.items || [];
      const withImage = items.find((o) =>
        (o.lines || []).some((l: any) => l.imageUrl && !l.isShippingService),
      );
      const withProducts = items.find((o) =>
        (o.lines || []).some((l: any) => !l.isShippingService),
      );
      return {
        imageOrder: withImage
          ? { uuid: withImage.id, orderNumber: withImage.orderNumber }
          : null,
        fallbackOrder: withProducts
          ? { uuid: withProducts.id, orderNumber: withProducts.orderNumber }
          : null,
      };
    });

    const section = page.getByTestId('col-productos');

    if (target.imageOrder) {
      // Rama real: el detalle DEBE renderizar la miniatura del producto
      await page.goto(`/sales/view?uuid=${target.imageOrder.uuid}`);
      await page.waitForLoadState('networkidle');
      await expect(section).toBeVisible();

      const img = section.locator('img[src^="http"]').first();
      await expect(img, `#${target.imageOrder.orderNumber} debe mostrar la imagen del producto`)
        .toBeVisible({ timeout: 10000 });
      await expect(img).toHaveAttribute('width', '44');
      await expect(img).toHaveAttribute('height', '44');
      await page.screenshot({ path: '/tmp/t11-imagenes.png', fullPage: false });
    } else {
      // Sin imágenes en la tienda: placeholder honesto, sin inventar datos
      expect(
        target.fallbackOrder,
        'Debe existir al menos un pedido con productos para verificar el placeholder',
      ).not.toBeNull();
      await page.goto(`/sales/view?uuid=${target.fallbackOrder!.uuid}`);
      await page.waitForLoadState('networkidle');
      await expect(section).toBeVisible();

      await expect(section.locator('img[src^="http"]')).toHaveCount(0);
      await expect(section.getByText(/Sin\s*imagen/).first()).toBeVisible();
      await expect(
        section.getByText(/Imágenes de producto pendientes/),
      ).toBeVisible();
      await page.screenshot({ path: '/tmp/t11-imagenes.png', fullPage: false });
      // Se reporta el hecho en el handoff: la tienda no expone imágenes de línea
      console.log(
        `[T11] SIN IMÁGENES EN SHOPIFY: ninguna línea tiene imageUrl tras el backfill (pedido de ejemplo ${target.fallbackOrder!.orderNumber}) — se verifica el placeholder honesto`,
      );
    }
  });
});

// Limpieza: elimina las filas creadas por el test (identificadas por el texto marcador)
test.afterAll(() => {
  // T28 — se devuelve el flujo real de #1727 (el caso T13 lo blanqueó a
  // propósito para arrancar en fase 1): la BD no queda sin flujo ni sin
  // la tarifa guardada.
  try {
    if (pristineFlow1727) writeFlowCols('#1727', pristineFlow1727);
  } catch {
    // best-effort: sin BD no hay nada que restaurar
  }
  const marker = 'Unir el pedido #1727 con el #1728';
  try {
    execSync(
      `docker exec fuse-postgres psql -U postgres -d fuse_control_db -c "DELETE FROM order_observations WHERE text = '${marker}'"`,
      { stdio: 'ignore' },
    );
    execSync(
      `docker exec fuse-postgres psql -U postgres -d fuse_control_db -c "DELETE FROM audit_logs WHERE \\"actionCode\\" = 'OBSERVATION_ADDED' AND \\"payloadDiff\\"->>'text' = '${marker}'"`,
      { stdio: 'ignore' },
    );
  } catch {
    // La limpieza es best-effort: si ya no hay filas, no hay nada que borrar
  }
  // T13b — comentarios temporales del caso de confirmación (best-effort)
  try {
    execSync(
      `docker exec fuse-postgres psql -U postgres -d fuse_control_db -c "DELETE FROM order_observations WHERE text LIKE 'T13b comentario temporal%'"`,
      { stdio: 'ignore' },
    );
  } catch {
    // Best-effort: si no quedan filas, no hay nada que borrar
  }
});

/**
 * HU-009 CA-1 — LECTURA de observaciones DESDE BSale (caso STUBBEADO).
 *
 * La prueba NO hace ninguna llamada real a la API de BSale: `page.route`
 * intercepta el endpoint de importación y el listado de observaciones. Desde
 * este cambio la importación es AUTOMÁTICA al cargar la vista del pedido (una
 * pull silenciosa por carga, sin clic, sin banner de éxito, sin polling), así
 * que los 2 casos cubren: (1) el éxito AUTOMÁTICO con la nota marcada como
 * «Nota en BSale» + el icono de refresco a la derecha de la cabecera, y (2)
 * el hueco honesto «No se pudo leer BSale ahora» cuando BSale no responde
 * (502), también automático y sin bloquear la vista.
 */
test.describe('HU-009 CA-1 — Notas leídas desde BSale (stub, sin llamadas reales)', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('http://localhost:3020/sign-in');
    await page.fill('input[type="email"]', 'samir@fuseapprl.com');
    await page.fill('input[type="password"]', 'FuseSamir2026!');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/overview');
    await page.goto('/sales');
    await page.waitForLoadState('networkidle');
  });

  const openOrder = async (page: any) => {
    await page.fill('input[placeholder*="Buscar"]', '#1727');
    await page.waitForTimeout(800);
    const row = page.locator('tbody tr', { hasText: '#1727' }).first();
    await row.locator('button', { hasText: 'Ver' }).first().click();
    await page.waitForURL('**/sales/view?uuid=*', { timeout: 10000 });
    await page.waitForTimeout(500);
  };

  test('importa la nota de BSale AUTOMÁTICAMENTE al cargar la vista y la muestra marcada como «Nota en BSale»', async ({
    page,
  }) => {
    // El listado local empieza VACÍO: la nota solo puede aparecer si la
    // importación automática corrió y refrescó las observaciones.
    let imported = false;
    let importCalls = 0;
    await page.route('**/api/sales/orders/*/observations/from-bsale', (route) => {
      importCalls += 1;
      imported = true;
      return route.fulfill({
        json: {
          imported: [
            {
              id: 'obs-stub-1',
              text: 'Cliente confirma cambio de dirección',
              kind: 'NOTA_BSALE',
              createdAt: '2026-11-24T12:00:00.000Z',
            },
          ],
          skipped: 1,
          sources: { documentComment: true, documentAttributes: true, clientNote: true },
          bsale: { documentId: 65930, clientId: 9012 },
        },
      });
    });
    await page.route('**/api/sales/orders/*/observations', (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      // Antes de la importación: sin notas locales. Después: la nota real.
      return route.fulfill({
        json: imported
          ? [
              {
                id: 'obs-stub-1',
                text: 'Cliente confirma cambio de dirección',
                kind: 'NOTA_BSALE',
                authorName: 'Nota en BSale',
                createdAt: '2026-11-24T12:00:00.000Z',
              },
            ]
          : [],
      });
    });

    await openOrder(page);

    // SIN NINGÚN CLIC: la importación ocurre sola al cargar el detalle
    await expect(page.getByTestId('obs-bsale-badge')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('Cliente confirma cambio de dirección')).toBeVisible();
    // Una sola pull por carga de la vista (no hay polling)
    await expect.poll(() => importCalls, { timeout: 10000 }).toBe(1);
    await page.waitForTimeout(1500);
    expect(importCalls, 'la importación automática no repite polling').toBe(1);
    // Pull silenciosa: sin banner de éxito (el icono manual sí lo mostraría)
    await expect(page.getByTestId('bsale-read-result')).toHaveCount(0);
    await expect(page.getByTestId('bsale-read-error')).toHaveCount(0);

    // El refresco manual queda como ICONO solo, pegado a la derecha de la
    // cabecera de «Comentarios y observaciones» (sin botón de texto grande)
    const refreshBtn = page.getByTestId('bsale-read-notes');
    await expect(refreshBtn).toBeVisible();
    await expect(refreshBtn).toHaveAttribute('title', 'Actualizar notas de BSale');
    await expect(refreshBtn).not.toContainText('Leer notas');
    await expect(page.getByRole('button', { name: 'Leer notas de BSale' })).toHaveCount(0);
    const headerBox = await refreshBtn.boundingBox();
    const sectionBox = await page.getByTestId('col-comentarios').boundingBox();
    expect(headerBox && sectionBox, 'el icono vive dentro de la sección').not.toBeNull();
    expect(headerBox!.x + headerBox!.width, 'el icono queda pegado a la derecha').toBeLessThanOrEqual(
      sectionBox!.x + sectionBox!.width - 8,
    );
  });

  test('BSale no responde → «No se pudo leer BSale ahora» automático (hueco honesto, sin datos nuevos)', async ({
    page,
  }) => {
    let importCalls = 0;
    await page.route('**/api/sales/orders/*/observations/from-bsale', (route) => {
      importCalls += 1;
      return route.fulfill({
        status: 502,
        json: { statusCode: 502, message: 'No se pudo leer BSale ahora' },
      });
    });

    await openOrder(page);

    // SIN CLIC: el fallo de BSale deja solo la nota honesta, nunca bloquea
    await expect(page.getByTestId('bsale-read-error')).toContainText(
      'No se pudo leer BSale ahora',
      { timeout: 15000 },
    );
    await expect(page.getByTestId('bsale-read-result')).toHaveCount(0);
    // Cero notas fabricadas: la nota del stub jamás aparece sin importación
    await expect(page.getByText('Cliente confirma cambio de dirección')).toHaveCount(0);
    await expect.poll(() => importCalls, { timeout: 10000 }).toBe(1);
    // La vista sigue usable y el icono de refresco manual sigue ahí
    await expect(page.getByTestId('bsale-read-notes')).toBeVisible();
    await expect(page.getByText('Comentarios y observaciones')).toBeVisible();
  });
});
