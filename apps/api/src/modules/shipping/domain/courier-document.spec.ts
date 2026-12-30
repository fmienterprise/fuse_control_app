import { HttpException } from '@nestjs/common';
import {
  isCourierSessionFailure,
  isExplicitCourierDocumentExpiry,
  type CourierDocumentResolution,
} from './courier-document';
import { CourierDocumentUseCase } from '../application/courier-document.use-case';

describe('domain/courier-document — expiración del documento de la courier', () => {
  it('HTTP 410 es expiración explícita aunque los textos no lo digan', () => {
    expect(isExplicitCourierDocumentExpiry(410, [])).toBe(true);
    expect(isExplicitCourierDocumentExpiry('410', [])).toBe(true);
  });

  it('detecta la expiración en el texto real de la courier (es/en)', () => {
    expect(isExplicitCourierDocumentExpiry(undefined, ['Documento expirado'])).toBe(true);
    expect(isExplicitCourierDocumentExpiry(undefined, ['label vencido'])).toBe(true);
    expect(isExplicitCourierDocumentExpiry(undefined, ['caducado'])).toBe(true);
    expect(isExplicitCourierDocumentExpiry(undefined, ['HTTP 404 not found'])).toBe(false);
    expect(isExplicitCourierDocumentExpiry(undefined, [null, undefined, 42])).toBe(false);
  });

  it('la resolución fallida conserva carrier/guía/reason/mensaje para la capa HTTP', () => {
    const resolution: CourierDocumentResolution = {
      ok: false,
      carrier: 'olva',
      guideNumber: '46003746-26',
      reason: 'documento_expirado',
      error: new Error('boom'),
      message: 'El documento de la guía expiró.',
    };
    expect(resolution.ok).toBe(false);
    if (!resolution.ok) expect(resolution.reason).toBe('documento_expirado');
  });
});

/**
 * T37 / TK08-1118 — una SESIÓN vencida del portal (401/419 o texto de
 * sesión/auth) jamás se reporta como «documento expirado»: el operador vería
 * «Volver a generar guía» sobre un pedido que ya tiene su guía real.
 */
describe('domain/courier-document — sesión vencida del courier ≠ documento expirado (T37)', () => {
  it('HTTP 401/419 (sesión/auth vencida) devuelve false aunque el texto hable de expiración', () => {
    expect(isExplicitCourierDocumentExpiry(401, [])).toBe(false);
    expect(isExplicitCourierDocumentExpiry('419', [])).toBe(false);
    expect(isExplicitCourierDocumentExpiry(401, ['Documento expirado'])).toBe(false);
    expect(isExplicitCourierDocumentExpiry(419, ['label vencido'])).toBe(false);
    expect(isCourierSessionFailure(401, [])).toBe(true);
    expect(isCourierSessionFailure(419, [])).toBe(true);
  });

  it('texto de sesión/auth de Shalom (sin declaración de documento caducado) nunca es expiración', () => {
    expect(isExplicitCourierDocumentExpiry(undefined, ['Sesión Shalom vencida'])).toBe(false);
    expect(isExplicitCourierDocumentExpiry(200, ['La sesión ha expirado'])).toBe(false);
    expect(isExplicitCourierDocumentExpiry(undefined, ['Sesión expirada, vuelve a iniciar sesión'])).toBe(false);
    expect(isExplicitCourierDocumentExpiry(undefined, ['unauthorized'])).toBe(false);
    expect(isExplicitCourierDocumentExpiry(undefined, ['cookie inválida'])).toBe(false);
    expect(isCourierSessionFailure(undefined, ['Sesión Shalom vencida'])).toBe(true);
    // Un fallo de sesión que además nombra «documento» sigue siendo de sesión:
    // el sujeto de la caducidad es la sesión, no el PDF.
    expect(isExplicitCourierDocumentExpiry(undefined, ['No se pudo leer el documento: sesión vencida'])).toBe(false);
  });

  it('410 y textos de documento caducado siguen siendo expiración (comportamiento previo intacto)', () => {
    expect(isExplicitCourierDocumentExpiry(410, [])).toBe(true);
    expect(isExplicitCourierDocumentExpiry(410, ['Documento expirado'])).toBe(true);
    expect(isExplicitCourierDocumentExpiry(undefined, ['Documento expirado'])).toBe(true);
    expect(isExplicitCourierDocumentExpiry(undefined, ['El enlace del rótulo ha expirado'])).toBe(true);
    // Desempate: el portal Shalom escribe «…ha expirado para la sesión
    // interna» cuando caducó el DOCUMENTO — ahí manda el documento.
    expect(isExplicitCourierDocumentExpiry(200, ['El enlace del rótulo ha expirado para la sesión interna'])).toBe(true);
  });
});

