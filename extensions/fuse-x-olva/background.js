/**
 * FUSE x Olva — MV3 Service Worker.
 *
 * Bridges content/popup requests to FUSE Control API using the user's active
 * browser session (credentials: 'include'):
 *   - FUSE_FETCH_PREFILL:           GET  /api/shipping/shipments/:orderNumber/olva-prefill
 *   - FUSE_ATTACH_GUIDE:            POST /api/shipping/shipments/:orderNumber/attach-olva-guide
 *   - FUSE_OLVA_TRACKING_SNAPSHOT:  POST /api/shipping/shipments/:orderNumber/olva-tracking-snapshot
 *   - FUSE_GET_STATE:               Reads activeOrder + lastCapture from chrome.storage.local
 *   - FUSE_RETRY_ATTACH:            Re-submits the last captured guide/PDF to FUSE Control
 *   - FUSE_CLEAR_ACTIVE:            Clears activeOrder + lastCapture from chrome.storage.local
 *
 * SETUP (R2.28) — client_secret de Olva:
 *   El secreto NO viaja en el bundle: el estado por defecto es vacío y cada
 *   operador lo configura una vez por navegador desde la consola del service
 *   worker (chrome://extensions → «Service Worker») o de cualquier página de
 *   la extensión:
 *     chrome.storage.local.set({ fuseOlvaClientSecret: '<client_secret>' })
 *   Si falta o está vacío, FUSE_PREPARE_OLVA_CART falla antes de llamar a
 *   /v1/token con un error que repite esta misma ruta.
 */
'use strict';

const DEFAULT_FUSE_API = 'https://fusecontrolapp.fuseops.app';

/**
 * A5 — ALLOWLIST de orígenes FUSE: `?fuseApi=` solo puede apuntar al FUSE
 * Control real (o al dev server local en el puerto 3020). Cualquier otro
 * origen http(s) cae en silencio a DEFAULT_FUSE_API (mismo fallback que
 * los valores no-http), para que el prefill y el POST del PDF de la
 * extensión jamás viajen a un servidor externo.
 */
const FUSE_API_ALLOWLIST = [
  'https://fusecontrolapp.fuseops.app',
  'http://localhost:3020',
  'http://127.0.0.1:3020',
];

const STORAGE_KEYS = {
  ACTIVE_ORDER: 'fuseOlvaActiveOrder',
  LAST_CAPTURE: 'fuseOlvaLastCapture',
  // R2.28 — client_secret de Olva: fuera del código, vacío por defecto.
  OLVA_CLIENT_SECRET: 'fuseOlvaClientSecret',
};

function normalizeFuseApi(raw) {
  if (!raw || typeof raw !== 'string') return DEFAULT_FUSE_API;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(trimmed)) return DEFAULT_FUSE_API;
  let origin;
  try {
    origin = new URL(trimmed).origin;
  } catch {
    return DEFAULT_FUSE_API;
  }
  if (!FUSE_API_ALLOWLIST.includes(origin)) return DEFAULT_FUSE_API;
  return trimmed;
}

function formatErrorMessage(status, data) {
  if (status === 401 || status === 403) {
    return 'Inicia sesión en FUSE Control primero y vuelve a intentarlo.';
  }
  const detail =
    data &&
    (Array.isArray(data.message)
      ? data.message.join(' ')
      : data.message || data.error);
  if (detail) return String(detail);
  return `FUSE Control respondió con HTTP ${status}.`;
}

async function safeStorageSet(patch) {
  try {
    await chrome.storage.local.set(patch);
  } catch (err) {
    // Fallback if a large PDF exceeds storage quota: persist metadata without pdfBase64.
    if (patch && patch[STORAGE_KEYS.LAST_CAPTURE] && patch[STORAGE_KEYS.LAST_CAPTURE].pdfBase64) {
      try {
        const slim = {
          ...patch[STORAGE_KEYS.LAST_CAPTURE],
          pdfBase64: null,
          pdfOmittedFromStorage: true,
        };
        await chrome.storage.local.set({ [STORAGE_KEYS.LAST_CAPTURE]: slim });
      } catch {
        /* best-effort storage */
      }
    }
    console.warn('[FUSE x Olva] storage.local.set warning:', err && err.message ? err.message : err);
  }
}

