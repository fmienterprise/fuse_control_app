import {
  isExplicitCourierDocumentExpiry,
  type CourierDocumentResolution,
} from './courier-document';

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
