import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOlvaTrackingUrl,
  canRevertShippingFlow,
  canSwitchPickupToShipping,
  canSwitchShippingToPickup,
  canVoidDispatchAndRevert,
  composeClientMessage,
  deriveOrderPaymentStatus,
  detectChannelBrand,
  extractShalomAgencySearchHint,
  findBestOlvaOfficeMatch,
  findMatchingShalomAgencies,
  formatCountdownMmSs,
  formatOlvaGuideNumber,
  formatOrderHeaderSummary,
  isBsaleNoFlowOrder,
  isProvinciaDestination,
  isValidOlvaPin,
  isValidShalomClave,
  isValidShalomSecurityCode,
  resolveBsaleRedesDisplay,
  resolveCronRemainingSeconds,
  resolveOrderByUuid,
  resolveOrderChannelDisplay,
  resolvePreselectedCarrier,
  resolvePreselectedZona,
  resolveShipmentForOrder,
  validateCustomerEditForm,
  validateShalomClave,
} from './sales-view-helpers.ts';

test('T17 · validateShalomClave enforces 4-digit Shalom rules (non-repeated, non-consecutive, non-year)', () => {
  assert.equal(isValidShalomClave('4827'), true);
  assert.equal(isValidShalomClave('7135'), true);
  assert.equal(isValidShalomClave('1899'), true);
  assert.equal(isValidShalomClave('2101'), true);

  assert.equal(validateShalomClave('').valid, false);
  assert.equal(validateShalomClave('123').valid, false);
  assert.equal(validateShalomClave('12345').valid, false);
  assert.equal(validateShalomClave('abcd').valid, false);
  assert.equal(validateShalomClave('1111').valid, false);
  assert.equal(validateShalomClave('1234').valid, false);
  assert.equal(validateShalomClave('4321').valid, false);
  assert.equal(validateShalomClave('1999').valid, false);
  assert.equal(validateShalomClave('2026').valid, false);
  assert.equal(validateShalomClave('2100').valid, false);
});

test('T17 · isValidShalomSecurityCode validates 4-char alphanumeric portal code', () => {
  assert.equal(isValidShalomSecurityCode('PTT7'), true);
  assert.equal(isValidShalomSecurityCode('HC7N'), true);
  assert.equal(isValidShalomSecurityCode('3712'), true);
  assert.equal(isValidShalomSecurityCode('PT7'), false);
  assert.equal(isValidShalomSecurityCode('PT777'), false);
  assert.equal(isValidShalomSecurityCode('PT-7'), false);
});

test('T15 · Olva WhatsApp message matches exact FUSE template with formatted tracking number and without PIN/clave', () => {
  const msg = composeClientMessage(
    {
      orderNumber: '#1727',
      customerName: 'Fabrizio Rodriguez',
      shippingGuideNumber: '46003610-26',
      shippingSecurityCode: '9999',
      shippingShalomClave: '4827',
      customerDniRuc: '72188944',
    },
    'olva',
    'Lima - Miraflores',
  );

  assert.equal(
    msg,
    [
      'Hola, My G 🔥',
      '',
      'Te escribimos de parte del área de envíos de FUSE para informarte que tu pedido será enviado mediante OLVA COURIER.',
      '',
      'Número de tracking: 46003610-26',
      'Tiempo estimado de entrega: 48 a 72 horas hábiles.',
      '',
      'Puedes realizar el seguimiento de tu pedido ingresando al siguiente enlace:',
      '',
      'https://tracking.olvaexpress.pe/',
      '',
      '¡Gracias por confiar en FUSE! 🖤',
    ].join('\n'),
  );
  assert.doesNotMatch(msg, /PIN:/);
  assert.doesNotMatch(msg, /Clave:/);
});

test('T15 · Olva WhatsApp message without guide states pending honestly', () => {
  const msg = composeClientMessage(
    {
      orderNumber: '#1727',
      customerName: 'Fabrizio Rodriguez',
      shippingGuideNumber: null,
    },
    'olva',
    'Lima',
  );
  assert.equal(
    msg,
    [
      'Hola, My G 🔥',
      '',
      'Te escribimos de parte del área de envíos de FUSE para informarte que tu pedido será enviado mediante OLVA COURIER.',
      '',
      'Número de tracking: (pendiente de emisión)',
      'Tiempo estimado de entrega: 48 a 72 horas hábiles.',
      '',
      'Puedes realizar el seguimiento de tu pedido ingresando al siguiente enlace:',
      '',
      'https://tracking.olvaexpress.pe/',
      '',
      '¡Gracias por confiar en FUSE! 🖤',
    ].join('\n'),
  );
});

test('T15/S25 · Shalom WhatsApp message matches exact FUSE template with Número de Orden, Código, and Clave separately', () => {
  const msg = composeClientMessage(
    {
      orderNumber: '#1744',
      customerName: 'Ana Torres',
      shippingGuideNumber: '106612405',
      shippingSecurityCode: 'PTT7',
      shippingShalomClave: '4827',
      customerDniRuc: '72188944',
    },
    'shalom',
    'Arequipa',
  );

  assert.equal(
    msg,
    [
      'Hola, My G 🔥',
      '',
      'Te escribimos de parte del área de envíos de FUSE para informarte que tu pedido fue enviado mediante SHALOM.',
      '',
      'Tiempo estimado de entrega: 48 a 72 horas hábiles.',
      'Número de Orden: 106612405',
      'Código: PTT7',
      'Clave: 4827',
      '',
      'Puedes realizar el seguimiento de tu pedido ingresando al siguiente enlace:',
      '',
      'https://rastrea.shalom.pe/',
      '',
      '¡Gracias por confiar en FUSE! 🖤',
    ].join('\n'),
  );
});

