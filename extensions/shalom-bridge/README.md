# FUSE × Shalom — extensión para Google Chrome

Comparte tu sesión de **pro.shalom.pe** con **FUSE** en un clic: **sin DevTools, sin copiar cookies y sin volver a resolver el CAPTCHA**. Se instala una vez y desde entonces emites guías Shalom desde FUSE con tu propia sesión del portal.

- **Archivo**: esta carpeta (`fuse_app_web/extensions/shalom-bridge/`).
- **Tipo**: extensión de Chrome (Manifest V3), sin dependencias ni pasos de compilación.
- **Qué NO hace**: no lee nada fuera de `pro.shalom.pe` y tu FUSE; nunca guarda ni registra el valor de tu cookie (ni en logs ni en almacenamiento).

---

## Instalación (3 pasos, para cualquier persona)

1. **Abre la página de extensiones**: copia `chrome://extensions` y pégalo en la barra de direcciones de Chrome (no en el buscador).
2. **Activa «Modo desarrollador»**: el interruptor de la esquina superior derecha.
3. **Carga la extensión**: pulsa **«Cargar descomprimida»** y elige esta carpeta
   (`fuse_app_web/extensions/shalom-bridge`). Después **fija el ícono** de FUSE × Shalom en la barra de Chrome (el ícono del rompecabezas → **«Fijar»**).

> Esas mismas 3 instrucciones están dentro de FUSE: asistente «Importar sesión Shalom» → botón **«Copiar los 3 pasos»**, y también en la página de opciones de la extensión.

---

## Uso (una vez instalada)

1. Abre **pro.shalom.pe** e inicia sesión con tu correo y tu contraseña (como siempre, resolviendo el CAPTCHA).
2. Pulsa el botón flotante **«Compartir con FUSE»** (abajo a la derecha) — o abre el ícono de la extensión en la barra y pulsa **«Compartir sesión con FUSE»**.
3. Verás **«✓ Sesión compartida»**. En FUSE, la tarjeta *Guía · PIN* muestra **«Sesión Shalom: lista ✅»** y ya puedes emitir guías.

Si algo sale mal, el mensaje dice exactamente qué pasó (y por qué), por ejemplo:

| Mensaje | Qué significa | Qué hacer |
|---|---|---|
| «No encontré tu sesión de pro.shalom.pe…» | No hay sesión abierta en el portal | Inicia sesión en pro.shalom.pe y vuelve a pulsar «Compartir» |
| «Inicia sesión en FUSE primero…» | FUSE no reconoce tu usuario (HTTP 401/403) | Abre FUSE en el navegador con tu usuario e inténtalo de nuevo |
| «No pude conectar con FUSE en …» | No hay red o la URL de FUSE es incorrecta | Revisa que FUSE esté abierto y la URL en **Configuración** |
| «FUSE respondió con un error (HTTP …)» | Error del servidor | Inténtalo de nuevo en unos minutos |

---

## Instalación interna (una vez por máquina, la hace el equipo técnico)

Chrome **no** permite que una web instale una extensión automáticamente, así que
la instalación es manual. Se hace **una sola vez por máquina** y la sesión
**vive en el servidor de FUSE**: después de compartirla, cualquier operador
emite guías Shalom **sin instalar nada**.

1. Generar el paquete: `extensions/shalom-bridge/build-package.sh` (produce
   `/tmp/fuse-shalom-bridge-<version>.zip`; Chrome no acepta `.zip`, así que
   se descomprime en la máquina destino).
2. En la máquina: descomprimir → `chrome://extensions` → activar «Modo de
   desarrollador» → **«Cargar descomprimida»** → elegir la carpeta
   `shalom-bridge`.
3. Iniciar sesión en **FUSE** (el panel) en ese navegador y en
   **pro.shalom.pe**.
4. Pulsar **«Compartir con FUSE»** en el ícono. La extensión detecta sola en qué
   FUSE estás (por la cookie `fuse_session`) → no hay que configurar URLs.