async function getStoredState() {
  try {
    const data = await chrome.storage.local.get([
      STORAGE_KEYS.ACTIVE_ORDER,
      STORAGE_KEYS.LAST_CAPTURE,
    ]);
    return {
      activeOrder: data[STORAGE_KEYS.ACTIVE_ORDER] || null,
      lastCapture: data[STORAGE_KEYS.LAST_CAPTURE] || null,
    };
  } catch {
    return { activeOrder: null, lastCapture: null };
  }
}

/**
 * R2.28 — client_secret de Olva configurado por el operador.
 * Estado por defecto: vacío (la clave no existe hasta que se guarda una vez,
 * ver SETUP en la cabecera). Devuelve '' si falta o si chrome.storage no está
 * disponible, para que el caller falle rápido con el error de setup en lugar
 * de mandar un secreto inventado a /v1/token.
 */
async function getOlvaClientSecret() {
  try {
    const data = await chrome.storage.local.get([STORAGE_KEYS.OLVA_CLIENT_SECRET]);
    const value = data[STORAGE_KEYS.OLVA_CLIENT_SECRET];
    return typeof value === 'string' ? value.trim() : '';
  } catch {
    return '';
  }
}

async function getFuseAuthHeaders(fuseApi, extra) {
  const headers = { Accept: 'application/json', ...(extra || {}) };
  try {
    if (chrome && chrome.cookies && typeof chrome.cookies.get === 'function') {
      const cookie = await chrome.cookies.get({ url: fuseApi, name: 'fuse_session' });
      if (cookie && cookie.value) {
        headers.Authorization = `Bearer ${cookie.value}`;
      }
    }
  } catch {
    /* fallback to credentials: include */
  }
  return headers;
}

async function handleFetchPrefill(msg) {
  const orderNumber = msg && msg.orderNumber ? String(msg.orderNumber).trim() : '';
  if (!orderNumber) {
    return { ok: false, status: 0, data: null, error: 'Número de pedido faltante.' };
  }

  const fuseApi = normalizeFuseApi(msg && msg.fuseApi);
  const url = `${fuseApi}/api/shipping/shipments/${encodeURIComponent(orderNumber)}/olva-prefill`;

  let res;
  try {
    const headers = await getFuseAuthHeaders(fuseApi);
    // R2.29 — todos los fetch de este worker llevan timeout de 15 s: un Olva
    // o FUSE colgado no puede dejar el HUD en «Guardando guía…» indefinidamente.
    res = await fetch(url, {
      method: 'GET',
      credentials: 'include',
      headers,
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    return {
      ok: false,
      status: 0,
      data: null,
      error: `No se pudo conectar con FUSE Control (${fuseApi}). ${err && err.message ? err.message : ''}`.trim(),
    };
  }

  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      data,
      error: formatErrorMessage(res.status, data),
    };
  }

  const state = await getStoredState();
  const updatedActive = {
    ...(state.activeOrder || {}),
    orderNumber,
    fuseApi,
    prefill: data,
    updatedAt: new Date().toISOString(),
  };
  await safeStorageSet({ [STORAGE_KEYS.ACTIVE_ORDER]: updatedActive });

  return { ok: true, status: res.status, data, error: null };
}