test('T15/S25 · Shalom message without guide/code/clave states pending honestly', () => {
  const msg = composeClientMessage(
    {
      orderNumber: '#1746',
      customerName: 'Pedro Salas',
      shippingGuideNumber: null,
      shippingSecurityCode: null,
      shippingShalomClave: null,
    },
    'shalom',
    'Trujillo',
  );

  assert.equal(
    msg,
    [
      'Hola, My G 🔥',
      '',
      'Te escribimos de parte del área de envíos de FUSE para informarte que tu pedido fue enviado mediante SHALOM.',
      '',
      'Tiempo estimado de entrega: 48 a 72 horas hábiles.',
      'Número de Orden: (pendiente de emisión)',
      '',
      'Puedes realizar el seguimiento de tu pedido ingresando al siguiente enlace:',
      '',
      'https://rastrea.shalom.pe/',
      '',
      '¡Gracias por confiar en FUSE! 🖤',
    ].join('\n'),
  );
});

test('T15/S25 · Shalom message NEVER derives Clave from DNI or substitutes securityCode for Clave', () => {
  const msg = composeClientMessage(
    {
      orderNumber: '#1745',
      customerName: 'Luis Perez',
      shippingGuideNumber: '106612499',
      shippingSecurityCode: 'AB12',
      shippingShalomClave: null,
      customerDniRuc: '72188944',
    },
    'shalom',
    'Cusco',
  );

  assert.match(msg, /Número de Orden: 106612499/);
  assert.match(msg, /Código: AB12/);
  assert.doesNotMatch(msg, /8944/); // never last 4 digits of DNI
  assert.doesNotMatch(msg, /7218/); // never first 4 digits of DNI
  assert.doesNotMatch(msg, /Clave.*AB12/); // never substitutes securityCode as Clave
  assert.doesNotMatch(msg, /Clave:/);
});

test('T15 · Recojo message mentions store pickup without courier guide or PIN', () => {
  const msg = composeClientMessage(
    {
      orderNumber: '#1750',
      customerName: 'Maria Gomez',
    },
    'recojo',
    'Tienda FUSE Los Olivos',
  );

  assert.match(msg, /Maria Gomez/);
  assert.match(msg, /#1750/);
  assert.match(msg, /Tienda FUSE/);
  assert.doesNotMatch(msg, /Código:/);
  assert.doesNotMatch(msg, /Clave:/);
});

test('T16 · resolveOrderChannelDisplay normalizes salesChannel/channel and sellerName cleanly', () => {
  assert.deepEqual(
    resolveOrderChannelDisplay({ salesChannel: 'redes', channel: 'WEB', sellerName: 'REDS SOCIALES GENERAL' }),
    { channelCode: 'REDES', channelLabel: 'REDES', sellerName: 'REDS SOCIALES GENERAL' },
  );
  assert.deepEqual(
    resolveOrderChannelDisplay({ salesChannel: null, channel: 'tienda', sellerName: null }),
    { channelCode: 'TIENDA', channelLabel: 'TIENDA', sellerName: null },
  );
  assert.deepEqual(
    resolveOrderChannelDisplay({ salesChannel: null, channel: null, sellerName: '   ' }),
    { channelCode: null, channelLabel: '—', sellerName: null },
  );
});

test('T18/T31 · validateCustomerEditForm validates required fields, DNI/RUC, phone, channel/seller and returns trimmed payload', () => {
  const invalid = validateCustomerEditForm({
    customerName: '   ',
    customerDniRuc: '1234',
    customerPhone: '987',
    customerAddress: ' Av. A ',
    customerDistrict: ' Miraflores ',
    customerProvince: ' Lima ',
    salesChannel: ' instagram ',
    sellerName: ' Ana ',
  });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.errors.customerName);
  assert.ok(invalid.errors.customerDniRuc);
  assert.ok(invalid.errors.customerPhone);

  const valid = validateCustomerEditForm({
    customerName: '  Carlos Ruiz  ',
    customerDniRuc: '72188944',
    customerPhone: '987654321',
    customerAddress: ' Av. Larco 123 ',
    customerDistrict: ' Miraflores ',
    customerProvince: ' Lima ',
    salesChannel: ' instagram ',
    sellerName: '  Naysha   IG  ',
  });
  assert.equal(valid.valid, true);
  assert.deepEqual(valid.errors, {});
  assert.deepEqual(valid.normalized, {
    customerName: 'Carlos Ruiz',
    customerDocumentType: 'DNI',
    customerDniRuc: '72188944',
    customerPhone: '987654321',
    customerAddress: 'Av. Larco 123',
    customerDistrict: 'Miraflores',
    customerProvince: 'Lima',
    salesChannel: 'INSTAGRAM',
    sellerName: 'Naysha IG',
  });
});

test('T31 · detectChannelBrand recognizes Instagram, TikTok, Facebook, WhatsApp, Web, Tienda, and Redes', () => {
  assert.equal(
    detectChannelBrand({ salesChannel: 'INSTAGRAM', sellerName: '@fuse.pe' }).brand,
    'instagram',
  );
  assert.equal(
    detectChannelBrand({ salesChannel: 'REDES', sellerName: 'TikTok Live' }).brand,
    'tiktok',
  );
  assert.equal(
    detectChannelBrand({ salesChannel: 'fb', sellerName: null }).brand,
    'facebook',
  );
  assert.equal(
    detectChannelBrand({ salesChannel: 'REDES', sellerName: 'WhatsApp Ventas' }).brand,
    'whatsapp',
  );
  assert.equal(
    detectChannelBrand({ salesChannel: 'WEB', channel: 'WEB', sellerName: 'VENDEDOR WEB' }).brand,
    'web',
  );
  assert.equal(
    detectChannelBrand({ salesChannel: null, channel: 'TIENDA', sellerName: 'FERNANDO VENDEDOR LN' }).brand,
    'tienda',
  );
  assert.equal(
    detectChannelBrand({ salesChannel: 'REDES', sellerName: 'REDS SOCIALES GENERAL' }).brand,
    'redes',
  );
  assert.equal(
    detectChannelBrand({ salesChannel: null, channel: null, sellerName: null }).brand,
    'unknown',
  );
});

