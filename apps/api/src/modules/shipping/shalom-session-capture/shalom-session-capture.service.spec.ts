import {
  CAPTURE_MSG,
  captureSuggestionFor,
  resolveShalomCaptureScript,
} from './shalom-session-capture.service';

/**
 * T18c — ruta del script de captura de sesión de Shalom.
 *
 * En el monorepo el script vive en apps/web/scripts. En la imagen del
 * contenedor esa ruta no existe: el script se copia a /app/scripts y se
 * declara con SHALOM_CAPTURE_SCRIPT. Sin esta ruta explícita el backend
 * intentó lanzar un archivo inexistente en el servidor.
 */
describe('resolveShalomCaptureScript', () => {
  it('usa la ruta absoluta declarada en SHALOM_CAPTURE_SCRIPT', () => {
    expect(
      resolveShalomCaptureScript(
        { SHALOM_CAPTURE_SCRIPT: '/app/scripts/shalom-session-capture.mjs' },
        '/app/dist/modules/shipping/shalom-session-capture',
      ),
    ).toEqual({
      script: '/app/scripts/shalom-session-capture.mjs',
      cwd: '/app/scripts',
    });
  });

  it('sin la variable, resuelve el script del monorepo (apps/web/scripts)', () => {
    expect(
      resolveShalomCaptureScript(
        {},
        '/repo/apps/api/dist/modules/shipping/shalom-session-capture',
      ),
    ).toEqual({
      script: '/repo/apps/web/scripts/shalom-session-capture.mjs',
      cwd: '/repo/apps/web',
    });
  });

  it('ignora un valor vacío o solo espacios', () => {
    expect(
      resolveShalomCaptureScript(
        { SHALOM_CAPTURE_SCRIPT: '   ' },
        '/repo/apps/api/dist/modules/shipping/shalom-session-capture',
      ),
    ).toEqual({
      script: '/repo/apps/web/scripts/shalom-session-capture.mjs',
      cwd: '/repo/apps/web',
    });
  });
});

/**
 * Cuando Shalom rechaza el reCAPTCHA del servidor (VPS, IP de datacenter),
 * el mensaje debe proponer la vía que SÍ funciona: compartir la sesión desde
 * el navegador del operador (extensión) o capturarla en su equipo.
 */
describe('captureSuggestionFor', () => {
  it('propone la extensión y la captura local cuando falla la verificación de seguridad', () => {
    const suggestion = captureSuggestionFor('Verificación de seguridad fallida. Intenta de nuevo.');
    expect(suggestion).toMatch(/extensión/i);
    expect(suggestion).toMatch(/residencial/i);
    expect(suggestion).toMatch(/Chromium/);
    expect(suggestion).toMatch(/adicional/i);
    expect(suggestion).not.toMatch(/siempre ocurre/i);
  });

  it('ofrece primero la vía que NO exige instalar nada (script local que sube la sesión)', () => {
    const suggestion = captureSuggestionFor('Verificación de seguridad fallida. Intenta de nuevo.');
    expect(suggestion).toContain('SHALOM_SHARE_URL');
  });

  it('mantiene las vías que ya existían (navegador abierto y sesión a mano)', () => {
    const suggestion = captureSuggestionFor('Verificación de seguridad fallida. Intenta de nuevo.');
    expect(suggestion).toContain('Abrir navegador para iniciar sesión');
    expect(suggestion).toContain('sesión a mano');
  });

  it('reconoce también el nombre del reCAPTCHA y el captcha', () => {
    expect(captureSuggestionFor('reCAPTCHA inválido')).toMatch(/extensión/i);
    expect(captureSuggestionFor('El captcha falló')).toMatch(/extensión/i);
  });

  it('en otros fallos mantiene la sugerencia general', () => {
    expect(captureSuggestionFor('No se pudo conectar con pro.shalom.pe')).toBe(CAPTURE_MSG.suggestion);
  });
});
