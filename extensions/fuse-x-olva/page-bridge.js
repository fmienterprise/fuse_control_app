/**
 * FUSE x Olva — MAIN-world fetch observer (page-bridge.js).
 *
 * Non-invasively wraps window.fetch on registrodeenvios.olvacourier.com to
 * observe responses from service-registro-envios-prod.olvacourier.com without
 * altering arguments, headers, bodies, or returned Response objects.
 *
 * Emits window.postMessage({ source: 'FUSE_OLVA_BRIDGE', type, payload },
 * OLVA_PORTAL_ORIGIN) — solo desde la página del portal Olva y hacia su
 * propio origen (A5: nunca '*').
 * for:
 *   - GUIDE_DATA: post-payment guide/remito + cost + presaleId (+ pickupPin & office info)
 *   - LABEL_DATA: shipping label PDF ({ filename, pdf_base64 })
 *   - PIN_DATA: 4-digit Olva pickup PIN ({ pickupPin })
 *   - OFFICE_DATA: Tienda/Agente delivery/office metadata ({ deliveryType, officeId, officeName, officeAddress })
 */
(function () {
  'use strict';

  if (window.__FUSE_OLVA_BRIDGE_INSTALLED__) return;
  window.__FUSE_OLVA_BRIDGE_INSTALLED__ = true;

  const OLVA_API_HOST = 'service-registro-envios-prod.olvacourier.com';
  const BRIDGE_SOURCE = 'FUSE_OLVA_BRIDGE';
  // A5 — allowlist de origen del puente FUSE: solo la página del portal Olva
  // emite mensajes FUSE_OLVA_BRIDGE, y solo hacia ese mismo origen (nunca
  // '*'). OLVA_API_HOST de arriba sigue siendo el host de la parte OLVA
  // (fetch/XHR interceptados) — el check de origen se aplica SOLO a los
  // mensajes del puente FUSE.
  const OLVA_PORTAL_ORIGIN = 'https://registrodeenvios.olvacourier.com';

  function isAllowedBridgeOrigin(origin) {
    return origin === OLVA_PORTAL_ORIGIN;
  }

  const LABEL_URL_RE = /\/v1\/shipping-records\/cart\/([^/?#]+)\/label(?:\?|$)/i;
  const PIN_URL_RE = /\/v1\/shipping-records\/cart\/([^/?#]+)\/pin(?:\?|$)/i;
  const CART_URL_RE = /\/v1\/cart\/([^/?#]+)(?:\/payment\/[^?#]*)?(?:\?|$)/i;
  const PAYMENT_SESSION_RE = /\/payment\/niubiz\/session(?:\?|$)/i;
  const PRESALE_URL_RE = /\/v1\/presale\/generate(?:\?|$)/i;

  function resolveUrl(input) {
    if (typeof input === 'string') return input;
    if (input && typeof input.url === 'string') return input.url;
    if (input instanceof URL) return input.toString();
    return '';
  }

  function nonEmptyString(value) {
    if (value === null || value === undefined) return '';
    const s = String(value).trim();
    return s.length > 0 ? s : '';
  }

  function normalizePin(value) {
    const s = nonEmptyString(value);
    return /^\d{4}$/.test(s) ? s : '';
  }

  function extractPinFromBody(rawBody) {
    if (!rawBody) return '';
    let text = '';
    try {
      if (typeof rawBody === 'string') {
        text = rawBody;
      } else if (rawBody instanceof URLSearchParams) {
        return normalizePin(rawBody.get('pin') || rawBody.get('pickupPin') || rawBody.get('pickup_pin'));
      } else if (typeof ArrayBuffer !== 'undefined' && (rawBody instanceof ArrayBuffer || ArrayBuffer.isView(rawBody))) {
        text = new TextDecoder().decode(rawBody);
      } else if (typeof rawBody === 'object' && typeof rawBody.pin !== 'undefined') {
        return normalizePin(rawBody.pin);
      }
    } catch {
      return '';
    }
    if (!text) return '';
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object') {
        return (
          normalizePin(parsed.pin) ||
          normalizePin(parsed.pickupPin) ||
          normalizePin(parsed.pickup_pin) ||
          normalizePin(parsed.data && parsed.data.pin)
        );
      }
    } catch {
      /* ignore non-JSON body */
    }
    return '';
  }

  function extractPinFromJson(json) {
    if (!json || typeof json !== 'object') return '';
    const inner = json.data && typeof json.data === 'object' ? json.data : json;
    const presale =
      (inner.presale_result && typeof inner.presale_result === 'object' && inner.presale_result) ||
      (inner.presale && typeof inner.presale === 'object' && inner.presale) ||
      (json.presale_result && typeof json.presale_result === 'object' && json.presale_result) ||
      null;
    const firstItem =
      (Array.isArray(inner.items) && inner.items[0]) ||
      (Array.isArray(json.items) && json.items[0]) ||
      null;

    const candidates = [
      inner.pin,
      inner.pickup_pin,
      inner.pickupPin,
      presale && presale.pin,
      presale && presale.pickup_pin,
      presale && presale.pickupPin,
      json.pin,
      json.pickup_pin,
      json.pickupPin,
      firstItem && firstItem.pin,
      firstItem && firstItem.pickup_pin,
      firstItem && firstItem.pickupPin,
    ];
    for (const c of candidates) {
      const pin = normalizePin(c);
      if (pin) return pin;
    }
    return '';
  }

  function extractOfficeInfo(json) {
    if (!json || typeof json !== 'object') return null;
    const inner = json.data && typeof json.data === 'object' ? json.data : json;
    const firstItem =
      (Array.isArray(inner.items) && inner.items[0]) ||
      (Array.isArray(json.items) && json.items[0]) ||
      null;
    const dest =
      (firstItem && firstItem.destination && typeof firstItem.destination === 'object' && firstItem.destination) ||
      (inner.destination && typeof inner.destination === 'object' && inner.destination) ||
      null;
    const service =
      (firstItem && firstItem.service && typeof firstItem.service === 'object' && firstItem.service) ||
      (inner.service && typeof inner.service === 'object' && inner.service) ||
      null;
    const office =
      (dest && dest.office && typeof dest.office === 'object' && dest.office) ||
      (inner.office && typeof inner.office === 'object' && inner.office) ||
      null;

    const rawDelivery = nonEmptyString(
      (dest && (dest.delivery_type || dest.deliveryType)) ||
        (service && (service.delivery_type || service.deliveryType)),
    ).toUpperCase();
    const officeId = nonEmptyString(
      (dest && (dest.office_id || dest.officeId)) ||
        (office && (office.office_id || office.officeId || office.id)),
    );
    const deliveryType =
      rawDelivery === 'O' || rawDelivery === 'D' ? rawDelivery : officeId ? 'O' : '';
    const officeName = nonEmptyString(
      (office && (office.office_name || office.officeName || office.name)) ||
        (dest && (dest.office_name || dest.officeName)) ||
        (deliveryType === 'O' && officeId && dest ? dest.reference : ''),
    );
    const officeAddress = nonEmptyString(
      (office && (office.office_address || office.officeAddress || office.address)) ||
        (dest && (dest.office_address || dest.officeAddress)) ||
        (deliveryType === 'O' && officeId && dest ? dest.address || dest.street : ''),
    );

    if (!deliveryType && !officeId && !officeName && !officeAddress) return null;
    return {
      deliveryType: deliveryType || null,
      officeId: officeId || null,
      officeName: officeName || null,
      officeAddress: officeAddress || null,
    };
  }

  function extractRemitoFromArray(arr) {
    if (!Array.isArray(arr)) return '';
    for (const entry of arr) {
      if (typeof entry === 'string' && entry.trim()) return entry.trim();
      if (entry && typeof entry === 'object') {
        const candidate =
          nonEmptyString(entry.remito) ||
          nonEmptyString(entry.nro_remito) ||
          nonEmptyString(entry.nroRemito) ||
          nonEmptyString(entry.guia) ||
          nonEmptyString(entry.tracking) ||
          nonEmptyString(entry.number) ||
          nonEmptyString(entry.numero);
        if (candidate) return candidate;
      }
    }
    return '';
  }

  function extractCostPen(root, inner) {
    const candidates = [
      inner && inner.pricing && inner.pricing.total,
      inner && inner.pricing && inner.pricing.amount,
      root && root.pricing && root.pricing.total,
      root && root.pricing && root.pricing.amount,
      inner && Array.isArray(inner.items) && inner.items[0] && inner.items[0].pricing && inner.items[0].pricing.amount,
      inner && Array.isArray(inner.items) && inner.items[0] && inner.items[0].pricing && inner.items[0].pricing.total,
      root && Array.isArray(root.items) && root.items[0] && root.items[0].pricing && root.items[0].pricing.amount,
      inner && inner.payment && inner.payment.amount,
      root && root.payment && root.payment.amount,
      inner && inner.total,
      root && root.total,
    ];
    for (const c of candidates) {
      if (c !== null && c !== undefined && c !== '') {
        const num = Number(c);
        if (Number.isFinite(num) && num > 0) return num;
      }
    }
    return null;
  }

  /**
   * Destinatario real del carrito Olva (`data.person`). FUSE lo usa para
   * comprobar que el rótulo corresponde al pedido activo antes de adjuntarlo:
   * si el operador estaba registrando a otro cliente, el rótulo nunca se pega
   * en el pedido equivocado (y el PDF jamás se pierde).
   */
  const FUSE_SENDER_RUC = '20611213388';
  const FUSE_SENDER_PHONE_LAST9 = '920593947';

  function extractReceiver(json) {
    if (!json || typeof json !== 'object') return null;
    const inner = json.data && typeof json.data === 'object' ? json.data : json;
    const candidates = [
      inner.destination && typeof inner.destination === 'object' ? inner.destination.person : null,
      inner.receiver && typeof inner.receiver === 'object' ? inner.receiver : null,
      inner.recipient && typeof inner.recipient === 'object' ? inner.recipient : null,
      json.destination && typeof json.destination === 'object' ? json.destination.person : null,
      inner.person && typeof inner.person === 'object' ? inner.person : null,
      json.person && typeof json.person === 'object' ? json.person : null,
    ];

    for (const person of candidates) {
      if (!person) continue;
      const document = nonEmptyString(
        person.document_number || person.documentNumber || person.document || person.dni || person.nro_documento,
      );
      const phone = nonEmptyString(
        person.phone || person.phone_number || person.telefono || person.cell || person.celular,
      );
      const docDigits = document.replace(/\D/g, '');
      const phoneDigits = phone.replace(/\D/g, '');
      if (
        docDigits === FUSE_SENDER_RUC ||
        (phoneDigits.length >= 9 && phoneDigits.slice(-9) === FUSE_SENDER_PHONE_LAST9)
      ) {
        continue;
      }
      const name =
        nonEmptyString(
          [
            person.first_names || person.nombres,
            person.last_name || person.last_names || person.apellido,
          ]
            .filter(Boolean)
            .join(' '),
        ) || nonEmptyString(person.name || person.fullName || person.full_name);

      if (document || phone) return { document, phone, name };
    }
    return null;
  }

  function extractGuideData(json, url) {
    if (!json || typeof json !== 'object') return null;
    if (PAYMENT_SESSION_RE.test(url)) return null;

    const inner = json.data && typeof json.data === 'object' ? json.data : json;
    const presale =
      (inner.presale_result && typeof inner.presale_result === 'object' && inner.presale_result) ||
      (inner.presale && typeof inner.presale === 'object' && inner.presale) ||
      (json.presale_result && typeof json.presale_result === 'object' && json.presale_result) ||
      null;

    // Require real post-payment remito or confirmed payment before emitting guide data.
    const rawRemito =
      (Array.isArray(inner.items) && extractRemitoFromArray(inner.items)) ||
      extractRemitoFromArray(presale && presale.remitos) ||
      extractRemitoFromArray(inner.remitos) ||
      extractRemitoFromArray(json.remitos) ||
      nonEmptyString(presale && (presale.guia || presale.remito || presale.nro_remito)) ||
      nonEmptyString(inner.guia || inner.remito || inner.nro_remito) ||
      nonEmptyString(json.guia || json.remito || json.nro_remito);

    const isPaid =
      Boolean(rawRemito) ||
      Boolean(presale && (presale.presale_id || presale.remitos)) ||
      (inner.payment && String(inner.payment.status || '').toLowerCase() === 'success');

    if (!isPaid) return null;

    const guideNumber =
      rawRemito ||
      nonEmptyString(presale && (presale.nro_pedido || presale.nroPedidoPreventa)) ||
      nonEmptyString(inner.nro_pedido || inner.nroPedidoPreventa) ||
      nonEmptyString(json.nro_pedido || json.nroPedidoPreventa);

    if (!guideNumber) return null;

    const cartMatch = url.match(CART_URL_RE);
    const cartId =
      (cartMatch && cartMatch[1]) ||
      nonEmptyString(json.session_id) ||
      nonEmptyString(inner.session_id) ||
      null;

    const presaleId =
      nonEmptyString(presale && (presale.presale_id || presale.presaleId || presale.id)) ||
      nonEmptyString(inner.presale_id || inner.presaleId) ||
      nonEmptyString(json.presale_id || json.presaleId) ||
      cartId;

    const costPen = extractCostPen(json, inner);

    return {
      guideNumber,
      costPen,
      presaleId: presaleId || null,
      cartId,
      url,
    };
  }

  function extractLabelData(json, url) {
    if (!json || typeof json !== 'object') return null;
    const inner = json.data && typeof json.data === 'object' ? json.data : json;
    const pdfBase64 = nonEmptyString(inner.pdf_base64 || json.pdf_base64 || inner.pdfBase64 || json.pdfBase64);
    if (!pdfBase64) return null;

    const filename =
      nonEmptyString(inner.filename || json.filename) || 'rotulo-olva.pdf';
    const labelMatch = url.match(LABEL_URL_RE);

    return {
      filename,
      pdf_base64: pdfBase64,
      cartId: labelMatch ? labelMatch[1] : null,
      url,
    };
  }

  function emit(type, payload) {
    try {
      // A5: validación de origen limitada a los mensajes del puente FUSE —
      // si la página no es el portal Olva, no se emite nada.
      if (!isAllowedBridgeOrigin(window.location && window.location.origin)) return;
      window.postMessage(
        {
          source: BRIDGE_SOURCE,
          type,
          payload,
        },
        OLVA_PORTAL_ORIGIN,
      );
    } catch {
      /* never disrupt host page */
    }
  }

  function processOlvaJson(_transport, _method, url, status, json, requestPin) {
    if (status < 200 || status >= 300) return;

    const isPin = PIN_URL_RE.test(url);
    const isLabel = LABEL_URL_RE.test(url);
    const isCartOrPayment = CART_URL_RE.test(url);
    const isPresale = PRESALE_URL_RE.test(url);

    if (isPin) {
      const pickupPin = normalizePin(requestPin) || extractPinFromJson(json);
      if (pickupPin) {
        const pinMatch = url.match(PIN_URL_RE);
        emit('PIN_DATA', {
          pickupPin,
          cartId: pinMatch ? pinMatch[1] : null,
          url,
        });
      }
      return;
    }

    if (isLabel) {
      const labelPayload = extractLabelData(json, url);
      if (labelPayload) emit('LABEL_DATA', labelPayload);
      return;
    }
    if (isCartOrPayment || isPresale) {
      const receiver = extractReceiver(json);
      if (receiver) emit('RECEIVER_DATA', receiver);

      const pickupPin = extractPinFromJson(json);
      if (pickupPin) {
        emit('PIN_DATA', { pickupPin, url });
      }

      const officeInfo = extractOfficeInfo(json);
      if (officeInfo) {
        emit('OFFICE_DATA', officeInfo);
      }

      const guidePayload = extractGuideData(json, url);
      if (guidePayload) {
        const enriched = { ...guidePayload };
        if (receiver) enriched.receiver = receiver;
        if (pickupPin) enriched.pickupPin = pickupPin;
        if (officeInfo) {
          if (officeInfo.deliveryType) enriched.deliveryType = officeInfo.deliveryType;
          if (officeInfo.officeId) enriched.officeId = officeInfo.officeId;
          if (officeInfo.officeName) enriched.officeName = officeInfo.officeName;
          if (officeInfo.officeAddress) enriched.officeAddress = officeInfo.officeAddress;
          enriched.office = officeInfo;
        }
        emit('GUIDE_DATA', enriched);
      }
    }
  }

  function inspectResponse(method, url, response, requestPinPromise) {
    if (!response || !url || url.indexOf(OLVA_API_HOST) === -1) return;
    try {
      const cloned = response.clone();
      Promise.all([
        cloned.text().catch(() => ''),
        requestPinPromise ? requestPinPromise.catch(() => '') : Promise.resolve(''),
      ])
        .then(([txt, reqPin]) => {
          let json = null;
          try {
            json = JSON.parse(txt);
          } catch {
            json = { rawPreview: String(txt || '').slice(0, 200) };
          }
          processOlvaJson('fetch', method, url, response.status, json, reqPin);
        })
        .catch(() => {
          /* ignore */
        });
    } catch {
      /* clone failed — ignore */
    }
  }

  const originalFetch = window.fetch;
  if (typeof originalFetch === 'function') {
    window.fetch = function fuseOlvaWrappedFetch(...args) {
      const url = resolveUrl(args[0]);
      const method = (args[1] && args[1].method) || (args[0] && args[0].method) || 'GET';

      let requestPinPromise = null;
      if (url && url.indexOf(OLVA_API_HOST) !== -1 && PIN_URL_RE.test(url)) {
        const directPin = extractPinFromBody(args[1] && args[1].body);
        if (directPin) {
          requestPinPromise = Promise.resolve(directPin);
        } else if (
          args[0] &&
          typeof args[0] === 'object' &&
          typeof args[0].clone === 'function' &&
          !args[0].bodyUsed
        ) {
          try {
            const reqClone = args[0].clone();
            requestPinPromise = reqClone.text().then(extractPinFromBody).catch(() => '');
          } catch {
            requestPinPromise = null;
          }
        }
      }

      const fetchPromise = originalFetch.apply(this, args);

      if (url && url.indexOf(OLVA_API_HOST) !== -1) {
        fetchPromise.then(
          (response) => {
            inspectResponse(method, url, response, requestPinPromise);
          },
          () => {
            /* network failure — let original promise reject normally */
          },
        );
      }

      return fetchPromise;
    };
  }

  // Angular HttpClient uses XMLHttpRequest by default — wrap XHR non-invasively too!
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function fuseOlvaXhrOpen(method, url, ...rest) {
    this.__fuseOlvaMethod = method;
    this.__fuseOlvaUrl = typeof url === 'string' ? url : String(url || '');
    return origOpen.call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.send = function fuseOlvaXhrSend(...args) {
    const url = this.__fuseOlvaUrl || '';
    const method = this.__fuseOlvaMethod || 'GET';
    if (url.indexOf(OLVA_API_HOST) !== -1) {
      const requestPin = PIN_URL_RE.test(url) ? extractPinFromBody(args[0]) : '';
      this.addEventListener('loadend', () => {
        try {
          let json = null;
          if (this.responseType === '' || this.responseType === 'text') {
            const txt = String(this.responseText || '');
            try {
              json = JSON.parse(txt);
            } catch {
              json = { rawPreview: txt.slice(0, 200) };
            }
          } else if (this.responseType === 'json') {
            json = this.response;
          } else {
            json = { responseType: this.responseType };
          }
          processOlvaJson('xhr', method, url, this.status, json, requestPin);
        } catch {
          /* never disrupt host XHR */
        }
      });
    }
    return origSend.apply(this, args);
  };
})();