/**
 * T37 — el caso real de producción (#1821 / TK08-1118): consulta
 * POST /rotulo/token con la sesión de Shalom vencida. El resultado debe ser
 * `documento_no_disponible` con mensaje de sesión, NUNCA `documento_expirado`.
 */
describe('CourierDocumentUseCase — sesión Shalom vencida reporta documento_no_disponible (T37)', () => {
  const ORDER = '#1821';
  const GUIDE = '110169471';
  const SESSION_EXPIRED_MESSAGE =
    'Sesión Shalom vencida: reimporta la sesión de pro.shalom.pe para volver a pedir el rótulo de la guía.';

  const makeUseCase = (http: { post: jest.Mock; getBinary?: jest.Mock }) => {
    const data = {
      findOrderWindow: jest.fn().mockResolvedValue({ order: { id: 'order-1821', orderNumber: ORDER }, idx: 0 }),
      findShippingDocumentRow: jest.fn().mockResolvedValue({
        shipping_carrier: 'shalom',
        shipping_guide_number: GUIDE,
        shipping_ose_id: '113640265',
        shipping_document_url: '/api/shipping/shipments/#1821/courier-document',
      }),
      persistOseId: jest.fn().mockResolvedValue(undefined),
    };
    const portal = { findOseIdByGuide: jest.fn().mockResolvedValue(null) };
    return new CourierDocumentUseCase(data as any, portal as any, http as any);
  };

  it('HTTP 401 de /rotulo/token → documento_no_disponible con mensaje de sesión Shalom vencida', async () => {
    const http = {
      post: jest.fn().mockRejectedValue(new HttpException('Sesión Shalom vencida', 401)),
      getBinary: jest.fn(),
    };
    const res = await makeUseCase(http).getStatus(ORDER);
    expect(res).toMatchObject({
      orderNumber: ORDER,
      carrier: 'shalom',
      guideNumber: GUIDE,
      available: false,
      reason: 'documento_no_disponible',
    });
    // Mensaje fijo de sesión (nunca filtra el texto crudo del portal).
    expect(res.message).toBe(SESSION_EXPIRED_MESSAGE);
    expect(res.reason).not.toBe('documento_expirado');
    expect(http.getBinary).not.toHaveBeenCalled();
  });

  it('HTTP 419 de /rotulo/token → documento_no_disponible, nunca documento_expirado', async () => {
    const http = {
      post: jest.fn().mockRejectedValue(new HttpException('Sesión vencida', 419)),
      getBinary: jest.fn(),
    };
    const res = await makeUseCase(http).getStatus(ORDER);
    expect(res.available).toBe(false);
    expect(res.reason).toBe('documento_no_disponible');
    expect(res.message).toBe(SESSION_EXPIRED_MESSAGE);
  });

  it('respuesta 200 sin token cuyo texto dice «Sesión Shalom vencida» → documento_no_disponible', async () => {
    const http = {
      post: jest.fn().mockResolvedValue({ status: 200, message: 'Sesión Shalom vencida', data: {} }),
      getBinary: jest.fn(),
    };
    const res = await makeUseCase(http).getStatus(ORDER);
    expect(res.available).toBe(false);
    expect(res.reason).toBe('documento_no_disponible');
    // Mensaje propio de sesión: jamás reutiliza el texto crudo del portal.
    expect(res.message).toBe(SESSION_EXPIRED_MESSAGE);
  });

  it('PRESERVE: caducidad real del documento (410 y «ha expirado para la sesión interna») sigue siendo documento_expirado', async () => {
    const gone = {
      post: jest.fn().mockRejectedValue(new HttpException('Document expired', 410)),
      getBinary: jest.fn(),
    };
    expect((await makeUseCase(gone).getStatus(ORDER)).reason).toBe('documento_expirado');

    const expiredForSession = {
      post: jest.fn().mockResolvedValue({
        status: 200,
        message: 'El enlace del rótulo ha expirado para la sesión interna',
        data: {},
      }),
      getBinary: jest.fn(),
    };
    const res = await makeUseCase(expiredForSession).getStatus(ORDER);
    expect(res.reason).toBe('documento_expirado');
    expect(res.message).not.toContain('sesión interna');
  });
});