async function handleAttachGuide(msg) {
  const state = await getStoredState();
  const orderNumber = String(
    (msg && msg.orderNumber) || (state.activeOrder && state.activeOrder.orderNumber) || '',
  ).trim();
  const guideNumber = String((msg && msg.guideNumber) || '').trim();
  const fuseApi = normalizeFuseApi(
    (msg && msg.fuseApi) || (state.activeOrder && state.activeOrder.fuseApi),
  );

  if (!orderNumber) {
    return { ok: false, status: 0, data: null, error: 'No hay un pedido FUSE activo para adjuntar la guía.' };
  }
  if (!guideNumber) {
    return { ok: false, status: 0, data: null, error: 'Número de guía Olva faltante.' };
  }

  const payload = {
    guideNumber,
  };
  if (msg && msg.costPen !== undefined && msg.costPen !== null && msg.costPen !== '') {
    const parsedCost = Number(msg.costPen);
    if (Number.isFinite(parsedCost)) payload.costPen = parsedCost;
  }
  if (msg && msg.pdfBase64) payload.pdfBase64 = String(msg.pdfBase64);
  if (msg && msg.filename) payload.filename = String(msg.filename);
  if (msg && msg.presaleId) payload.presaleId = String(msg.presaleId);
  if (msg && msg.receiverPhone) payload.receiverPhone = String(msg.receiverPhone);
  if (msg && msg.receiverDocument) payload.receiverDocument = String(msg.receiverDocument);
  if (msg && msg.receiverName) payload.receiverName = String(msg.receiverName);
  if (msg && msg.pickupPin && /^\d{4}$/.test(String(msg.pickupPin).trim())) {
    payload.pickupPin = String(msg.pickupPin).trim();
  }
  if (msg && msg.deliveryType) {
    const dt = String(msg.deliveryType).trim().toUpperCase();
    if (dt === 'D' || dt === 'O') payload.deliveryType = dt;
  }
  if (msg && msg.officeId) payload.officeId = String(msg.officeId).trim();
  if (msg && msg.officeName) payload.officeName = String(msg.officeName).trim();
  if (msg && msg.officeAddress) payload.officeAddress = String(msg.officeAddress).trim();

  const url = `${fuseApi}/api/shipping/shipments/${encodeURIComponent(orderNumber)}/attach-olva-guide`;

  let res;
  let data = null;
  let ok = false;
  let status = 0;
  let error = null;

  try {
    const headers = await getFuseAuthHeaders(fuseApi, { 'Content-Type': 'application/json' });
    res = await fetch(url, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });
    status = res.status;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    ok = res.ok;
    if (!ok) {
      error = formatErrorMessage(status, data);
    }
  } catch (err) {
    ok = false;
    status = 0;
    error = `No se pudo conectar con FUSE Control (${fuseApi}). ${err && err.message ? err.message : ''}`.trim();
  }

  const prevCapture = state.lastCapture && state.lastCapture.orderNumber === orderNumber
    ? state.lastCapture
    : null;

  const lastCapture = {
    orderNumber,
    fuseApi,
    guideNumber,
    costPen: payload.costPen !== undefined ? payload.costPen : (prevCapture ? prevCapture.costPen : null),
    pdfBase64: payload.pdfBase64 || (prevCapture ? prevCapture.pdfBase64 : null),
    filename: payload.filename || (prevCapture ? prevCapture.filename : null),
    presaleId: payload.presaleId || (prevCapture ? prevCapture.presaleId : null),
    receiverPhone: payload.receiverPhone || (prevCapture ? prevCapture.receiverPhone : null),
    receiverDocument: payload.receiverDocument || (prevCapture ? prevCapture.receiverDocument : null),
    receiverName: payload.receiverName || (prevCapture ? prevCapture.receiverName : null),
    pickupPin: payload.pickupPin || (prevCapture ? prevCapture.pickupPin : null),
    deliveryType: payload.deliveryType || (prevCapture ? prevCapture.deliveryType : null),
    officeId: payload.officeId || (prevCapture ? prevCapture.officeId : null),
    officeName: payload.officeName || (prevCapture ? prevCapture.officeName : null),
    officeAddress: payload.officeAddress || (prevCapture ? prevCapture.officeAddress : null),
    hasPdf: Boolean(payload.pdfBase64 || (prevCapture && prevCapture.hasPdf)),
    attached: ok,
    attachStatus: status,
    attachError: error,
    updatedAt: new Date().toISOString(),
  };

  await safeStorageSet({ [STORAGE_KEYS.LAST_CAPTURE]: lastCapture });

  console.log(
    `[FUSE x Olva] attach-olva-guide order=#${orderNumber} guide=${guideNumber} pdf=${lastCapture.hasPdf} ok=${ok} status=${status}`,
  );

  return { ok, status, data, error };
}

