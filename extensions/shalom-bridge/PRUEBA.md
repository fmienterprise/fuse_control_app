# PRUEBA — FUSE × Shalom (checklist manual)

> **Instalación interna**: la hace el equipo técnico **una vez por máquina**
> (`build-package.sh` → descomprimir → `chrome://extensions` → «Cargar
> descomprimida»). La sesión queda en el **servidor**, así que el operador que
> emite guías no instala nada: solo ve «Sesión Shalom: lista ✅».

Checklist de verificación manual de la extensión. Marca cada casilla ☐→☑ al comprobarla.
Duración estimada: **10 minutos**.

**Preparación**: Chrome con la extensión instalada (ver `README.md`), FUSE corriendo
(`http://localhost:3010` por defecto) y una cuenta en FUSE + una cuenta en `pro.shalom.pe`.

---

## 1. Instalación (los 3 pasos)

- [ ] ☐ `chrome://extensions` abre la página de extensiones (pegado en la barra de direcciones).
- [ ] ☐ «Modo desarrollador» activado (esquina superior derecha).
- [ ] ☐ «Cargar descomprimida» → carpeta `fuse_app_web/extensions/shalom-bridge` → la tarjeta
      **FUSE × Shalom** aparece **sin errores rojos** en la lista.
- [ ] ☐ El ícono se puede **fijar** en la barra de Chrome y al pulsarlo se abre el popup
      («Compartir sesión con FUSE», «Listo para compartir»).

## 2. Opciones

- [ ] ☐ Botón derecho en el ícono → **Opciones**: si tienes el panel de FUSE abierto en el
      navegador, el botón **«Detectar en este navegador»** muestra la URL detectada
      (`http://localhost:3010` —la API— en local o `https://fusecontrolapp.fuseops.app` en producción).
- [ ] ☐ **«Usar producción»** fija `https://fusecontrolapp.fuseops.app` (para el VPS).
- [ ] ☐ Con el panel de FUSE abierto y sin configurar nada, la extensión **detecta sola**
      el FUSE (no hay que escribir la URL a mano).
- [ ] ☐ Cambiar la URL → **Guardar** → «Guardado ✅»; recargar la página y verificar que persiste.
- [ ] ☐ Botón **«Copiar los 3 pasos»** → «Copiado ✅» y el texto queda en el portapapeles
      (pégalo en un bloc de notas: debe incluir `chrome://extensions`, «Modo desarrollador»
      y «Cargar descomprimida»).

## 3. Compartir sesión — camino feliz

- [ ] ☐ Abre `https://pro.shalom.pe` e inicia sesión como siempre.
- [ ] ☐ Aparece el botón flotante **«Compartir con FUSE»** (abajo a la derecha, sin tapar
      contenido importante del portal).
- [ ] ☐ Al pulsarlo: «Compartiendo…» → **«✓ Sesión compartida»** y el botón se oculta solo.
- [ ] ☐ En FUSE (tarjeta *Guía · PIN* de un pedido Shalom): **«Sesión Shalom: lista ✅»**.
- [ ] ☐ El popup muestra el resultado: «Último resultado: Sesión compartida ✅» con la hora.

## 4. Compartir sesión — desde el popup

- [ ] ☐ Con pro.shalom.pe abierto, abre el popup y pulsa **«Compartir sesión con FUSE»** →
      «Sesión compartida ✅» con la hora.
- [ ] ☐ **«¿Cómo se instala?»** abre `chrome://extensions`.

## 5. Errores honestos (sin cookies falsas ni silencios)

- [ ] ☐ Cierra la sesión de `pro.shalom.pe` y pulsa «Compartir» → mensaje
      **«No encontré tu sesión de pro.shalom.pe…»** (no un error genérico).
- [ ] ☐ Cierra la sesión de **FUSE** en el navegador y pulsa «Compartir» con pro.shalom.pe
      abierto → **«Inicia sesión en FUSE primero…»** (HTTP 401/403).
- [ ] ☐ Escribe una URL de FUSE inexistente en Opciones → «Compartir» →
      **«No pude conectar con FUSE en …»** (error de red explicado). Restaura la URL correcta.
- [ ] ☐ En ningún caso el mensaje ni la consola muestran el **valor** de la cookie
      (inspecciona la consola del service worker: solo hay estados y horas).

## 6. Botón flotante en el portal

- [ ] ☐ Recarga `pro.shalom.pe`: el botón aparece **una sola vez** (sin duplicados) y no
      desplaza ni tapa el contenido del portal.
- [ ] ☐ Al fallar, el botón muestra el motivo en rojo y vuelve al estado normal en unos segundos.

## 7. Regresión en FUSE (asistente)

- [ ] ☐ En FUSE, «Importar sesión Shalom» muestra **primero** la opción
      **«Con la extensión FUSE × Shalom: instálala una vez y comparte tu sesión con un clic»**
- [ ] ☐ Si la captura automática del servidor falla («Verificación de seguridad fallida»), el
      mensaje propone la extensión y la captura con ventana en tu equipo (es lo que va a
      pasar en el VPS: el reCAPTCHA de Shalom evalúa la sesión del navegador).
      con sus 3 pasos y el botón «Copiar los 3 pasos».
- [ ] ☐ Debajo, en **«Otras formas (secundarias)»**, siguen la ventana embebida y
      «¿No carga? Conéctala a mano» (pegado manual de la cookie).

---

## Pruebas automatizadas relacionadas

```bash
# Lógica pura (cookie serialización + URL de FUSE) — 10 tests
cd fuse_app_web && node --test extensions/shalom-bridge/test/

# UI del asistente en FUSE (opción extensión + 3 pasos copiables)
cd fuse_app_web/apps/web && pnpm exec playwright test shalom-extension-option --reporter=line
```
