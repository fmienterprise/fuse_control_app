/**
 * FUSE x Olva — MAIN-world fetch observer (page-bridge.js).
 *
 * Non-invasively wraps window.fetch on registrodeenvios.olvacourier.com to
 * observe responses from service-registro-envios-prod.olvacourier.com without
 * altering arguments, headers, bodies, or returned Response objects.
 *
 * Emits window.postMessage({ source: 'FUSE_OLVA_BRIDGE', type, payload }, '*')
 * for:
 *   - GUIDE_DATA: post-payment guide/remito + cost + presaleId
 *   - LABEL_DATA: shipping label PDF ({ filename, pdf_base64 })
 */
(function () {
  'use strict';

  if (window.__FUSE_OLVA_BRIDGE_INSTALLED__) return;
  window.__FUSE_OLVA_BRIDGE_INSTALLED__ = true;

  const OLVA_API_HOST = 'service-registro-envios-prod.olvacourier.com';
  const BRIDGE_SOURCE = 'FUSE_OLVA_BRIDGE';

  const LABEL_URL_RE = /\/v1\/shipping-records\/cart\/([^/?#]+)\/label(?:\?|$)/i;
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
      window.postMessage(
        {
          source: BRIDGE_SOURCE,
          type,
          payload,
        },
        '*',
      );
    } catch {
      /* never disrupt host page */
    }
  }

  function processOlvaJson(_transport, _method, url, status, json) {
    if (status < 200 || status >= 300) return;

    const isLabel = LABEL_URL_RE.test(url);
    const isCartOrPayment = CART_URL_RE.test(url);
    const isPresale = PRESALE_URL_RE.test(url);

    if (isLabel) {
      const labelPayload = extractLabelData(json, url);
      if (labelPayload) emit('LABEL_DATA', labelPayload);
      return;
    }
    if (isCartOrPayment || isPresale) {
      const guidePayload = extractGuideData(json, url);
      if (guidePayload) emit('GUIDE_DATA', guidePayload);
    }
  }

  function inspectResponse(method, url, response) {
    if (!response || !url || url.indexOf(OLVA_API_HOST) === -1) return;
    try {
      const cloned = response.clone();
      cloned
        .text()
        .then((txt) => {
          let json = null;
          try {
            json = JSON.parse(txt);
          } catch {
            json = { rawPreview: txt.slice(0, 200) };
          }
          processOlvaJson('fetch', method, url, response.status, json);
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
      const fetchPromise = originalFetch.apply(this, args);

      if (url && url.indexOf(OLVA_API_HOST) !== -1) {
        fetchPromise.then(
          (response) => {
            inspectResponse(method, url, response);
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
          processOlvaJson('xhr', method, url, this.status, json);
        } catch {
          /* never disrupt host XHR */
        }
      });
    }
    return origSend.apply(this, args);
  };
})();