async function handleRetryAttach() {
  const state = await getStoredState();
  const cap = state.lastCapture;
  if (!cap || !cap.guideNumber) {
    return {
      ok: false,
      status: 0,
      data: null,
      error: 'No hay ninguna guía capturada para re-enviar.',
    };
  }
  return handleAttachGuide({
    fuseApi: cap.fuseApi || (state.activeOrder && state.activeOrder.fuseApi),
    orderNumber: cap.orderNumber || (state.activeOrder && state.activeOrder.orderNumber),
    guideNumber: cap.guideNumber,
    costPen: cap.costPen,
    pdfBase64: cap.pdfBase64 || undefined,
    filename: cap.filename || undefined,
    presaleId: cap.presaleId || undefined,
    receiverPhone: cap.receiverPhone || undefined,
    receiverDocument: cap.receiverDocument || undefined,
    receiverName: cap.receiverName || undefined,
    pickupPin: cap.pickupPin || undefined,
    deliveryType: cap.deliveryType || undefined,
    officeId: cap.officeId || undefined,
    officeName: cap.officeName || undefined,
    officeAddress: cap.officeAddress || undefined,
  });
}

const OLVA_REGISTRY_BASE = 'https://service-registro-envios-prod.olvacourier.com';

const OLVA_PKG_DIMS = {
  sobre: { weight: 0.2, length: 20, width: 15, height: 2 },
  xxs: { weight: 0.5, length: 20, width: 15, height: 10 },
  xs: { weight: 1, length: 25, width: 16, height: 15 },
  s: { weight: 2, length: 30, width: 25, height: 16 },
  m: { weight: 3, length: 35, width: 27, height: 19 },
  l: { weight: 5, length: 40, width: 30, height: 25 },
  xl: { weight: 7, length: 45, width: 32, height: 29 },
};

