/**
 * FUSE × Shalom — content script en pro.shalom.pe.
 *
 * Botón flotante discreto «Compartir con FUSE» (abajo a la derecha, diseño
 * neutro) que dispara el mismo flujo que el popup: la persona no necesita
 * tocar la barra de extensiones. Al pulsarlo se oculta con un check ✓; si
 * falla, muestra el motivo honesto y vuelve a ofrecer el intento.
 *
 * Nunca lee ni imprime cookies: solo pide al service worker que las comparta.
 */
(function () {
  if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.id) return;
  if (document.getElementById('fuse-shalom-bridge')) return; // sin duplicados

  const BUTTON_ID = 'fuse-shalom-bridge';
  const IDLE_LABEL = 'Compartir con FUSE';
  const BUSY_LABEL = 'Compartiendo…';
  const OK_LABEL = '✓ Sesión compartida';
  const RESET_MS = 5000;
  const HIDE_MS = 2500;

  const btn = document.createElement('button');
  btn.id = BUTTON_ID;
  btn.type = 'button';
  btn.textContent = IDLE_LABEL;
  btn.setAttribute('aria-label', 'Compartir mi sesión de Shalom con FUSE');
  Object.assign(btn.style, {
    position: 'fixed',
    right: '18px',
    bottom: '18px',
    zIndex: '2147483000',
    padding: '9px 16px',
    borderRadius: '999px',
    border: '1px solid rgba(255,255,255,.14)',
    background: '#072C2C',
    color: '#fff',
    font: '600 12.5px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif',
    letterSpacing: '.1px',
    cursor: 'pointer',
    boxShadow: '0 6px 18px rgba(0,0,0,.22)',
    transition: 'background .18s ease, opacity .18s ease, transform .18s ease',
  });
  btn.addEventListener('mouseenter', () => {
    btn.style.transform = 'translateY(-1px)';
  });
  btn.addEventListener('mouseleave', () => {
    btn.style.transform = 'none';
  });

  let busy = false;

  const show = (label, background) => {
    btn.textContent = label;
    if (background) btn.style.background = background;
  };

  btn.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    btn.disabled = true;
    show(BUSY_LABEL);

    let result;
    try {
      result = await chrome.runtime.sendMessage({ type: 'share-session', source: 'content' });
    } catch {
      result = { ok: false, message: 'No pude hablar con la extensión. Revisa que esté activa.' };
    }

    if (result && result.ok) {
      show(OK_LABEL, '#16A34A');
      // Éxito → el botón se oculta con el check (ya no hay nada que hacer).
      setTimeout(() => btn.remove(), HIDE_MS);
      return;
    }

    // Fallo honesto: el motivo a la vista y el botón vuelve en unos segundos.
    show(result && result.message ? result.message : 'No se pudo compartir la sesión', '#B91C1C');
    setTimeout(() => {
      show(IDLE_LABEL, '#072C2C');
      btn.disabled = false;
      busy = false;
    }, RESET_MS);
  });

  (document.body || document.documentElement).appendChild(btn);
})();
