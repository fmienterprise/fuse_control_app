/**
 * FUSE × Shalom — página de opciones: URL de FUSE (chrome.storage.sync) +
 * las 3 instrucciones de instalación copiables (sin enlaces muertos).
 */
(function () {
  'use strict';

  const hasChrome =
    typeof chrome !== 'undefined' && Boolean(chrome.runtime && chrome.runtime.id);
  if (!hasChrome) return;

  const input = document.getElementById('fuse-url');
  const saveBtn = document.getElementById('save');
  const saveStatus = document.getElementById('save-status');
  const copyBtn = document.getElementById('copy-steps');
  const copyStatus = document.getElementById('copy-status');
  const openExtBtn = document.getElementById('open-extensions');

  const STEPS = [
    'Instala la extensión FUSE × Shalom (3 pasos):',
    '1. Abre chrome://extensions en la barra de direcciones de Chrome.',
    '2. Activa el interruptor «Modo desarrollador» (arriba a la derecha).',
    '3. Pulsa «Cargar descomprimida» y elige la carpeta fuse_app_web/extensions/shalom-bridge.',
    '',
    'Uso: abre pro.shalom.pe, inicia sesión como siempre y pulsa «Compartir con FUSE».',
  ].join('\n');

  const detectBtn = document.getElementById('detect');
  const productionBtn = document.getElementById('use-production');

  /** FUSE detectado por la cookie de sesión del panel (si la hay). */
  const detectFuseUrl = async () => {
    try {
      const cookies = await chrome.cookies.getAll({});
      return FuseShalomShared.detectFuseUrlFromCookies(cookies);
    } catch {
      return '';
    }
  };

  const saveUrl = async (value) => {
    const normalized = FuseShalomShared.normalizeFuseUrl(value);
    input.value = normalized;
    await chrome.storage.sync.set({ fuseUrl: normalized });
    saveStatus.textContent = 'Guardado ✅';
    setTimeout(() => {
      saveStatus.textContent = '';
    }, 2500);
  };

  chrome.storage.sync.get('fuseUrl').then(async (data) => {
    const configured = (data && data.fuseUrl) || '';
    if (configured) {
      input.value = FuseShalomShared.normalizeFuseUrl(configured);
      return;
    }
    // Sin URL guardada: se muestra la detectada (o el default local).
    const detected = await detectFuseUrl();
    input.value = detected || FuseShalomShared.DEFAULT_FUSE_URL;
  });

  saveBtn.addEventListener('click', async () => {
    try {
      await saveUrl(input.value);
    } catch {
      saveStatus.textContent = 'No se pudo guardar. Inténtalo de nuevo.';
      saveStatus.style.color = '#b91c1c';
    }
  });

  productionBtn.addEventListener('click', async () => {
    try {
      await saveUrl('https://fusecontrolapp.fuseops.app');
    } catch {
      saveStatus.textContent = 'No se pudo guardar. Inténtalo de nuevo.';
      saveStatus.style.color = '#b91c1c';
    }
  });

  detectBtn.addEventListener('click', async () => {
    const detected = await detectFuseUrl();
    if (!detected) {
      saveStatus.textContent = 'No se detectó ninguna sesión de FUSE en este navegador.';
      saveStatus.style.color = '#b91c1c';
      return;
    }
    input.value = detected;
    saveStatus.textContent = 'Detectado: ' + detected;
    saveStatus.style.color = '';
  });

  if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(STEPS);
        if (copyStatus) copyStatus.textContent = 'Copiado ✅';
      } catch {
        if (copyStatus) {
          copyStatus.textContent = 'No se pudo copiar: selecciona el texto y usa Ctrl+C.';
          copyStatus.style.color = '#b91c1c';
        }
      }
      setTimeout(() => {
        if (copyStatus) {
          copyStatus.textContent = '';
          copyStatus.style.color = '';
        }
      }, 2500);
    });
  }

  if (openExtBtn) {
    openExtBtn.addEventListener('click', () => {
      if (chrome.tabs && chrome.tabs.create) chrome.tabs.create({ url: 'chrome://extensions' });
    });
  }
})();