async function olvaReq(token, method, path, body) {
  const res = await fetch(`${OLVA_REGISTRY_BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(15000),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const txt = await res.text();
  let json = null;
  try {
    json = JSON.parse(txt);
  } catch {
    json = { raw: txt.slice(0, 300) };
  }
  return { ok: res.ok, status: res.status, body: json };
}

async function handlePrepareOlvaCart(msg) {
  const prefill = (msg && msg.prefill) || {};
  const ubigeoCode = String((msg && msg.ubigeoCode) || prefill?.destination?.ubigeoCode || '').trim();
  const pkgKey = String((msg && msg.pkg) || prefill?.package?.bulto || 'xs').toLowerCase();
  const deliveryType = String((msg && msg.deliveryType) || prefill?.destination?.deliveryType || 'D').toUpperCase() === 'O' ? 'O' : 'D';
  const officeId = String((msg && msg.officeId) || prefill?.destination?.officeId || '').trim();
  const pickupPin = String((msg && msg.pickupPin) || prefill?.pickupPin || '').trim();
  const whoPays = String((msg && msg.whoPays) || 'ONLINE').toUpperCase() === 'DESTINATION' ? 'DESTINATION' : 'ONLINE';

  if (deliveryType === 'O' && !officeId) {
    return {
      ok: false,
      error: 'Selecciona la agencia/tienda Olva en FUSE Control antes de abrir Olva en modalidad Tienda/Agente.',
    };
  }

  // R2.28 — sin secret configurado no se llama a /v1/token: nada de secretos
  // hardcodeados en el bundle y el error dice dónde guardarlo.
  const clientSecret = await getOlvaClientSecret();
  if (!clientSecret) {
    return {
      ok: false,
      error:
        'client_secret de Olva no configurado. Abre la consola del service worker ' +
        '(chrome://extensions → Service Worker) y ejecuta ' +
        'chrome.storage.local.set({ fuseOlvaClientSecret: "<client_secret>" }).',
    };
  }

  const tkRes = await fetch(`${OLVA_REGISTRY_BASE}/v1/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      grant_type: 'client_credentials',
      client_id: 'app_web_id',
      client_secret: clientSecret,
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!tkRes.ok) {
    return { ok: false, error: `No se pudo iniciar sesión en Olva (HTTP ${tkRes.status}).` };
  }
  const tkJson = await tkRes.json();
  const token = tkJson && tkJson.access_token;
  if (!token) {
    return { ok: false, error: 'Olva no devolvió access_token.' };
  }

  // Resolver ubigeo_id de destino (y tienda/agencia cuando deliveryType === 'O')
  let storeHit = null;
  if (deliveryType === 'O') {
    const storesRes = await olvaReq(
      token,
      'GET',
      '/v1/shipping-records/destinations?mode=store&modality=package&ubigeo_code=150103',
    );
    const stores = Array.isArray(storesRes.body?.data)
      ? storesRes.body.data
      : Array.isArray(storesRes.body)
        ? storesRes.body
        : [];
    storeHit =
      stores.find((s) => String(s?.office_id ?? s?.officeId ?? s?.id ?? '').trim() === officeId) ||
      null;
  }

  let resolvedUbigeoId =
    deliveryType === 'O' && storeHit && (storeHit.ubigeo_id || storeHit.ubigeoId)
      ? String(storeHit.ubigeo_id || storeHit.ubigeoId).trim()
      : '';

  if (!resolvedUbigeoId) {
    const ubsRes = await olvaReq(token, 'GET', '/v1/shipping-records/ubigeos');
    const ubs = Array.isArray(ubsRes.body?.data) ? ubsRes.body.data : [];
    const targetUbigeoCode =
      (deliveryType === 'O' && storeHit && String(storeHit.ubigeo_code || storeHit.ubigeoCode || '').trim()) ||
      ubigeoCode;
    let destHit = targetUbigeoCode
      ? ubs.find((u) => String(u.ubigeo_code).trim() === targetUbigeoCode)
      : null;
    if (!destHit && prefill?.destination?.district) {
      const norm = (s) =>
        String(s || '')
          .normalize('NFKD')
          .replace(/[\u0300-\u036f]/g, '')
          .toUpperCase()
          .trim();
      const target = norm(prefill.destination.district);
      destHit = ubs.find((u) => norm(u.district) === target);
    }
    if (destHit?.ubigeo_id) {
      resolvedUbigeoId = String(destHit.ubigeo_id);
    }
  }

  if (!resolvedUbigeoId) {
    return {
      ok: false,
      error: `Selecciona un distrito destino válido en FUSE Control antes de abrir Olva (ubigeo "${ubigeoCode || 'vacío'}").`,
    };
  }

  const sender = prefill.sender || {};
  const senderDoc = String(sender.documentNumber || '20611213388').replace(/\D/g, '') || '20611213388';
  const senderDocType = senderDoc.length === 11 ? 'RUC' : 'DNI';
  const senderName = String(sender.firstNames || 'FUSE APPAREL S.A.C.').trim();
  const senderPhone = String(sender.phone || '997556605').replace(/\D/g, '').slice(-9) || '997556605';

  const cartRes = await olvaReq(token, 'POST', '/v1/cart', {
    shipment_modality: 'package',
    person: {
      document_type: senderDocType,
      document_number: senderDoc,
      first_names: senderName,
      last_name: null,
      phone: senderPhone,
      email: null,
    },
  });
  const cartId = String(cartRes.body?.data?.session_id || cartRes.body?.session_id || '').trim();
  if (!cartRes.ok || !cartId) {
    return { ok: false, error: `Olva rechazó crear el carrito (HTTP ${cartRes.status}).` };
  }

  const origRes = await olvaReq(token, 'PUT', `/v1/cart/${cartId}/origin`, {
    headquarter_id: '43',
    ubigeo_id: '1403',
    headquarter_name: 'SEDE LIMA',
    address: 'AV. ARGENTINA 4458',
    ubigeo: 'LIMA - LIMA - INDEPENDENCIA',
    name: 'LIMA',
    show_insurance_option: true,
  });
  if (!origRes.ok) {
    return { ok: false, error: `Olva rechazó origen SEDE LIMA (HTTP ${origRes.status}).` };
  }

  const wpRes = await olvaReq(token, 'PUT', `/v1/cart/${cartId}/who-pays`, { who_pays: whoPays });
  if (!wpRes.ok) {
    return { ok: false, error: `Olva rechazó modalidad ${whoPays} (HTTP ${wpRes.status}).` };
  }

  const receiver = prefill.receiver || {};
  const recvDoc = String(receiver.documentNumber || '').replace(/\D/g, '') || '70519307';
  const recvDocType = recvDoc.length === 11 ? 'RUC' : 'DNI';
  const recvFirst = String(receiver.firstNames || 'CLIENTE').trim().slice(0, 60);
  const recvLast = String(receiver.lastName || 'FUSE').trim().slice(0, 60);
  const recvPhone = String(receiver.phone || senderPhone).replace(/\D/g, '').slice(-9) || senderPhone;

  const dest = prefill.destination || {};
  const address = String(dest.address || dest.district || 'DIRECCION CLIENTE').trim().slice(0, 120);
  const reference = String(dest.reference || dest.district || 'REFERENCIA CLIENTE').trim().slice(0, 120);
  const safeRef = reference.length >= 3 ? reference : 'REFERENCIA CLIENTE';

  const resolvedOfficeName =
    deliveryType === 'O'
      ? String(storeHit?.office_name || storeHit?.officeName || dest.officeName || '').trim().slice(0, 120)
      : '';
  const resolvedOfficeAddress =
    deliveryType === 'O'
      ? String(storeHit?.office_address || storeHit?.officeAddress || dest.officeAddress || '').trim().slice(0, 120)
      : '';

  const destinationPayload =
    deliveryType === 'O'
      ? {
          ubigeo_id: resolvedUbigeoId,
          office_id: officeId,
          address: resolvedOfficeAddress || resolvedOfficeName || address,
          street: resolvedOfficeAddress || resolvedOfficeName || address,
          reference:
            resolvedOfficeName && resolvedOfficeName.length >= 3
              ? resolvedOfficeName
              : safeRef,
          delivery_type: 'O',
        }
      : {
          ubigeo_id: resolvedUbigeoId,
          address,
          street: address,
          reference: safeRef,
          delivery_type: deliveryType,
        };

  const dims = OLVA_PKG_DIMS[pkgKey] || OLVA_PKG_DIMS.xs;
  const declaredValue = Math.max(10, Math.min(5000, Number(prefill?.package?.declaredValuePen) || 50));

  const itemRes = await olvaReq(token, 'POST', `/v1/cart/${cartId}/item`, {
    who_receive: {
      document_type: recvDocType,
      document_number: recvDoc,
      first_names: recvFirst,
      last_name: recvLast,
      phone: recvPhone,
    },
    destination: destinationPayload,
    service: { return_charge: false, delivery_type: deliveryType },
    what_send: {
      shipment_type: 2,
      weight: dims.weight,
      fragile: false,
      height: dims.height,
      width: dims.width,
      length: dims.length,
      article_id: 227,
      declared_value: declaredValue,
      size_id: null,
      custom_size: true,
      insurance_accepted: false,
    },
  });
  if (!itemRes.ok) {
    const detail = itemRes.body?.errors?.[0]?.detail || itemRes.body?.detail || `HTTP ${itemRes.status}`;
    return { ok: false, error: `Olva rechazó los datos del envío: ${detail}` };
  }

  let pinApplied = false;
  if (deliveryType === 'O' && /^\d{4}$/.test(pickupPin)) {
    try {
      const pinRes = await olvaReq(token, 'PUT', `/v1/shipping-records/cart/${cartId}/pin`, {
        pin: pickupPin,
      });
      if (pinRes.ok) {
        pinApplied = true;
      } else {
        console.warn(
          `[FUSE x Olva] PUT /v1/shipping-records/cart/${cartId}/pin rejected (HTTP ${pinRes.status}):`,
          pinRes.body,
        );
      }
    } catch (pinErr) {
      console.warn(
        `[FUSE x Olva] PUT /v1/shipping-records/cart/${cartId}/pin error:`,
        pinErr && pinErr.message ? pinErr.message : pinErr,
      );
    }
  }

  const getCartRes = await olvaReq(token, 'GET', `/v1/cart/${cartId}`);
  const cartData = getCartRes.body?.data || {};
  const amountPen = Number(itemRes.body?.pricing?.amount ?? itemRes.body?.rate?.amount ?? 0) || null;

  return {
    ok: true,
    token,
    // R2.30 — el refresh_token de Olva no sale de este worker: el portal solo
    // necesita el access token de corta vida para el carrito/step 3.
    cartId,
    cartData,
    amountPen,
    deliveryType,
    officeId: deliveryType === 'O' ? officeId : '',
    officeName: resolvedOfficeName,
    officeAddress: resolvedOfficeAddress,
    pickupPin: pinApplied ? pickupPin : '',
    pinApplied,
  };
}

