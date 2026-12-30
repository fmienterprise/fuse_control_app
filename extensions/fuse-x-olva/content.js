/**
 * FUSE x Olva — Content Script on registrodeenvios.olvacourier.com.
 *
 * Responsibilities:
 *  1. Parses launch hash (#fuseOrder=...&fuseUbigeo=...&fusePkg=...&fuseDelivery=...&fuseApi=...)
 *     and persists activeOrder in chrome.storage.local across Angular SPA steps.
 *  2. Fetches full prefill data from FUSE Control via background worker (FUSE_FETCH_PREFILL).
 *  3. Renders a compact top-right HUD (#fuse-x-olva-hud) with active order details,
 *     live status, "Auto-llenar paso actual", and "Cerrar".
 *  4. Listens for GUIDE_DATA and LABEL_DATA from page-bridge.js and automatically
 *     calls FUSE_ATTACH_GUIDE (deduplicated per orderNumber + guideNumber, and
 *     re-attaching when the PDF arrives right after the guide).
 */
(function () {
  'use strict';

  if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.id) return;
  if (window.__FUSE_OLVA_CONTENT_INIT__) return;
  window.__FUSE_OLVA_CONTENT_INIT__ = true;

  const HUD_ID = 'fuse-x-olva-hud';
  const BRIDGE_SOURCE = 'FUSE_OLVA_BRIDGE';
  const STORAGE_KEYS = {
    ACTIVE_ORDER: 'fuseOlvaActiveOrder',
    LAST_CAPTURE: 'fuseOlvaLastCapture',
  };
  const DEFAULT_FUSE_API = 'https://fusecontrolapp.fuseops.app';

  const state = {
    activeOrder: null,
    prefill: null,
    statusText: 'Listo para pre-llenar',
    statusTone: 'neutral', // 'neutral' | 'ok' | 'warn' | 'error'
    captured: {
      guideNumber: null,
      costPen: null,
      presaleId: null,
      pdfBase64: null,
      filename: null,
      pickupPin: null,
      deliveryType: null,
      officeId: null,
      officeName: null,
      officeAddress: null,
    },
    lastSentKey: null,
    attaching: false,
    pendingReattach: false,
    dismissed: false,
    lastHref: window.location.href,
  };

  /* ------------------------------------------------------------------ *
   * Hash & Storage helpers
   * ------------------------------------------------------------------ */

  function parseLaunchHash() {
    const rawSearch = (window.location.search || '').replace(/^\?/, '');
    const rawHash = (window.location.hash || '').replace(/^#/, '');
    const source =
      rawSearch.indexOf('fuseOrder=') !== -1
        ? rawSearch
        : rawHash.indexOf('fuseOrder=') !== -1
          ? rawHash
          : '';
    if (!source) return null;
    const params = new URLSearchParams(source);
    const orderNumber = (params.get('fuseOrder') || '').trim();
    if (!orderNumber) return null;

    const rawPin = (params.get('fusePin') || '').trim();
    const pickupPin = /^\d{4}$/.test(rawPin) ? rawPin : null;
    const rawDelivery = (params.get('fuseDelivery') || '').trim().toUpperCase();

    return {
      orderNumber,
      ubigeo: (params.get('fuseUbigeo') || '').trim() || null,
      pkg: (params.get('fusePkg') || '').trim() || null,
      delivery: rawDelivery === 'O' || rawDelivery === 'D' ? rawDelivery : rawDelivery || null,
      officeId: (params.get('fuseOfficeId') || '').trim() || null,
      pickupPin,
      whoPays: (params.get('fuseWhoPays') || '').trim().toUpperCase() === 'DESTINATION' ? 'DESTINATION' : 'ONLINE',
      fuseApi: (params.get('fuseApi') || '').trim().replace(/\/+$/, '') || DEFAULT_FUSE_API,
      updatedAt: new Date().toISOString(),
    };
  }

  async function saveActiveOrder(order) {
    try {
      await chrome.storage.local.set({ [STORAGE_KEYS.ACTIVE_ORDER]: order });
    } catch {
      /* best effort */
    }
  }

  async function loadStoredState() {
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

  /* ------------------------------------------------------------------ *
   * Prefill normalization (resilient to flat or nested API shapes)
   * ------------------------------------------------------------------ */

  function getNormalizedData() {
    const order = state.activeOrder || {};
    const p = state.prefill || (order && order.prefill) || {};
    const sender = p.sender || {};
    const receiver = p.receiver || p.recipient || p.customer || {};
    const dest = p.destination || p.shipping || {};
    const pkg = p.package || p.parcel || {};

    const fullName =
      receiver.fullName ||
      [receiver.firstNames || receiver.firstName, receiver.lastName || receiver.lastNames]
        .filter(Boolean)
        .join(' ') ||
      p.receiverName ||
      p.customerName ||
      '';

    const splitName = splitFullName(
      receiver.firstNames || receiver.firstName,
      receiver.lastName || receiver.lastNames,
      fullName,
    );

    const explicitOrderDelivery =
      order.delivery && (String(order.delivery).trim().toUpperCase() === 'O' || String(order.delivery).trim().toUpperCase() === 'D')
        ? String(order.delivery).trim().toUpperCase()
        : '';
    const destDelivery = String(dest.deliveryType || p.deliveryType || '').trim().toUpperCase();
    const deliveryType =
      explicitOrderDelivery ||
      (destDelivery === 'O' || destDelivery === 'D' ? destDelivery : 'D');

    return {
      orderNumber: order.orderNumber || p.orderNumber || '',
      senderRuc: sender.documentNumber || sender.ruc || p.senderRuc || '20611213388',
      senderName: sender.name || sender.businessName || 'FUSE',
      senderPhone: sender.phone || p.senderPhone || '',
      senderEmail: sender.email || p.senderEmail || '',
      originName: (p.origin && (p.origin.headquarterName || p.origin.name)) || 'SEDE LIMA',
      receiverDni: receiver.documentNumber || receiver.dni || p.receiverDni || p.customerDni || '',
      receiverDocType: receiver.documentType || 'DNI',
      receiverFullName: fullName,
      receiverFirstNames: splitName.firstNames,
      receiverLastName: splitName.lastName,
      receiverPhone: receiver.phone || p.receiverPhone || p.customerPhone || '',
      receiverEmail: receiver.email || p.receiverEmail || '',
      district: dest.district || dest.ubigeoName || p.district || order.ubigeo || '',
      ubigeo: dest.ubigeo || p.ubigeo || order.ubigeo || '',
      address: dest.street || dest.address || p.address || '',
      reference: dest.reference || p.reference || '',
      officeId: String(dest.officeId || order.officeId || '').trim(),
      officeName: String(dest.officeName || order.officeName || '').trim(),
      officeAddress: String(dest.officeAddress || order.officeAddress || '').trim(),
      deliveryType,
      packageLabel: pkg.sizeLabel || pkg.size || pkg.code || p.packageSize || order.pkg || 'Sobre',
      weightKg: pkg.weightKg || pkg.weight || p.weightKg || 0.5,
      declaredValue: pkg.declaredValue || p.declaredValue || p.totalAmount || '',
    };
  }

  function splitFullName(first, last, full) {
    if (first && last) {
      return { firstNames: String(first).trim(), lastName: String(last).trim() };
    }
    const clean = String(full || '').trim().replace(/\s+/g, ' ');
    if (!clean) return { firstNames: '', lastName: '' };
    const parts = clean.split(' ');
    if (parts.length === 1) return { firstNames: parts[0], lastName: '' };
    if (parts.length === 2) return { firstNames: parts[0], lastName: parts[1] };
    return {
      firstNames: parts.slice(0, parts.length - 2).join(' '),
      lastName: parts.slice(parts.length - 2).join(' '),
    };
  }

  /* ------------------------------------------------------------------ *
   * HUD rendering
   * ------------------------------------------------------------------ */

  function setStatus(text, tone) {
    state.statusText = text;
    state.statusTone = tone || 'neutral';
    renderHud();
  }

  function ensureHudElement() {
    let el = document.getElementById(HUD_ID);
    if (el) return el;

    el = document.createElement('aside');
    el.id = HUD_ID;
    el.setAttribute('aria-label', 'FUSE x Olva asistente de envío');
    Object.assign(el.style, {
      position: 'fixed',
      top: '14px',
      right: '14px',
      zIndex: '2147483000',
      width: '328px',
      maxWidth: 'calc(100vw - 28px)',
      borderRadius: '12px',
      background: '#ffffff',
      color: '#111827',
      border: '1px solid #d1d5db',
      boxShadow: '0 12px 32px rgba(7, 44, 44, 0.22)',
      fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif',
      fontSize: '12.5px',
      lineHeight: '1.4',
      overflow: 'hidden',
    });

    (document.body || document.documentElement).appendChild(el);
    return el;
  }

  function toneStyle(tone) {
    if (tone === 'ok') return { bg: '#ecfdf5', fg: '#065f46', border: '#a7f3d0' };
    if (tone === 'warn') return { bg: '#fffbeb', fg: '#92400e', border: '#fde68a' };
    if (tone === 'error') return { bg: '#fef2f2', fg: '#991b1b', border: '#fecaca' };
    return { bg: '#f3f4f6', fg: '#1f2937', border: '#e5e7eb' };
  }

  function renderHud() {
    if (state.dismissed || !state.activeOrder || !state.activeOrder.orderNumber) {
      const existing = document.getElementById(HUD_ID);
      if (existing) existing.remove();
      return;
    }

    const hud = ensureHudElement();
    const info = getNormalizedData();
    const badge = toneStyle(state.statusTone);
    const effectiveDeliveryType =
      state.captured.deliveryType === 'O' || info.deliveryType === 'O' ? 'O' : info.deliveryType;
    const resolvedOfficeName = info.officeName || state.captured.officeName || '';
    const deliveryText =
      effectiveDeliveryType === 'O'
        ? resolvedOfficeName
          ? `Tienda/Agente · ${resolvedOfficeName}`
          : 'Tienda/Agente'
        : 'Domicilio';
    const receiverLine = [info.receiverFullName || 'Destinatario pendiente', info.receiverDni ? `DNI ${info.receiverDni}` : '']
      .filter(Boolean)
      .join(' · ');
    const destLine =
      effectiveDeliveryType === 'O'
        ? [info.district, resolvedOfficeName || info.officeAddress || info.address].filter(Boolean).join(' — ') ||
          'Agencia Olva pendiente'
        : [info.district, info.address].filter(Boolean).join(' — ') || 'Destino pendiente';

    hud.innerHTML = '';

    // Header
    const header = document.createElement('div');
    Object.assign(header.style, {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: '10px 12px',
      background: '#072C2C',
      color: '#ffffff',
    });

    const titleWrap = document.createElement('div');
    Object.assign(titleWrap.style, { display: 'flex', alignItems: 'center', gap: '8px' });

    const title = document.createElement('strong');
    title.textContent = 'FUSE × Olva';
    title.style.fontSize = '13px';

    const orderPill = document.createElement('span');
    orderPill.textContent = `#${String(info.orderNumber || '').replace(/^#+/, '')}`;
    Object.assign(orderPill.style, {
      background: 'rgba(255,255,255,0.16)',
      color: '#ffffff',
      padding: '2px 7px',
      borderRadius: '999px',
      fontSize: '11.5px',
      fontWeight: '700',
    });

    titleWrap.appendChild(title);
    titleWrap.appendChild(orderPill);
    header.appendChild(titleWrap);

    const closeX = document.createElement('button');
    closeX.type = 'button';
    closeX.textContent = '×';
    closeX.title = 'Cerrar';
    closeX.setAttribute('aria-label', 'Cerrar panel FUSE x Olva');
    Object.assign(closeX.style, {
      border: '0',
      background: 'transparent',
      color: 'rgba(255,255,255,0.85)',
      fontSize: '18px',
      lineHeight: '1',
      cursor: 'pointer',
      padding: '0 4px',
    });
    closeX.addEventListener('click', () => {
      state.dismissed = true;
      hud.remove();
    });
    header.appendChild(closeX);

    // Body
    const body = document.createElement('div');
    Object.assign(body.style, { padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '7px' });

    const makeRow = (label, value) => {
      const row = document.createElement('div');
      const lbl = document.createElement('span');
      lbl.textContent = `${label}: `;
      Object.assign(lbl.style, { fontWeight: '600', color: '#4b5563' });
      const val = document.createElement('span');
      val.textContent = value;
      val.style.color = '#111827';
      row.appendChild(lbl);
      row.appendChild(val);
      return row;
    };

    body.appendChild(makeRow('Destinatario', receiverLine));
    body.appendChild(makeRow('Destino', destLine));
    body.appendChild(makeRow('Paquete', `${info.packageLabel} · ${deliveryText}`));

    if (state.captured.pickupPin) {
      const pinBadge = document.createElement('div');
      pinBadge.textContent = `Clave: ${state.captured.pickupPin}`;
      Object.assign(pinBadge.style, {
        display: 'inline-flex',
        alignItems: 'center',
        alignSelf: 'flex-start',
        padding: '3px 8px',
        borderRadius: '999px',
        background: '#eef2ff',
        color: '#3730a3',
        border: '1px solid #c7d2fe',
        fontWeight: '700',
        fontSize: '12px',
        letterSpacing: '0.04em',
      });
      body.appendChild(pinBadge);
    }

    // Status box
    const statusBox = document.createElement('div');
    statusBox.textContent = state.statusText;
    Object.assign(statusBox.style, {
      padding: '7px 9px',
      borderRadius: '8px',
      background: badge.bg,
      color: badge.fg,
      border: `1px solid ${badge.border}`,
      fontWeight: '600',
      fontSize: '12px',
    });
    body.appendChild(statusBox);

    hud.appendChild(header);
    hud.appendChild(body);
  }

  /* ------------------------------------------------------------------ *
   * Angular / PrimeNG input filling helpers
   * ------------------------------------------------------------------ */

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function setNativeValue(el, value) {
    if (!el || value === undefined || value === null || value === '') return false;
    const strVal = String(value);
    const proto =
      el.tagName === 'TEXTAREA'
        ? HTMLTextAreaElement.prototype
        : el.tagName === 'SELECT'
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    if (descriptor && typeof descriptor.set === 'function') {
      descriptor.set.call(el, strVal);
    } else {
      el.value = strVal;
    }
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true, composed: true }));
    return true;
  }

  function getFieldDescriptor(el) {
    const parts = [
      el.getAttribute('formcontrolname'),
      el.getAttribute('name'),
      el.getAttribute('id'),
      el.getAttribute('placeholder'),
      el.getAttribute('aria-label'),
    ];
    if (el.id) {
      const label = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (label) parts.push(label.textContent);
    }
    const parentLabel = el.closest('label');
    if (parentLabel) parts.push(parentLabel.textContent);
    const formGroup = el.closest('.p-field, .form-group, .field, .p-float-label');
    if (formGroup) {
      const lbl = formGroup.querySelector('label');
      if (lbl) parts.push(lbl.textContent);
    }
    return parts.filter(Boolean).join(' ').toLowerCase();
  }

  function fillMatchingInput(inputs, patterns, value) {
    if (!value) return false;
    for (const el of inputs) {
      if (el.disabled || el.readOnly) continue;
      const desc = getFieldDescriptor(el);
      if (patterns.some((re) => re.test(desc))) {
        return setNativeValue(el, value);
      }
    }
    return false;
  }

  function clickMatchingOption(textPatterns) {
    const candidates = Array.from(
      document.querySelectorAll('button, label, .p-radiobutton-label, .p-selectbutton .p-button, [role="radio"], [role="option"]'),
    ).filter(isVisible);

    for (const el of candidates) {
      const text = (el.textContent || '').trim().toLowerCase();
      if (!text) continue;
      if (textPatterns.some((re) => re.test(text))) {
        el.click();
        return true;
      }
    }
    return false;
  }

  function detectCurrentStep() {
    const path = window.location.pathname.toLowerCase();
    if (path.includes('/step/3')) return 3;
    if (path.includes('/step/2')) return 2;
    if (path.includes('/step/1') || path.includes('/shipment-record')) return 1;
    return 0;
  }

  function runAutofillForCurrentStep() {
    const step = detectCurrentStep();
    if (step === 3) {
      setStatus('Listo en Step 3 — realiza el pago en Olva', 'warn');
      return;
    }

    const info = getNormalizedData();
    const visibleInputs = Array.from(
      document.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), textarea'),
    ).filter(isVisible);

    let filledCount = 0;

    if (step === 1) {
      // Step 1: FUSE RUC + SEDE LIMA + Pago Online
      if (clickMatchingOption([/\bruc\b/])) filledCount += 1;
      if (fillMatchingInput(visibleInputs, [/ruc/, /documento/, /documentnumber/, /nro.*doc/], info.senderRuc)) {
        filledCount += 1;
      }
      if (fillMatchingInput(visibleInputs, [/tel[eé]fono/, /celular/, /phone/], info.senderPhone)) {
        filledCount += 1;
      }
      if (fillMatchingInput(visibleInputs, [/correo/, /email/], info.senderEmail)) {
        filledCount += 1;
      }
      if (clickMatchingOption([/sede\s*lima/])) filledCount += 1;
      if (clickMatchingOption([/pago\s*online/, /pagar\s*online/, /en\s*l[ií]nea/])) filledCount += 1;

      setStatus(
        filledCount > 0
          ? `Step 1 completado (${filledCount} campos aplicados)`
          : 'Step 1: revisa que los campos estén visibles e inténtalo de nuevo',
        filledCount > 0 ? 'ok' : 'warn',
      );
      return;
    }

    if (step === 2) {
      // Step 2: Destinatario, destino y paquete
      if (clickMatchingOption([new RegExp(`\\b${info.receiverDocType.toLowerCase()}\\b`)])) filledCount += 1;
      if (fillMatchingInput(visibleInputs, [/dni/, /documento/, /documentnumber/, /nro.*doc/], info.receiverDni)) {
        filledCount += 1;
      }
      if (fillMatchingInput(visibleInputs, [/nombre/, /firstname/], info.receiverFirstNames || info.receiverFullName)) {
        filledCount += 1;
      }
      if (fillMatchingInput(visibleInputs, [/apellido/, /lastname/], info.receiverLastName)) {
        filledCount += 1;
      }
      if (fillMatchingInput(visibleInputs, [/tel[eé]fono/, /celular/, /phone/], info.receiverPhone)) {
        filledCount += 1;
      }
      if (fillMatchingInput(visibleInputs, [/distrito/, /ubigeo/, /destino/], info.district)) {
        filledCount += 1;
      }
      if (fillMatchingInput(visibleInputs, [/direcci[oó]n/, /street/, /calle/], info.address)) {
        filledCount += 1;
      }
      if (fillMatchingInput(visibleInputs, [/referencia/, /reference/], info.reference)) {
        filledCount += 1;
      }
      if (fillMatchingInput(visibleInputs, [/peso/, /weight/], info.weightKg)) {
        filledCount += 1;
      }
      if (fillMatchingInput(visibleInputs, [/valor/, /declared/], info.declaredValue)) {
        filledCount += 1;
      }
      if (info.deliveryType === 'O') {
        if (clickMatchingOption([/tienda/, /agente/, /oficina/])) filledCount += 1;
      } else {
        if (clickMatchingOption([/domicilio/])) filledCount += 1;
      }
      if (info.packageLabel) {
        const pkgEscaped = info.packageLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').toLowerCase();
        if (clickMatchingOption([new RegExp(`\\b${pkgEscaped}\\b`)])) filledCount += 1;
      }

      setStatus(
        filledCount > 0
          ? `Step 2 completado (${filledCount} campos aplicados)`
          : 'Step 2: abre la sección correspondiente y pulsa Auto-llenar',
        filledCount > 0 ? 'ok' : 'warn',
      );
      return;
    }

    setStatus('Navega a Step 1 o Step 2 para auto-llenar', 'neutral');
  }

  /* ------------------------------------------------------------------ *
   * Post-payment guide & label capture
   * ------------------------------------------------------------------ */

  async function maybeAttachCapturedGuide() {
    const order = state.activeOrder;
    const cap = state.captured;
    if (!order || !order.orderNumber || !cap.guideNumber) return;

    const info = getNormalizedData();
    const deliveryType = cap.deliveryType || info.deliveryType || undefined;
    const officeId = cap.officeId || (deliveryType === 'O' ? info.officeId : '') || undefined;
    const officeName = cap.officeName || (deliveryType === 'O' ? info.officeName : '') || undefined;
    const officeAddress = cap.officeAddress || (deliveryType === 'O' ? info.officeAddress : '') || undefined;
    const pickupPin = cap.pickupPin || undefined;

    const hasPdf = Boolean(cap.pdfBase64);
    const dedupeKey = [
      order.orderNumber,
      cap.guideNumber,
      hasPdf ? 'pdf' : 'nopdf',
      pickupPin || 'nopin',
      deliveryType || '',
      officeId || '',
      officeName || '',
    ].join('|');
    if (state.lastSentKey === dedupeKey) return;
    if (state.attaching) {
      state.pendingReattach = true;
      return;
    }

    state.attaching = true;
    setStatus(
      hasPdf
        ? `Guardando guía ${cap.guideNumber} + PDF en FUSE Control…`
        : `Guardando guía ${cap.guideNumber} en FUSE Control…`,
      'warn',
    );

    try {
      const res = await chrome.runtime.sendMessage({
        type: 'FUSE_ATTACH_GUIDE',
        fuseApi: order.fuseApi || DEFAULT_FUSE_API,
        orderNumber: order.orderNumber,
        guideNumber: cap.guideNumber,
        costPen: cap.costPen,
        pdfBase64: cap.pdfBase64 || undefined,
        filename: cap.filename || undefined,
        presaleId: cap.presaleId || undefined,
        // Destinatario real del carrito Olva: FUSE lo valida contra el pedido
        // activo para no pegar el rótulo en el pedido equivocado.
        receiverPhone: (cap.receiver && cap.receiver.phone) || undefined,
        receiverDocument: (cap.receiver && cap.receiver.document) || undefined,
        receiverName: (cap.receiver && cap.receiver.name) || undefined,
        pickupPin: pickupPin || undefined,
        deliveryType: deliveryType || undefined,
        officeId: officeId || undefined,
        officeName: officeName || undefined,
        officeAddress: officeAddress || undefined,
      });

      if (res && res.ok) {
        state.lastSentKey = dedupeKey;
        if (hasPdf) {
          setStatus(
            `✓ Guía ${cap.guideNumber} y rótulo guardados en FUSE Control. Cerrando ventana…`,
            'ok',
          );
          if (!state.closingTab) {
            state.closingTab = true;
            setTimeout(() => {
              chrome.runtime.sendMessage({ type: 'FUSE_CLOSE_TAB' }).catch(() => {
                window.close();
              });
            }, 2200);
          }
        } else {
          setStatus(
            `✓ Guía ${cap.guideNumber} guardada — esperando rótulo PDF…`,
            'ok',
          );
        }
      } else {
        setStatus(
          (res && res.error) || 'No se pudo guardar la guía en FUSE Control. Usa el popup para reintentar.',
          'error',
        );
      }
    } catch {
      setStatus('No se pudo comunicar con la extensión para guardar la guía.', 'error');
    } finally {
      state.attaching = false;
      if (state.pendingReattach) {
        state.pendingReattach = false;
        maybeAttachCapturedGuide();
      }
    }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    // R2.27 — solo la página del portal Olva puede hablar con el puente:
    // sin este check, cualquier script del portal podía forjar un mensaje
    // FUSE_OLVA_BRIDGE (GUIDE_DATA/PIN_DATA/…) y hacer adjuntar una guía/PDF
    // arbitraria a un pedido.
    if (event.origin !== 'https://registrodeenvios.olvacourier.com') return;
    const msg = event.data;
    if (!msg || msg.source !== BRIDGE_SOURCE || !msg.payload) return;

    if (msg.type === 'PIN_DATA') {
      const p = msg.payload;
      const rawPin = String((p && (p.pickupPin || p.pin)) || '').trim();
      if (/^\d{4}$/.test(rawPin) && state.captured.pickupPin !== rawPin) {
        state.captured.pickupPin = rawPin;
        renderHud();
        if (state.captured.guideNumber) {
          maybeAttachCapturedGuide();
        }
      }
      return;
    }

    if (msg.type === 'OFFICE_DATA') {
      const p = msg.payload;
      let changed = false;
      const dt = String(p.deliveryType || '').trim().toUpperCase();
      if ((dt === 'O' || dt === 'D') && state.captured.deliveryType !== dt) {
        state.captured.deliveryType = dt;
        changed = true;
      }
      const oId = String(p.officeId || p.office_id || '').trim();
      if (oId && state.captured.officeId !== oId) {
        state.captured.officeId = oId;
        changed = true;
      }
      const oName = String(p.officeName || p.office_name || '').trim();
      if (oName && state.captured.officeName !== oName) {
        state.captured.officeName = oName;
        changed = true;
      }
      const oAddr = String(p.officeAddress || p.office_address || '').trim();
      if (oAddr && state.captured.officeAddress !== oAddr) {
        state.captured.officeAddress = oAddr;
        changed = true;
      }
      if (changed) {
        renderHud();
        if (state.captured.guideNumber) {
          maybeAttachCapturedGuide();
        }
      }
      return;
    }

    if (msg.type === 'GUIDE_DATA') {
      const p = msg.payload;
      if (p.receiver && (p.receiver.document || p.receiver.phone)) {
        state.captured.receiver = p.receiver;
      }
      const rawPin = String(p.pickupPin || p.pin || '').trim();
      if (/^\d{4}$/.test(rawPin)) {
        state.captured.pickupPin = rawPin;
      }
      const officeObj = p.office && typeof p.office === 'object' ? p.office : null;
      const dt = String(p.deliveryType || (officeObj && officeObj.deliveryType) || '').trim().toUpperCase();
      if (dt === 'O' || dt === 'D') state.captured.deliveryType = dt;
      const oId = String(p.officeId || (officeObj && (officeObj.officeId || officeObj.office_id)) || '').trim();
      if (oId) state.captured.officeId = oId;
      const oName = String(p.officeName || (officeObj && (officeObj.officeName || officeObj.office_name)) || '').trim();
      if (oName) state.captured.officeName = oName;
      const oAddr = String(p.officeAddress || (officeObj && (officeObj.officeAddress || officeObj.office_address)) || '').trim();
      if (oAddr) state.captured.officeAddress = oAddr;

      if (p.guideNumber) {
        state.captured.guideNumber = String(p.guideNumber).trim();
        if (p.costPen !== null && p.costPen !== undefined) state.captured.costPen = p.costPen;
        if (p.presaleId) state.captured.presaleId = String(p.presaleId);
        renderHud();
        maybeAttachCapturedGuide();
      }
      return;
    }

    if (msg.type === 'RECEIVER_DATA') {
      const p = msg.payload;
      if (p && (p.document || p.phone)) {
        state.captured.receiver = { document: p.document || '', phone: p.phone || '', name: p.name || '' };
      }
      return;
    }

    if (msg.type === 'LABEL_DATA') {
      const p = msg.payload;
      if (p.pdf_base64) {
        state.captured.pdfBase64 = String(p.pdf_base64);
        state.captured.filename = p.filename ? String(p.filename) : 'rotulo-olva.pdf';
        // If guideNumber arrived earlier, re-attach now with the PDF included!
        if (state.captured.guideNumber) {
          maybeAttachCapturedGuide();
        }
      }
    }
  });

  /* ------------------------------------------------------------------ *
   * Route watcher & initialization
   * ------------------------------------------------------------------ */

  function onRouteChange() {
    const step = detectCurrentStep();
    if (step === 3 && !state.captured.guideNumber) {
      setStatus('Listo en Step 3 — realiza el pago en Olva', 'warn');
    }
  }

  function startRouteWatcher() {
    window.addEventListener('popstate', onRouteChange);
    window.addEventListener('hashchange', () => {
      const fromHash = parseLaunchHash();
      if (fromHash) {
        bootstrapFromOrder(fromHash, true);
      } else {
        onRouteChange();
      }
    });

    setInterval(() => {
      if (window.location.href !== state.lastHref) {
        state.lastHref = window.location.href;
        onRouteChange();
      }
    }, 800);
  }

  async function bootstrapFromOrder(order, fetchFreshPrefill) {
    state.dismissed = false;
    state.activeOrder = order;
    state.prefill = order.prefill || null;
    await saveActiveOrder(order);

    const step = detectCurrentStep();
    if (step === 3) {
      setStatus('Listo en Step 3 — realiza el pago en Olva', 'warn');
    } else {
      setStatus(fetchFreshPrefill ? 'Cargando datos desde FUSE Control…' : 'Listo para pre-llenar', 'neutral');
    }

    if (fetchFreshPrefill) {
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'FUSE_FETCH_PREFILL',
          fuseApi: order.fuseApi || DEFAULT_FUSE_API,
          orderNumber: order.orderNumber,
        });
        if (res && res.ok && res.data) {
          state.prefill = res.data;
          state.activeOrder = { ...order, prefill: res.data, updatedAt: new Date().toISOString() };
          await saveActiveOrder(state.activeOrder);

          if (detectCurrentStep() !== 3) {
            setStatus('Preparando carrito en Olva (SEDE LIMA)…', 'neutral');
            const whoPays = order.whoPays === 'DESTINATION' ? 'DESTINATION' : 'ONLINE';
            const deliveryType = String(order.delivery || res.data?.destination?.deliveryType || 'D').trim().toUpperCase();
            const officeId = String(order.officeId || res.data?.destination?.officeId || '').trim();
            const pickupPin = String(order.pickupPin || res.data?.pickupPin || '').trim();
            const prep = await chrome.runtime.sendMessage({
              type: 'FUSE_PREPARE_OLVA_CART',
              prefill: res.data,
              ubigeoCode: order.ubigeo || '',
              pkg: order.pkg || 'xs',
              deliveryType,
              officeId,
              pickupPin,
              whoPays,
            });
            if (prep && prep.ok && prep.cartId) {
              state.activeOrder = {
                ...state.activeOrder,
                delivery: prep.deliveryType || deliveryType,
                officeId: prep.officeId || officeId || state.activeOrder.officeId || null,
                officeName: prep.officeName || state.activeOrder.officeName || null,
                officeAddress: prep.officeAddress || state.activeOrder.officeAddress || null,
                pickupPin: prep.pinApplied && prep.pickupPin ? prep.pickupPin : state.activeOrder.pickupPin || null,
                pinApplied: Boolean(prep.pinApplied),
                updatedAt: new Date().toISOString(),
              };
              await saveActiveOrder(state.activeOrder);
              try {
                const cartObj = {
                  cardId: prep.cartId,
                  currentStep: 3,
                  maxReachedStep: 3,
                  header: {
                    person: prep.cartData?.person || null,
                    origin: prep.cartData?.origin || null,
                    whoPay: whoPays,
                    whoPayDetail:
                      whoPays === 'DESTINATION'
                        ? { code: 'DESTINATION', title: 'Pago en destino' }
                        : { code: 'ONLINE', title: 'Pago online' },
                    shipmentModality: 'package',
                  },
                  items: Array.isArray(prep.cartData?.items) ? prep.cartData.items : [],
                  pricing: prep.cartData?.pricing || null,
                };
                sessionStorage.setItem('shipmentRecordAccessGranted', 'true');
                // R2.30 — Decisión: el access token SÍ debe cruzar al origen del
                // portal. El consumidor es el propio SPA de Olva: lee
                // sessionStorage.token (las mismas claves que escribe su login)
                // para llamar a su API durante el carrito y el step 3, y no hay
                // forma de dárselo por otro lado: el service worker no tiene DOM,
                // page-bridge corre en MAIN world sin chrome.runtime y este
                // content script (mundo aislado) es el único puente — además el
                // client_secret para mintar el token vive en el worker (R2.28).
                // Ventana de exposición reducida: solo el access token de corta
                // vida (sin refresh_token, que jamás sale del worker), solo si el
                // carrito se preparó y solo en el tick previo a navegar a step 3;
                // la copia muere al cerrar la pestaña y la extensión no guarda el
                // token en chrome.storage.
                sessionStorage.setItem('token', prep.token);
                sessionStorage.setItem('cart', JSON.stringify(cartObj));
              } catch (storageErr) {
                console.warn('[FUSE x Olva] sessionStorage hydration warning:', storageErr);
              }
              setStatus(
                prep.amountPen
                  ? `✓ Carrito listo (S/ ${prep.amountPen.toFixed(2)}) — abriendo Step 3…`
                  : '✓ Carrito listo — abriendo Step 3…',
                'ok',
              );
              window.location.replace('/shipment-record/step/3');
              return;
            }
            setStatus(
              (prep && prep.error) || 'No se pudo preparar el carrito automático en Olva.',
              'error',
            );
          } else {
            setStatus('Listo en Step 3 — realiza el pago en Olva', 'warn');
          }
        } else if (res && res.error) {
          setStatus(res.error, 'error');
        }
      } catch {
        setStatus('No se pudo obtener el pre-llenado desde FUSE Control.', 'error');
      }
    }
  }

  async function init() {
    startRouteWatcher();

    const fromHash = parseLaunchHash();
    if (fromHash) {
      await bootstrapFromOrder(fromHash, true);
      return;
    }

    const stored = await loadStoredState();
    if (stored.activeOrder && stored.activeOrder.orderNumber) {
      if (
        stored.lastCapture &&
        stored.lastCapture.orderNumber === stored.activeOrder.orderNumber &&
        stored.lastCapture.guideNumber
      ) {
        state.captured.guideNumber = stored.lastCapture.guideNumber;
        state.captured.costPen = stored.lastCapture.costPen;
        state.captured.presaleId = stored.lastCapture.presaleId;
        state.captured.pdfBase64 = stored.lastCapture.pdfBase64 || null;
        state.captured.filename = stored.lastCapture.filename || null;
        state.captured.pickupPin = stored.lastCapture.pickupPin || null;
        state.captured.deliveryType = stored.lastCapture.deliveryType || null;
        state.captured.officeId = stored.lastCapture.officeId || null;
        state.captured.officeName = stored.lastCapture.officeName || null;
        state.captured.officeAddress = stored.lastCapture.officeAddress || null;
      }
      if (
        !state.captured.pickupPin &&
        stored.activeOrder.pinApplied &&
        stored.activeOrder.pickupPin &&
        /^\d{4}$/.test(String(stored.activeOrder.pickupPin))
      ) {
        state.captured.pickupPin = String(stored.activeOrder.pickupPin);
      }

      const needsPrefill = !stored.activeOrder.prefill;
      await bootstrapFromOrder(stored.activeOrder, needsPrefill);

      if (
        stored.lastCapture &&
        stored.lastCapture.orderNumber === stored.activeOrder.orderNumber &&
        stored.lastCapture.attached
      ) {
        setStatus(
          stored.lastCapture.hasPdf
            ? `✓ Guía ${stored.lastCapture.guideNumber} + PDF guardados en FUSE Control`
            : `✓ Guía ${stored.lastCapture.guideNumber} guardada en FUSE Control`,
          'ok',
        );
      }
    }
  }

  init();
})();
