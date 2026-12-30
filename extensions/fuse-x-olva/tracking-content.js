/**
 * FUSE x Olva — Passive tracking snapshot sync on tracking.olvacourier.com.
 *
 * When the operator opens Olva tracking from FUSE Control
 * (`https://tracking.olvacourier.com/?q=3287402-26&fuseOrder=%231744`),
 * reads the already-loaded same-origin tracking JSON and relays it to
 * background.js to persist in FUSE Control. Never attempts any CAPTCHA bypass.
 */
(function () {
  'use strict';

  if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.id) return;
  if (window.location.hostname !== 'tracking.olvacourier.com') return;
  if (window.__FUSE_OLVA_TRACKING_CONTENT_INIT__) return;
  window.__FUSE_OLVA_TRACKING_CONTENT_INIT__ = true;

  const BADGE_ID = 'fuse-x-olva-tracking-badge';
  const ALLOWED_FUSE_ORIGINS = new Set([
    'https://fusecontrolapp.fuseops.app',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://localhost:3020',
    'http://127.0.0.1:3020',
  ]);

  function parseGuideParts(rawGuide) {
    const cleaned = String(rawGuide || '').trim();
    if (!cleaned) return null;
    const defaultEmision = String(new Date().getFullYear()).slice(-2);
    const match = cleaned.match(/^([^-]+)-(\d{2,4})$/);
    if (match) {
      const tracking = match[1].trim();
      const emision = match[2].slice(-2);
      return tracking ? { tracking, emision } : null;
    }
    return { tracking: cleaned, emision: defaultEmision };
  }

  function resolveFuseApi(params) {
    const fromParam = (params.get('fuseApi') || '').trim().replace(/\/+$/, '');
    if (fromParam && ALLOWED_FUSE_ORIGINS.has(fromParam)) {
      return fromParam;
    }
    try {
      if (document.referrer) {
        const refOrigin = new URL(document.referrer).origin;
        if (ALLOWED_FUSE_ORIGINS.has(refOrigin)) {
          return refOrigin;
        }
      }
    } catch {
      /* ignore invalid referrer */
    }
    return undefined;
  }

  function showSyncedBadge() {
    if (!document.body || document.getElementById(BADGE_ID)) return;

    const badge = document.createElement('div');
    badge.id = BADGE_ID;
    badge.setAttribute('role', 'status');
    badge.style.cssText = [
      'position:fixed',
      'right:16px',
      'bottom:16px',
      'z-index:2147483647',
      'display:inline-flex',
      'align-items:center',
      'gap:10px',
      'padding:10px 14px',
      'border-radius:10px',
      'background:#0f172a',
      'color:#f8fafc',
      'border:1px solid rgba(52,211,153,0.45)',
      'box-shadow:0 10px 25px rgba(15,23,42,0.28)',
      'font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif',
      'font-size:12px',
      'font-weight:500',
      'line-height:1.3',
    ].join(';');

    const dot = document.createElement('span');
    dot.style.cssText =
      'width:8px;height:8px;border-radius:9999px;background:#34d399;flex:0 0 auto;';

    const text = document.createElement('span');
    text.textContent = 'Tracking sincronizado con FUSE Control';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Cerrar');
    closeBtn.textContent = '×';
    closeBtn.style.cssText = [
      'background:transparent',
      'border:none',
      'color:#94a3b8',
      'cursor:pointer',
      'font-size:16px',
      'line-height:1',
      'padding:0 2px',
      'margin-left:2px',
    ].join(';');
    closeBtn.addEventListener('click', () => {
      badge.remove();
    });

    badge.appendChild(dot);
    badge.appendChild(text);
    badge.appendChild(closeBtn);
    document.body.appendChild(badge);
  }

  async function syncTrackingSnapshot() {
    const params = new URLSearchParams(window.location.search || '');
    const q = (params.get('q') || '').trim();
    const fuseOrder = (params.get('fuseOrder') || '').trim();
    if (!q || !fuseOrder) return;
    // R2.31 — El orderNumber real de FUSE tiene la forma #1234 (p. ej. #1744:
    // el formato con el que la app etiqueta los pedidos, Shopify `name` /
    // `#${order_number}`). Un enlace manipulado podría traer cualquier cadena
    // y, con la cookie FUSE del operador, pegar un snapshot contra un pedido
    // arbitrario: si no tiene esa forma, se ignora el enlace.
    if (!/^#\d+$/.test(fuseOrder)) return;

    const parts = parseGuideParts(q);
    if (!parts) return;

    const ajaxUrl =
      `/wp-admin/admin-ajax.php?action=olva_get_tracking` +
      `&tracking=${encodeURIComponent(parts.tracking)}` +
      `&emision=${encodeURIComponent(parts.emision)}`;

    let res;
    try {
      res = await fetch(ajaxUrl, {
        method: 'GET',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      });
    } catch {
      return;
    }

    if (!res || !res.ok) return;

    let data;
    try {
      data = await res.json();
    } catch {
      return;
    }

    if (!data || data.success !== true) return;

    const fuseApi = resolveFuseApi(params);
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'FUSE_OLVA_TRACKING_SNAPSHOT',
        orderNumber: fuseOrder,
        guideNumber: q,
        rawPayload: data,
        ...(fuseApi ? { fuseApi } : {}),
      });
      if (response && response.ok) {
        showSyncedBadge();
      }
    } catch {
      /* exit silently if extension context or FUSE session is unavailable */
    }
  }

  syncTrackingSnapshot();
})();