5. En el panel, la tarjeta *Guía · PIN* muestra **«Sesión Shalom: lista ✅»**.

> A partir de ese momento, el **operador que emite guías no necesita la
> extensión**: la sesión ya está en el servidor y se renueva desde la máquina
> del equipo técnico cuando expire.

**Alternativa sin extensión (para una máquina puntual):** desde `apps/web`,
con ventana visible (el reCAPTCHA de Shalom no acepta el headless):

```bash
HEADED=1 SHALOM_EMAIL=… SHALOM_PASSWORD=… \
SHALOM_SHARE_URL=https://fusecontrolapp.fuseops.app \
SHALOM_SHARE_TOKEN=<JWT de FUSE> \
node scripts/shalom-session-capture.mjs
```

La sesión se sube sola y **no sale por la salida del proceso**.

---

## Configuración (URL de FUSE)

**No hace falta configurar nada en el VPS.** La extensión **detecta sola** en qué
FUSE estás: mira la cookie `fuse_session` de tu panel y, si encuentra una
sesión abierta en `https://fusecontrolapp.fuseops.app` (producción) o en el
panel local, usa esa URL. Solo si no hay ninguna sesión abierta en el panel
usa el valor por defecto.

Si prefieres fijarla a mano, botón derecho en el ícono → **Opciones**, o desde
el popup → «Configuración (URL de FUSE)»:

| Entorno | URL | Cómo se elige |
|---|---|---|
| **FUSE en tu equipo** | `http://localhost:3010` (la API) | botón «Detectar en este navegador» o escribe la URL |
| **FUSE en producción (VPS)** | `https://fusecontrolapp.fuseops.app` | botón «Usar producción» |

Si cambias a otro dominio, agrégalo también en **chrome://extensions → FUSE × Shalom → Detalles → Permisos del sitio** (la extensión solo puede enviar datos a los dominios que tú autorizas).

> El API tiene que admitir el *origin* de la extensión (`chrome-extension://…`).
> FUSE lo hace por defecto; si el servidor tiene `FUSE_EXTENSION_ORIGINS`
> definido, ahí se listan los origins permitidos (la barrera real siempre es
> el JWT de tu sesión de FUSE).

---

## Cómo funciona (en corto)

1. Lee las cookies de `https://pro.shalom.pe` (permiso `cookies`, solo de ese sitio).
2. Las serializa a un encabezado `Cookie` crudo (la lógica pura vive en `shared.js`).
3. Hace `POST <fuseUrl>/api/shipping/couriers/shalom-session` con `{ cookie }`, **con las credenciales de tu sesión FUSE** (`credentials: 'include'`).
4. FUSE valida la sesión con Shalom y responde: si hay error, la extensión muestra el motivo honesto. **El valor de la cookie jamás se registra en logs.**

---

## Pruebas

- **Lógica (Node, sin dependencias)**: `cd fuse_app_web && node --test extensions/shalom-bridge/test/`
  (serialización del encabezado Cookie con caracteres especiales, URL de FUSE).
- **Manual**: sigue la checklist de [`PRUEBA.md`](./PRUEBA.md).
- **UI en FUSE**: caso Playwright `apps/web/e2e/shalom-extension-option.spec.ts`
  (el asistente ofrece la extensión como opción principal con sus 3 pasos copiables).

## Archivos

| Archivo | Para qué |
|---|---|
| `manifest.json` | Permiso de la extensión (MV3) |
| `background.js` | Service worker: leer cookies → serializar → enviar a FUSE |
| `content.js` | Botón flotante «Compartir con FUSE» en pro.shalom.pe |
| `popup.html/js` | Popup: botón principal + último resultado |
| `options.html/js` | URL de FUSE + instrucciones de instalación copiables |
| `shared.js` | Lógica pura compartida (la que cubren las pruebas) |