test('T31 · deriveOrderPaymentStatus reports Pagado with paidAt/total or Pendiente de pago when unpaid', () => {
  const paid = deriveOrderPaymentStatus({
    paidAt: '2026-12-05T15:30:00.000Z',
    grossTotalPen: '189.00',
  });
  assert.equal(paid.isPaid, true);
  assert.equal(paid.label, 'Pagado');
  assert.equal(paid.paidAt, '2026-12-05T15:30:00.000Z');
  assert.equal(paid.amountFormatted, 'S/ 189.00');

  const unpaid = deriveOrderPaymentStatus({
    paidAt: null,
    grossTotalPen: '189.00',
  });
  assert.equal(unpaid.isPaid, false);
  assert.equal(unpaid.label, 'Pendiente de pago');
  assert.equal(unpaid.paidAt, null);
  assert.equal(unpaid.amountFormatted, 'S/ 189.00');
});

test('S29-UI · formatOlvaGuideNumber appends short year suffix when missing and preserves existing suffix', () => {
  const ref2026 = new Date('2026-12-05T12:00:00Z');
  assert.equal(formatOlvaGuideNumber('3275316', ref2026), '3275316-26');
  assert.equal(formatOlvaGuideNumber(' 3275316 ', ref2026), '3275316-26');
  assert.equal(formatOlvaGuideNumber('3275316-26', ref2026), '3275316-26');
  assert.equal(formatOlvaGuideNumber('3275316-2026', ref2026), '3275316-2026');
  assert.equal(formatOlvaGuideNumber('', ref2026), '');
  assert.equal(formatOlvaGuideNumber(null, ref2026), '');
});