async function handleOlvaTrackingSnapshot(msg) {
  const orderNumber = msg && msg.orderNumber ? String(msg.orderNumber).trim() : '';
  const guideNumber = msg && msg.guideNumber ? String(msg.guideNumber).trim() : '';
  const rawPayload =
    msg && msg.rawPayload && typeof msg.rawPayload === 'object' ? msg.rawPayload : null;

  if (!orderNumber) {
    return { ok: false, status: 0, data: null, error: 'Número de pedido faltante.' };
  }
  if (!guideNumber || !rawPayload) {
    return { ok: false, status: 0, data: null, error: 'Snapshot de tracking Olva inválido.' };
  }

  const state = await getStoredState();
  const fuseBaseUrl = normalizeFuseApi(
    (msg && msg.fuseApi) || (state.activeOrder && state.activeOrder.fuseApi),
  );
  const url = `${fuseBaseUrl}/api/shipping/shipments/${encodeURIComponent(orderNumber)}/olva-tracking-snapshot`;

  let res;
  let data = null;
  let ok = false;
  let status = 0;
  let error = null;

  try {
    const headers = await getFuseAuthHeaders(fuseBaseUrl, { 'Content-Type': 'application/json' });
    res = await fetch(url, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({
        rawPayload,
        guideNumber,
      }),
      signal: AbortSignal.timeout(15000),
    });
    status = res.status;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    ok = res.ok;
    if (!ok) {
      error = formatErrorMessage(status, data);
    }
  } catch (err) {
    ok = false;
    status = 0;
    error = `No se pudo conectar con FUSE Control (${fuseBaseUrl}). ${err && err.message ? err.message : ''}`.trim();
  }

  console.log(
    `[FUSE x Olva] olva-tracking-snapshot order=#${orderNumber} guide=${guideNumber} ok=${ok} status=${status}`,
  );

  return { ok, status, data, error };
}

