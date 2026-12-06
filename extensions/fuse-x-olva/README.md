# FUSE x Olva (Chrome / Edge / Brave MV3 Extension)

Extensión Manifest V3 que conecta **FUSE Control App** con el portal oficial de envíos de Olva Courier (`https://registrodeenvios.olvacourier.com/`) para:

1. **Pre-llenar** los pasos 1 y 2 con los datos del pedido activo (RUC FUSE + SEDE LIMA + Pago Online, destinatario, distrito, dirección y paquete).
2. **Detenerse en el Step 3** para que el operador realice el pago oficial en Olva.
3. **Capturar automáticamente** la guía (`remitos` / `guia`) y el rótulo PDF (`rotulo-*.pdf`) tras el pago y adjuntarlos al pedido en FUSE Control.
4. **Sincronizar el seguimiento pasivo** desde `https://tracking.olvacourier.com/?q=...&fuseOrder=...` hacia FUSE Control usando la sesión residencial del navegador del operador.

---

## Instalación rápida / Quick Start (Load Unpacked)

Funciona en **Google Chrome**, **Microsoft Edge** y **Brave**:

1. Abre la página de extensiones:
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
   - Brave: `brave://extensions`
2. Activa **Modo de desarrollador** (*Developer mode*) en la esquina superior derecha.
3. Haz clic en **Cargar descomprimida** (*Load unpacked*).
4. Selecciona la carpeta:
   ```text
   fuse_app_web/extensions/fuse-x-olva
   ```
5. Verifica que aparezca **FUSE x Olva v1.0.1** habilitada.

---

## Uso diario / Daily Flow

1. Inicia sesión en **FUSE Control App** (`https://fusecontrolapp.fuseops.app` o `http://localhost:3000` en desarrollo) en el mismo navegador.
2. En `/sales/view`, haz clic en **«Abrir en Olva (SEDE LIMA)»** sobre el pedido a despachar.
3. En `registrodeenvios.olvacourier.com` aparecerá el panel flotante **FUSE × Olva** en la esquina superior derecha:
   - En **Step 1** y **Step 2**, pulsa **«Auto-llenar paso actual»** para completar los campos visibles.
   - En **Step 3**, revisa el monto y completa el pago en Olva.
4. Al finalizar el pago, la extensión intercepta automáticamente la respuesta de guía y el PDF del rótulo y los guarda en FUSE Control (`✓ Guía ... + PDF guardados en FUSE Control`).
5. Si el envío a FUSE Control fallara (por ejemplo, sesión expirada), abre el icono de **FUSE x Olva** en la barra de extensiones y pulsa **«Re-enviar guía a FUSE Control»**.

---

## Estructura de archivos / Files

- `manifest.json` — Configuración Manifest V3, permisos (`storage`, `cookies`) y `host_permissions` (incluye `tracking.olvacourier.com`).
- `background.js` — Service worker que llama a `GET /api/shipping/shipments/:orderNumber/olva-prefill`, `POST /api/shipping/shipments/:orderNumber/attach-olva-guide` y `POST /api/shipping/shipments/:orderNumber/olva-tracking-snapshot` con `credentials: 'include'`.
- `page-bridge.js` — Script en `world: "MAIN"` que observa `window.fetch` de forma no invasiva hacia `service-registro-envios-prod.olvacourier.com` para detectar `GUIDE_DATA` y `LABEL_DATA`.
- `content.js` — Lee `#fuseOrder=...`, persiste el pedido activo entre pasos, renderiza el HUD flotante `#fuse-x-olva-hud`, auto-llena formularios Angular/PrimeNG y envía la guía/PDF capturados.
- `tracking-content.js` — En `tracking.olvacourier.com/?q=...&fuseOrder=...`, consulta el endpoint same-origin `olva_get_tracking` desde la sesión residencial cargada (sin evadir captchas) y sincroniza el JSON a FUSE Control mostrando una insignia descartable de confirmación.
- `popup.html` / `popup.js` — Vista de estado del pedido activo, guía/PDF capturado, botón de re-envío y limpieza.