test('S29-UI · Olva WhatsApp template normalizes un-suffixed guide 3275316 to 3275316-26', () => {
  const ref2026 = new Date('2026-12-05T12:00:00Z');
  const msg = composeClientMessage(
    {
      orderNumber: '#65918',
      customerName: 'Diego Salas',
      shippingGuideNumber: '3275316',
    },
    'olva',
    'Lima - Surco',
    ref2026,
  );
  assert.match(msg, /Número de tracking: 3275316-26/);
  assert.match(msg, /https:\/\/tracking\.olvaexpress\.pe\//);
});

test('S30-UI · formatOrderHeaderSummary puts bsaleSerialNumber as primary title and orderNumber as secondary', () => {
  assert.deepEqual(
    formatOrderHeaderSummary({
      bsaleSerialNumber: 'B128-416',
      orderNumber: '#65918',
      channelLabel: 'WEB',
    }),
    {
      title: 'Registro de Ventas · B128-416',
      subtitle: 'Pedido #65918 · WEB',
    },
  );
  assert.deepEqual(
    formatOrderHeaderSummary({
      bsaleSerialNumber: null,
      orderNumber: '#65918',
      channelLabel: '—',
    }),
    {
      title: 'Registro de Ventas',
      subtitle: 'Pedido #65918',
    },
  );
});

test('S32-detail · resolveCronRemainingSeconds and formatCountdownMmSs compute MM:SS and degrade gracefully', () => {
  const t0 = 1_700_000_000_000;
  assert.equal(
    resolveCronRemainingSeconds({ remainingSeconds: 185 }, t0, t0 + 5_000),
    180,
  );
  assert.equal(formatCountdownMmSs(180), '03:00');
  assert.equal(formatCountdownMmSs(65), '01:05');

  const nextRunIso = new Date(t0 + 125_000).toISOString();
  assert.equal(
    resolveCronRemainingSeconds({ nextRunAt: nextRunIso }, t0, t0),
    125,
  );
  assert.equal(formatCountdownMmSs(125), '02:05');

  assert.equal(resolveCronRemainingSeconds(null, t0, t0), null);
  assert.equal(resolveCronRemainingSeconds({ enabled: false, remainingSeconds: 60 }, t0, t0), null);
  assert.equal(resolveCronRemainingSeconds({}, t0, t0), null);
});

test('S33-UI · resolveShipmentForOrder falls back to /api/shipping/shipments?orderNumber= when missing from initial 50 rows', async () => {
  const calls: string[] = [];
  const targetShipment = { id: 's-1065', orderNumber: 'TK08-1065', guideNumber: '3275316-26' };
  const otherShipment = { id: 's-1', orderNumber: '#1744', guideNumber: '106612405' };

  // Fast path: found in initial list -> no extra fetch
  const hit = await resolveShipmentForOrder({
    orderNumber: '#1744',
    initialShipments: [otherShipment],
    fetchFn: async (url) => {
      calls.push(url);
      return { ok: true, json: async () => ({ items: [] }) };
    },
  });
  assert.equal(hit?.id, 's-1');
  assert.equal(calls.length, 0);

  // Page 2+ fallback: missing from initial 50 -> queries ?orderNumber=
  const missThenFound = await resolveShipmentForOrder({
    orderNumber: 'TK08-1065',
    initialShipments: [otherShipment],
    fetchFn: async (url) => {
      calls.push(url);
      return { ok: true, json: async () => ({ items: [targetShipment] }) };
    },
  });
  assert.deepEqual(calls, ['/api/shipping/shipments?orderNumber=TK08-1065']);
  assert.equal(missThenFound?.id, 's-1065');

  // Safety: never attaches a mismatched shipment if backend returns unrelated items
  const mismatched = await resolveShipmentForOrder({
    orderNumber: 'TK08-1065',
    initialShipments: [],
    fetchFn: async () => ({ ok: true, json: async () => ({ items: [otherShipment] }) }),
  });
  assert.equal(mismatched, null);

  // Graceful degradation on HTTP error or network failure
  const failed = await resolveShipmentForOrder({
    orderNumber: 'TK08-1065',
    initialShipments: [],
    fetchFn: async () => {
      throw new Error('network down');
    },
  });
  assert.equal(failed, null);
});

test('S33-UI · resolveOrderByUuid falls back to /api/sales/orders/:id when order is outside initial list', async () => {
  const calls: string[] = [];
  const page2Order = { id: 'uuid-1065', orderNumber: 'TK08-1065' };
  const found = await resolveOrderByUuid({
    uuid: 'uuid-1065',
    initialOrders: [{ id: 'uuid-1', orderNumber: '#1744' }],
    fetchFn: async (url) => {
      calls.push(url);
      return { ok: true, json: async () => page2Order };
    },
  });
  assert.deepEqual(calls, ['/api/sales/orders/uuid-1065']);
  assert.equal(found?.orderNumber, 'TK08-1065');
});

test('S34-UI · extractShalomAgencySearchHint extracts clean agency hint from SHALOM address or shalomAgencyHint', () => {
  // Real production example
  assert.equal(
    extractShalomAgencySearchHint(
      'Santa Beatriz C-1 SHALOM AV.PACHACUTEC (Recojo en agencia) WANCHAQ · Cuzco',
      'WANCHAQ',
      null,
    ),
    'AV.PACHACUTEC WANCHAQ',
  );

  // Prefers explicit shipment.shalomAgencyHint when present
  assert.equal(
    extractShalomAgencySearchHint(
      'Av. Brasil 123',
      'Jesús María',
      'SANTA CLARA (Recojo en agencia)',
    ),
    'SANTA CLARA',
  );

  // Strips SHALOM prefix separator and falls back to district when nothing useful follows SHALOM
  assert.equal(
    extractShalomAgencySearchHint('Av. Los Incas SHALOM - ATE VITARTE', 'Ate', null),
    'ATE VITARTE',
  );
  assert.equal(
    extractShalomAgencySearchHint('Jr. Puno 456 SHALOM (Recojo en agencia)', 'Puno', null),
    'Puno',
  );

  // No SHALOM token in address -> falls back to district
  assert.equal(
    extractShalomAgencySearchHint('Calle Las Flores 200', 'Miraflores', null),
    'Miraflores',
  );

  assert.equal(extractShalomAgencySearchHint(null, null, null), '');
});

test('S34-UI · findMatchingShalomAgencies ranks AV PACHACUTEC WANCHAQ above generic Wanchaq agencies', () => {
  const agencies = [
    {
      id: 101,
      label: 'CUSCO PARQUE INDUSTRIAL · WANCHAQ · CUSCO (#101)',
      searchKey: 'cusco parque industrial wanchaq cusco av las americas',
    },
    {
      id: 202,
      label: 'AV PACHACUTEC · WANCHAQ · CUSCO (#202)',
      searchKey: 'av pachacutec wanchaq cusco av pachacutec 429 wanchaq',
    },
    {
      id: 303,
      label: 'VILLA MARIA · VMT · LIMA (#303)',
      searchKey: 'villa maria vmt lima av pachacutec 6779',
    },
  ];

  const hint = extractShalomAgencySearchHint(
    'Santa Beatriz C-1 SHALOM AV.PACHACUTEC (Recojo en agencia) WANCHAQ · Cuzco',
    'WANCHAQ',
    null,
  );
  const matches = findMatchingShalomAgencies(agencies, hint);
  assert.equal(matches[0]?.id, 202);
});

test('S35-UI · buildOlvaTrackingUrl formats guide with -26 and appends fuseOrder when provided', () => {
  const ref2026 = new Date('2026-12-05T12:00:00Z');
  assert.equal(
    buildOlvaTrackingUrl('3287402', '#1744', ref2026),
    'https://tracking.olvacourier.com/?q=3287402-26&fuseOrder=%231744',
  );
  assert.equal(
    buildOlvaTrackingUrl('3287402-26', null, ref2026),
    'https://tracking.olvacourier.com/?q=3287402-26',
  );
  assert.equal(buildOlvaTrackingUrl('', '#1744', ref2026), null);
  assert.equal(buildOlvaTrackingUrl(null, '#1744', ref2026), null);
});

test('S36-VIEW · isBsaleNoFlowOrder allows FUSE flow on BSale doc 45/50/49/51 and restricts no-flow to non-flow BSale docs', () => {
  // TK05-1980 (doc 45 VENTA ENVIO, source BSALE) and doc 51 (RT LN) ALWAYS enter FUSE flow
  assert.equal(isBsaleNoFlowOrder({ source: 'BSALE', documentTypeId: 45 }), false);
  assert.equal(isBsaleNoFlowOrder({ source: 'BSALE', documentTypeId: 50 }), false);
  assert.equal(isBsaleNoFlowOrder({ source: 'BSALE', documentTypeId: 49 }), false);
  assert.equal(isBsaleNoFlowOrder({ source: 'BSALE', documentTypeId: 51 }), false);

  // Direct counter BSale documents (not 45/49/50/51) have no FUSE flow
  assert.equal(isBsaleNoFlowOrder({ source: 'BSALE', documentTypeId: 1 }), true);
  assert.equal(isBsaleNoFlowOrder({ source: 'BSALE', documentTypeId: 48 }), true);

  // Shopify orders are never BSale-only no-flow
  assert.equal(isBsaleNoFlowOrder({ source: 'SHOPIFY', documentTypeId: 1 }), false);
});

test('S36-VIEW · detectChannelBrand maps BSale social abbreviations ING/IG/WSP/WA/FB/TT/TK to clean brand labels', () => {
  const ing = detectChannelBrand({ salesChannel: 'ING', sellerName: '@yessxfs' });
  assert.equal(ing.brand, 'instagram');
  assert.equal(ing.label, 'Instagram');

  const ig = detectChannelBrand({ salesChannel: 'IG', sellerName: '@fuse' });
  assert.equal(ig.brand, 'instagram');
  assert.equal(ig.label, 'Instagram');

  const wsp = detectChannelBrand({ salesChannel: 'WSP', sellerName: '999111222' });
  assert.equal(wsp.brand, 'whatsapp');
  assert.equal(wsp.label, 'WhatsApp');

  const fb = detectChannelBrand({ salesChannel: 'FB', sellerName: 'Meta' });
  assert.equal(fb.brand, 'facebook');
  assert.equal(fb.label, 'Facebook');

  const tt = detectChannelBrand({ salesChannel: 'TT', sellerName: '@fuse.tt' });
  assert.equal(tt.brand, 'tiktok');
  assert.equal(tt.label, 'TikTok');

  const tk = detectChannelBrand({ salesChannel: 'TK', sellerName: '@fuse.tk' });
  assert.equal(tk.brand, 'tiktok');
  assert.equal(tk.label, 'TikTok');
});

test('S36-VIEW · resolveBsaleRedesDisplay shows social channel/seller ONLY for BSALE REDES and hides generic REDES', () => {
  assert.deepEqual(
    resolveBsaleRedesDisplay({
      source: 'BSALE',
      channel: 'REDES',
      salesChannel: 'ING',
      sellerName: '@yessxfs',
    }),
    {
      show: true,
      brand: 'instagram',
      channelLabel: 'Instagram',
      sellerName: '@yessxfs',
    },
  );

  // When salesChannel is null or generic REDES, omit generic "REDES" label while keeping sellerName
  assert.deepEqual(
    resolveBsaleRedesDisplay({
      source: 'BSALE',
      channel: 'REDES',
      salesChannel: null,
      sellerName: '@yessxfs',
    }),
    {
      show: true,
      brand: 'redes',
      channelLabel: null,
      sellerName: '@yessxfs',
    },
  );

  assert.deepEqual(
    resolveBsaleRedesDisplay({
      source: 'BSALE',
      channel: 'REDES',
      salesChannel: null,
      sellerName: null,
    }),
    {
      show: false,
      brand: 'redes',
      channelLabel: null,
      sellerName: null,
    },
  );

  // Never show for Shopify/WEB or Tienda
  assert.equal(
    resolveBsaleRedesDisplay({
      source: 'SHOPIFY',
      channel: 'WEB',
      salesChannel: 'WEB',
      sellerName: 'VENDEDOR WEB',
    }).show,
    false,
  );
  assert.equal(
    resolveBsaleRedesDisplay({
      source: 'BSALE',
      channel: 'TIENDA',
      salesChannel: 'TIENDA',
      sellerName: 'FERNANDO VENDEDOR LN',
    }).show,
    false,
  );
});

test('isProvinciaDestination detects BSale Redes composite districts, non-Lima departments, and Lima Provincias', () => {
  // Real BSale Redes cases (TK05-2004..2011, TK05-1988..2003) with variant null & province null/Lima
  assert.equal(
    isProvinciaDestination({
      shippingServiceVariantId: null,
      customerProvince: null,
      customerDistrict: 'Abancay, Apurímac',
    }),
    true,
    'TK05-2005 Abancay, Apurímac',
  );
  assert.equal(
    isProvinciaDestination({
      shippingServiceVariantId: null,
      customerProvince: null,
      customerDistrict: 'Concepción, Junín',
    }),
    true,
    'TK05-2004 Concepción, Junín',
  );
  assert.equal(
    isProvinciaDestination({
      shippingServiceVariantId: null,
      customerProvince: null,
      customerDistrict: 'Tacna, Tacna',
    }),
    true,
    'TK05-2006 Tacna, Tacna',
  );
  assert.equal(
    isProvinciaDestination({
      shippingServiceVariantId: null,
      customerProvince: null,
      customerDistrict: 'Marcona, Nazca, Ica',
    }),
    true,
    'TK05-2008 Marcona, Nazca, Ica',
  );
  assert.equal(
    isProvinciaDestination({
      shippingServiceVariantId: null,
      customerProvince: null,
      customerDistrict: 'Sullana, Piura',
    }),
    true,
    'TK05-2009 Sullana, Piura',
  );
  assert.equal(
    isProvinciaDestination({
      shippingServiceVariantId: null,
      customerProvince: null,
      customerDistrict: '( Ayacucho -Huamanga )',
    }),
    true,
    'TK05-1993 ( Ayacucho -Huamanga )',
  );
  assert.equal(
    isProvinciaDestination({
      shippingServiceVariantId: null,
      customerProvince: null,
      customerDistrict: 'Wanchaq - cusco',
    }),
    true,
    'TK05-1997 Wanchaq - cusco',
  );
  assert.equal(
    isProvinciaDestination({
      shippingServiceVariantId: null,
      customerProvince: 'Lima',
      customerDistrict: 'Barranca, Lima',
    }),
    true,
    'TK05-2000 Barranca, Lima',
  );
  assert.equal(
    isProvinciaDestination({
      shippingServiceVariantId: null,
      customerProvince: null,
      customerDistrict: 'Lima / Huaura / Huaura / Huaura',
    }),
    true,
    'TK05-1989 Lima / Huaura / Huaura / Huaura',
  );

  // Shopify Lima Provincias orders (#1782 Barranca, #1795 Huaral/Chancay)
  assert.equal(
    isProvinciaDestination({
      shippingServiceVariantId: 453,
      customerProvince: 'Lima (departamento)',
      customerDistrict: 'Barranca',
    }),
    true,
    'Shopify #1782 Barranca with Lima (departamento)',
  );
  assert.equal(
    isProvinciaDestination({
      shippingServiceVariantId: 453,
      customerProvince: 'Lima (departamento)',
      customerDistrict: 'Chancay',
    }),
    true,
    'Shopify #1795 Chancay with Lima (departamento)',
  );
  assert.equal(
    isProvinciaDestination({
      shippingServiceVariantId: 453,
      customerProvince: 'Lima (departamento)',
      customerDistrict: 'Huaral',
    }),
    true,
    'Shopify #1795 Huaral with Lima (departamento)',
  );

  // Explicit Lima Provincias province value and all Lima Provincias province/city tokens
  assert.equal(
    isProvinciaDestination({
      shippingServiceVariantId: null,
      customerProvince: 'Lima Provincias',
      customerDistrict: null,
    }),
    true,
  );
  for (const token of [
    'Barranca',
    'Cajatambo',
    'Canta',
    'Cañete',
    'Huaral',
    'Huarochirí',
    'Huaura',
    'Oyón',
    'Yauyos',
    'Huacho',
    'Chancay',
    'Paramonga',
    'Pativilca',
    'Supe',
    'Mala',
    'Imperial',
    'San Vicente de Cañete',
    'Matucana',
  ]) {
    assert.equal(
      isProvinciaDestination({
        shippingServiceVariantId: null,
        customerProvince: 'Lima (departamento)',
        customerDistrict: token,
      }),
      true,
      `Expected Lima Provincia token "${token}" to be provincia`,
    );
  }

  // Variant 454, deliveryBranchDepartment, and destinationProvince fallback
  assert.equal(isProvinciaDestination({ shippingServiceVariantId: 454 }), true);
  assert.equal(
    isProvinciaDestination({
      shippingServiceVariantId: null,
      customerProvince: 'Barranca',
      customerDistrict: null,
    }),
    true,
  );
  assert.equal(
    isProvinciaDestination({
      shippingServiceVariantId: null,
      customerProvince: null,
      customerDistrict: 'Wanchaq · Cuzco',
    }),
    true,
  );
  assert.equal(
    isProvinciaDestination({
      shippingServiceVariantId: null,
      customerProvince: null,
      deliveryBranchDepartment: 'Arequipa',
    }),
    true,
  );
  assert.equal(
    isProvinciaDestination(
      { shippingServiceVariantId: null, customerProvince: null, customerDistrict: null },
      'La Libertad',
    ),
    true,
  );
});

test('isProvinciaDestination keeps Lima Metropolitana and Callao districts as Envío a Lima', () => {
  // Real Shopify cases: #1783 Villa El Salvador + Lima (provincia), #1773 VMT + Lima (departamento)
  assert.equal(
    isProvinciaDestination({
      shippingServiceVariantId: 453,
      customerProvince: 'Lima (provincia)',
      customerDistrict: 'Villa El Salvador',
    }),
    false,
    'Shopify #1783 Villa El Salvador + Lima (provincia) must remain Lima',
  );
  assert.equal(
    isProvinciaDestination({
      shippingServiceVariantId: 453,
      customerProvince: 'Lima (departamento)',
      customerDistrict: 'Villa María del Triunfo',
    }),
    false,
    'Shopify #1773 Villa María del Triunfo + Lima (departamento) must remain Lima',
  );

  const metroDistricts = [
    'Villa El Salvador',
    'Villa María del Triunfo',
    'Los Olivos',
    'San Juan de Miraflores',
    'Santiago de Surco',
    'Puente Piedra',
    'Ate',
    'Magdalena del Mar',
    'Ventanilla',
    'Bellavista',
    'Callao',
    'Lima',
    'Barranco',
    'San Martín de Porres',
    'LIMA / LIMA / SANTA ANITA / AV HUAROCHIRI ENVIOS',
  ];
  const limaCallaoProvinces: Array<string | null> = [
    'Lima',
    'Lima (provincia)',
    'Lima (departamento)',
    'Lima Metropolitana',
    'Callao',
    'Provincia Constitucional del Callao',
    null,
  ];

  for (const province of limaCallaoProvinces) {
    for (const district of metroDistricts) {
      assert.equal(
        isProvinciaDestination({
          shippingServiceVariantId: 453,
          customerProvince: province,
          customerDistrict: district,
        }),
        false,
        `Expected (${district} / ${province ?? 'null'}) to remain Envío a Lima`,
      );
    }
  }
});

test('resolvePreselectedCarrier and resolvePreselectedZona honor carrier hint, persisted carrier, preferredCarrier, and destination', () => {
  // TK05-2007: OLVA AGENCIA + variant 454 -> olva + provincia
  const tk2007 = {
    shippingCarrier: null,
    customerCarrierHint: 'OLVA AGENCIA',
    shippingServiceVariantId: 454,
    customerProvince: null,
    customerDistrict: 'Cusco',
  };
  assert.equal(resolvePreselectedCarrier(tk2007), 'olva');
  assert.equal(resolvePreselectedZona(tk2007), 'provincia');

  // TK05-2005: SHALOM + variant null + Abancay, Apurímac -> shalom + provincia
  const tk2005 = {
    shippingCarrier: null,
    customerCarrierHint: 'SHALOM',
    shippingServiceVariantId: null,
    customerProvince: null,
    customerDistrict: 'Abancay, Apurímac',
  };
  assert.equal(resolvePreselectedCarrier(tk2005), 'shalom');
  assert.equal(resolvePreselectedZona(tk2005), 'provincia');

  // Priority 1: shipmentPreferredCarrier beats persisted/hint/variant
  assert.equal(
    resolvePreselectedCarrier(
      {
        shippingCarrier: 'olva',
        customerCarrierHint: 'OLVA',
        shippingServiceVariantId: 453,
      },
      'shalom',
    ),
    'shalom',
  );

  // Priority 2: order.shippingCarrier beats customerCarrierHint and variant
  assert.equal(
    resolvePreselectedCarrier(
      {
        shippingCarrier: 'shalom',
        customerCarrierHint: 'OLVA AGENCIA',
        shippingServiceVariantId: 453,
      },
      null,
    ),
    'shalom',
  );

  // Priority 3: customerCarrierHint beats variant
  assert.equal(
    resolvePreselectedCarrier(
      {
        shippingCarrier: null,
        customerCarrierHint: 'Agencia Shalom',
        shippingServiceVariantId: 453,
      },
      null,
    ),
    'shalom',
  );

  // Priority 4: variant fallback (454 -> shalom, else -> olva)
  assert.equal(
    resolvePreselectedCarrier({
      shippingCarrier: null,
      customerCarrierHint: null,
      shippingServiceVariantId: 454,
    }),
    'shalom',
  );
  assert.equal(
    resolvePreselectedCarrier({
      shippingCarrier: null,
      customerCarrierHint: null,
      shippingServiceVariantId: 453,
    }),
    'olva',
  );

  // resolvePreselectedZona for Lima Metro vs Lima Provincias vs destinationProvince arg
  assert.equal(
    resolvePreselectedZona({
      shippingServiceVariantId: 453,
      customerProvince: 'Lima (provincia)',
      customerDistrict: 'Villa El Salvador',
    }),
    'lima',
  );
  assert.equal(
    resolvePreselectedZona({
      shippingServiceVariantId: 453,
      customerProvince: 'Lima (departamento)',
      customerDistrict: 'Barranca',
    }),
    'provincia',
  );
  assert.equal(
    resolvePreselectedZona(
      {
        shippingServiceVariantId: null,
        customerProvince: null,
        customerDistrict: null,
      },
      'Piura',
    ),
    'provincia',
  );
});

test('Olva Tienda/Agente · isValidOlvaPin accepts strictly 4 numeric digits', () => {
  assert.equal(isValidOlvaPin('2212'), true);
  assert.equal(isValidOlvaPin('0049'), true);
  assert.equal(isValidOlvaPin(' 2212 '), true);
  assert.equal(isValidOlvaPin(''), false);
  assert.equal(isValidOlvaPin(null), false);
  assert.equal(isValidOlvaPin('123'), false);
  assert.equal(isValidOlvaPin('12345'), false);
  assert.equal(isValidOlvaPin('AB12'), false);
});

test('Olva Tienda/Agente · composeClientMessage includes agency name and Clave de recojo when deliveryMode is courier_branch', () => {
  const ref2026 = new Date('2026-12-23T12:00:00Z');
  const msg = composeClientMessage(
    {
      orderNumber: '#1810',
      customerName: 'Carlos Vega',
      shippingGuideNumber: '46009911',
      shippingSecurityCode: '2212',
      deliveryMode: 'courier_branch',
      deliveryBranchName: 'REAL PLAZA SANTA CLARA',
    },
    'olva',
    'Ate - Lima',
    ref2026,
  );

  assert.match(msg, /recojo en agencia/i);
  assert.match(msg, /REAL PLAZA SANTA CLARA/);
  assert.match(msg, /Número de tracking: 46009911-26/);
  assert.match(msg, /Clave de recojo: 2212/);
  assert.match(msg, /https:\/\/tracking\.olvaexpress\.pe\//);
});

test('Olva Tienda/Agente · composeClientMessage falls back to destination and omits Clave de recojo when PIN is missing or invalid', () => {
  const ref2026 = new Date('2026-12-23T12:00:00Z');
  const msg = composeClientMessage(
    {
      orderNumber: '#1811',
      customerName: 'Lucía Díaz',
      shippingGuideNumber: '46009912-26',
      shippingSecurityCode: null,
      deliveryMode: 'courier_branch',
      deliveryBranchName: null,
    },
    'olva',
    'Olva Trujillo Centro',
    ref2026,
  );

  assert.match(msg, /recojo en agencia/i);
  assert.match(msg, /Olva Trujillo Centro/);
  assert.match(msg, /Número de tracking: 46009912-26/);
  assert.doesNotMatch(msg, /Clave de recojo:/);
});

test('Olva Domicilio · composeClientMessage with home_delivery still omits PIN/clave even when securityCode exists', () => {
  const ref2026 = new Date('2026-12-23T12:00:00Z');
  const msg = composeClientMessage(
    {
      orderNumber: '#1812',
      customerName: 'Mateo Ruiz',
      shippingGuideNumber: '46009913-26',
      shippingSecurityCode: '2212',
      deliveryMode: 'home_delivery',
      deliveryBranchName: 'IGNORED BRANCH',
    },
    'olva',
    'Miraflores - Lima',
    ref2026,
  );

  assert.match(msg, /Número de tracking: 46009913-26/);
  assert.doesNotMatch(msg, /Clave de recojo:/);
  assert.doesNotMatch(msg, /2212/);
  assert.doesNotMatch(msg, /IGNORED BRANCH/);
});

test('Olva Tienda/Agente · findBestOlvaOfficeMatch auto-suggests unique/strong office and avoids false positives', () => {
  const offices = [
    {
      officeId: '755',
      name: 'REAL PLAZA SANTA CLARA',
      address: 'AV. NICOLAS AYLLON 8694',
      searchKey: 'real plaza santa clara ate lima av nicolas ayllon 8694 755',
    },
    {
      officeId: '757',
      name: 'SANTA CLARA',
      address: 'AV. NICOLAS AYLLON 7000',
      searchKey: 'santa clara ate lima av nicolas ayllon 7000 757',
    },
    {
      officeId: '310',
      name: 'SAN ISIDRO CORPAC',
      address: 'AV. CANAVAL Y MOREYRA 400',
      searchKey: 'san isidro corpac san isidro lima av canaval y moreyra 400 310',
    },
    {
      officeId: '311',
      name: 'SAN ISIDRO CONQUISTADORES',
      address: 'AV. CONQUISTADORES 800',
      searchKey: 'san isidro conquistadores san isidro lima av conquistadores 800 311',
    },
  ];

  // Strong specific match beats shorter overlapping name
  assert.equal(
    findBestOlvaOfficeMatch(offices, 'Recojo en agencia Olva Real Plaza Santa Clara, Ate')?.officeId,
    '755',
  );
  assert.equal(
    findBestOlvaOfficeMatch(offices, 'Real Plaza Santa Clara')?.officeId,
    '755',
  );

  // Generic street address with ambiguous district returns null
  assert.equal(
    findBestOlvaOfficeMatch(offices, 'Calle Las Begonias 123, San Isidro'),
    null,
  );
  assert.equal(findBestOlvaOfficeMatch(offices, ''), null);
});

test('Pre-dispatch controls · canRevertShippingFlow allows only QUOTE_CONFIRMED/GUIDE_EMITTED/PREPARED or switched store_pickup without DC01', () => {
  assert.equal(canRevertShippingFlow({ shippingFlowState: null }), false);
  assert.equal(canRevertShippingFlow({ shippingFlowState: 'QUOTE_CONFIRMED' }), true);
  assert.equal(canRevertShippingFlow({ shippingFlowState: 'GUIDE_EMITTED' }), true);
  assert.equal(canRevertShippingFlow({ shippingFlowState: 'PREPARED' }), true);
  assert.equal(canRevertShippingFlow({ shippingFlowState: 'DISPATCHED' }), false);
  assert.equal(canRevertShippingFlow({ shippingFlowState: 'DELIVERED_STORE' }), false);
  assert.equal(
    canRevertShippingFlow({ shippingFlowState: 'PREPARED', shippingDispatchSerial: 'DC01-5251' }),
    false,
  );
  assert.equal(
    canRevertShippingFlow({ shippingFlowState: 'PREPARED', isBsaleVoided: true }),
    false,
  );
  // Switched operationally from doc 45 shipping to store_pickup can revert even in phase 1
  assert.equal(
    canRevertShippingFlow({
      shippingFlowState: null,
      deliveryMode: 'store_pickup',
      documentTypeId: 45,
    }),
    true,
  );
});

test('Pre-dispatch controls · canSwitchShippingToPickup allows doc 45/50 before dispatch and blocks RT/dispatched/voided', () => {
  assert.equal(
    canSwitchShippingToPickup({ documentTypeId: 45, shippingFlowState: 'PREPARED', isPickup: false }),
    true,
  );
  assert.equal(
    canSwitchShippingToPickup({ documentTypeId: 50, shippingFlowState: null, isPickup: false }),
    true,
  );
  assert.equal(
    canSwitchShippingToPickup({ documentTypeId: 49, shippingFlowState: null, isPickup: true }),
    false,
  );
  assert.equal(
    canSwitchShippingToPickup({ documentTypeId: 45, shippingFlowState: 'DISPATCHED', isPickup: false }),
    false,
  );
  assert.equal(
    canSwitchShippingToPickup({
      documentTypeId: 45,
      shippingFlowState: 'PREPARED',
      shippingDispatchSerial: 'DC01-5251',
      isPickup: false,
    }),
    false,
  );
  assert.equal(
    canSwitchShippingToPickup({
      documentTypeId: 45,
      shippingFlowState: null,
      deliveryMode: 'store_pickup',
      isPickup: false,
    }),
    false,
  );
});

test('Pre-dispatch & admin controls · canSwitchPickupToShipping works for doc 49 AND doc 51 (RT LN) and canVoidDispatchAndRevert is ADMIN-only', () => {
  // TK09-1110 (doc 51 BSale Redes RT LN) in phase 1 or PREPARED -> allowed
  assert.equal(
    canSwitchPickupToShipping({ documentTypeId: 51, shippingFlowState: null, isPickup: true }),
    true,
  );
  assert.equal(
    canSwitchPickupToShipping({ documentTypeId: 49, shippingFlowState: 'PREPARED', isPickup: true }),
    true,
  );
  // Delivered / voided / shipping orders -> blocked
  assert.equal(
    canSwitchPickupToShipping({
      documentTypeId: 51,
      shippingFlowState: 'DELIVERED_STORE',
      isPickup: true,
    }),
    false,
  );
  assert.equal(
    canSwitchPickupToShipping({ documentTypeId: 45, shippingFlowState: null, isPickup: false }),
    false,
  );

  // Switched doc 51 -> shipping_override can revert back to pickup even in phase 1
  assert.equal(
    canRevertShippingFlow({
      documentTypeId: 51,
      deliveryMode: 'shipping_override',
      shippingFlowState: null,
    }),
    true,
  );

  // Admin-only DC01 void & revert
  assert.equal(
    canVoidDispatchAndRevert({
      shippingFlowState: 'DISPATCHED',
      shippingDispatchSerial: 'DC01-5251',
      userRole: 'Op',
    }),
    false,
  );
  assert.equal(
    canVoidDispatchAndRevert({
      shippingFlowState: 'DISPATCHED',
      shippingDispatchSerial: 'DC01-5251',
      userRole: 'Ow',
    }),
    true,
  );
  assert.equal(
    canVoidDispatchAndRevert({
      shippingFlowState: 'PREPARED',
      shippingDispatchSerial: null,
      userRole: 'Sa',
    }),
    false,
  );
});