async function handleClearActive() {
  try {
    await chrome.storage.local.remove([
      STORAGE_KEYS.ACTIVE_ORDER,
      STORAGE_KEYS.LAST_CAPTURE,
    ]);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : 'No se pudo limpiar el estado.' };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return undefined;

  if (message.type === 'FUSE_CLOSE_TAB') {
    const tabId = sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null;
    if (tabId !== null && chrome.tabs && typeof chrome.tabs.remove === 'function') {
      chrome.tabs
        .remove(tabId)
        .then(() => sendResponse({ ok: true }))
        .catch((err) => sendResponse({ ok: false, error: String(err && err.message ? err.message : err) }));
      return true;
    }
    sendResponse({ ok: false, error: 'Tab ID no disponible.' });
    return false;
  }

  if (message.type === 'FUSE_FETCH_PREFILL') {
    handleFetchPrefill(message)
      .then(sendResponse)
      .catch((err) =>
        sendResponse({ ok: false, status: 0, data: null, error: String(err && err.message ? err.message : err) }),
      );
    return true;
  }

  if (message.type === 'FUSE_ATTACH_GUIDE') {
    handleAttachGuide(message)
      .then(sendResponse)
      .catch((err) =>
        sendResponse({ ok: false, status: 0, data: null, error: String(err && err.message ? err.message : err) }),
      );
    return true;
  }

  if (message.type === 'FUSE_OLVA_TRACKING_SNAPSHOT') {
    handleOlvaTrackingSnapshot(message)
      .then(sendResponse)
      .catch((err) =>
        sendResponse({ ok: false, status: 0, data: null, error: String(err && err.message ? err.message : err) }),
      );
    return true;
  }

  if (message.type === 'FUSE_GET_STATE') {
    getStoredState()
      .then((state) => sendResponse({ ok: true, ...state }))
      .catch((err) => sendResponse({ ok: false, error: String(err && err.message ? err.message : err) }));
    return true;
  }

  if (message.type === 'FUSE_RETRY_ATTACH') {
    handleRetryAttach()
      .then(sendResponse)
      .catch((err) =>
        sendResponse({ ok: false, status: 0, data: null, error: String(err && err.message ? err.message : err) }),
      );
    return true;
  }

  if (message.type === 'FUSE_PREPARE_OLVA_CART') {
    handlePrepareOlvaCart(message)
      .then(sendResponse)
      .catch((err) =>
        sendResponse({ ok: false, error: String(err && err.message ? err.message : err) }),
      );
    return true;
  }

  if (message.type === 'FUSE_CLEAR_ACTIVE') {
    handleClearActive()
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: String(err && err.message ? err.message : err) }));
    return true;
  }

  return undefined;
});
