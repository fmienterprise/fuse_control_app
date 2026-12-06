/**
 * FUSE × Shalom — popup (estado + botón principal).
 *
 * Muestra el último resultado honesto («Sesión compartida ✅ 14:32» o el
 * motivo del fallo) y dispara el flujo de compartición vía el service worker.
 * Sin chrome.* (vista previa estática) el popup se queda en su estado inicial.
 */
(function () {
  'use strict';

  const hasChrome =
    typeof chrome !== 'undefined' && Boolean(chrome.runtime && chrome.runtime.id);

  const shareBtn = document.getElementById('share');
  const statusEl = document.getElementById('status');
  const lastEl = document.getElementById('last');
  const settingsBtn = document.getElementById('settings');
  const howtoBtn = document.getElementById('howto');

  const hora = (iso) => {
    try {
      return new Date(iso).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  };

  const setStatus = (text, kind) => {
    statusEl.textContent = text;
    statusEl.className = kind || '';
  };

  const renderLast = (result) => {
    if (!result || !result.at) return;
    const time = hora(result.at);
    lastEl.textContent = result.ok
      ? `Último resultado: Sesión compartida ✅ ${time}`
      : `Último resultado (${time}): ${result.message}`;
  };

  if (!hasChrome) {
    // Vista previa estática (sin APIs de Chrome): no se toca nada.
    return;
  }

  chrome.storage.local.get('lastResult').then((data) => {
    if (data && data.lastResult) renderLast(data.lastResult);
  });

  shareBtn.addEventListener('click', async () => {
    shareBtn.disabled = true;
    setStatus('Compartiendo tu sesión con FUSE…');
    try {
      const result = await chrome.runtime.sendMessage({ type: 'share-session', source: 'popup' });
      if (!result) {
        setStatus('No se pudo compartir la sesión. Inténtalo de nuevo.', 'error');
      } else if (result.ok) {
        setStatus(`Sesión compartida ✅ ${hora(result.at || new Date().toISOString())}`, 'ok');
        renderLast(result);
      } else {
        setStatus(result.message || 'No se pudo compartir la sesión.', 'error');
        renderLast(result);
      }
    } catch {
      setStatus('No se pudo hablar con la extensión. Revisa que esté activa.', 'error');
    } finally {
      shareBtn.disabled = false;
    }
  });

  if (settingsBtn) {
    settingsBtn.addEventListener('click', () => {
      if (chrome.runtime.openOptionsPage) chrome.runtime.openOptionsPage();
    });
  }

  if (howtoBtn) {
    howtoBtn.addEventListener('click', () => {
      if (chrome.tabs && chrome.tabs.create) chrome.tabs.create({ url: 'chrome://extensions' });
    });
  }
})();
