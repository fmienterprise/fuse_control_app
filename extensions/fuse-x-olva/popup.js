/**
 * FUSE x Olva — Popup script.
 *
 * Displays active FUSE order context, last captured Olva guide/PDF status,
 * and exposes "Re-enviar guía a FUSE Control" + "Limpiar pedido activo".
 */
(function () {
  'use strict';

  const hasChrome =
    typeof chrome !== 'undefined' && Boolean(chrome.runtime && chrome.runtime.id);

  const badgeEl = document.getElementById('order-badge');
  const orderDetailsEl = document.getElementById('order-details');
  const captureDetailsEl = document.getElementById('capture-details');
  const statusEl = document.getElementById('status');
  const retryBtn = document.getElementById('retry-attach');
  const clearBtn = document.getElementById('clear-active');
  const updatedAtEl = document.getElementById('updated-at');

  function formatTime(iso) {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleTimeString('es-PE', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    } catch {
      return '';
    }
  }

  function setStatus(text, tone) {
    statusEl.textContent = text;
    statusEl.className = tone || '';
  }

  function makeRow(key, value) {
    const row = document.createElement('div');
    row.className = 'row';
    const k = document.createElement('span');
    k.className = 'k';
    k.textContent = key;
    const v = document.createElement('span');
    v.className = 'v';
    v.textContent = value;
    row.appendChild(k);
    row.appendChild(v);
    return row;
  }

  function renderState(activeOrder, lastCapture) {
    // Active order section
    orderDetailsEl.innerHTML = '';
    if (activeOrder && activeOrder.orderNumber) {
      badgeEl.textContent = `#${activeOrder.orderNumber}`;
      const p = activeOrder.prefill || {};
      const receiver = p.receiver || p.recipient || p.customer || {};
      const dest = p.destination || p.shipping || {};
      const receiverName =
        receiver.fullName ||
        [receiver.firstNames || receiver.firstName, receiver.lastName || receiver.lastNames]
          .filter(Boolean)
          .join(' ') ||
        p.receiverName ||
        '—';
      const dni = receiver.documentNumber || receiver.dni || p.receiverDni || '—';
      const district = dest.district || dest.ubigeoName || p.district || activeOrder.ubigeo || '—';

      orderDetailsEl.appendChild(makeRow('Pedido', `#${activeOrder.orderNumber}`));
      orderDetailsEl.appendChild(makeRow('Destinatario', receiverName));
      orderDetailsEl.appendChild(makeRow('DNI', dni));
      orderDetailsEl.appendChild(makeRow('Destino', district));
      if (activeOrder.pkg) {
        orderDetailsEl.appendChild(makeRow('Paquete', activeOrder.pkg));
      }
    } else {
      badgeEl.textContent = 'Sin pedido';
      const p = document.createElement('p');
      p.className = 'empty';
      p.textContent = 'Abre un pedido desde FUSE Control con «Abrir en Olva (SEDE LIMA)».';
      orderDetailsEl.appendChild(p);
    }

    // Capture section
    captureDetailsEl.innerHTML = '';
    if (lastCapture && lastCapture.guideNumber) {
      captureDetailsEl.appendChild(makeRow('Pedido', `#${lastCapture.orderNumber || '—'}`));
      captureDetailsEl.appendChild(makeRow('Guía / Remito', lastCapture.guideNumber));
      if (lastCapture.costPen !== null && lastCapture.costPen !== undefined) {
        captureDetailsEl.appendChild(makeRow('Costo', `S/ ${Number(lastCapture.costPen).toFixed(2)}`));
      }
      captureDetailsEl.appendChild(
        makeRow('Rótulo PDF', lastCapture.hasPdf ? `Capturado (${lastCapture.filename || 'PDF'})` : 'Pendiente'),
      );
      captureDetailsEl.appendChild(
        makeRow('FUSE Control', lastCapture.attached ? 'Guardado ✓' : 'Pendiente / Error'),
      );

      retryBtn.disabled = false;

      if (lastCapture.attached) {
        setStatus(
          lastCapture.hasPdf
            ? `✓ Guía ${lastCapture.guideNumber} + PDF guardados en FUSE Control`
            : `✓ Guía ${lastCapture.guideNumber} guardada en FUSE Control`,
          'ok',
        );
      } else if (lastCapture.attachError) {
        setStatus(lastCapture.attachError, 'error');
      } else {
        setStatus('Guía capturada — pendiente de envío a FUSE Control', 'warn');
      }

      const ts = formatTime(lastCapture.updatedAt);
      updatedAtEl.textContent = ts ? `Última actualización: ${ts}` : '';
    } else {
      const p = document.createElement('p');
      p.className = 'empty';
      p.textContent = 'Aún no se ha capturado ninguna guía post-pago.';
      captureDetailsEl.appendChild(p);
      retryBtn.disabled = true;

      if (activeOrder && activeOrder.orderNumber) {
        setStatus('Pedido activo listo en Olva', '');
        const ts = formatTime(activeOrder.updatedAt);
        updatedAtEl.textContent = ts ? `Actualizado: ${ts}` : '';
      } else {
        setStatus('Sin pedido activo', '');
        updatedAtEl.textContent = '';
      }
    }
  }

  async function refresh() {
    if (!hasChrome) return;
    try {
      const res = await chrome.runtime.sendMessage({ type: 'FUSE_GET_STATE' });
      if (res && res.ok) {
        renderState(res.activeOrder, res.lastCapture);
      }
    } catch {
      setStatus('No se pudo leer el estado de la extensión.', 'error');
    }
  }

  if (!hasChrome) return;

  retryBtn.addEventListener('click', async () => {
    retryBtn.disabled = true;
    setStatus('Re-enviando guía a FUSE Control…', 'warn');
    try {
      const res = await chrome.runtime.sendMessage({ type: 'FUSE_RETRY_ATTACH' });
      if (res && res.ok) {
        setStatus('✓ Guía re-enviada y guardada en FUSE Control', 'ok');
      } else {
        setStatus((res && res.error) || 'No se pudo re-enviar la guía.', 'error');
      }
    } catch {
      setStatus('No se pudo comunicar con el service worker.', 'error');
    } finally {
      await refresh();
    }
  });

  clearBtn.addEventListener('click', async () => {
    clearBtn.disabled = true;
    try {
      await chrome.runtime.sendMessage({ type: 'FUSE_CLEAR_ACTIVE' });
      renderState(null, null);
      setStatus('Pedido activo limpiado', '');
    } catch {
      setStatus('No se pudo limpiar el pedido activo.', 'error');
    } finally {
      clearBtn.disabled = false;
    }
  });

  refresh();
})();
