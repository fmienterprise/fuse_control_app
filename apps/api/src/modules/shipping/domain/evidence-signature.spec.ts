import { computeSha256Hex, detectImageMagicBytes } from './evidence-signature';

describe('domain/evidence-signature — solo imágenes reales por magic bytes', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
  const webp = Buffer.from([
    0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x00,
  ]);
  const gif = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x00]);

  it('detecta JPEG, PNG, WEBP y GIF con su MIME/ext canónicos', () => {
    expect(detectImageMagicBytes(jpeg)).toEqual({ mimeType: 'image/jpeg', ext: 'jpg' });
    expect(detectImageMagicBytes(png)).toEqual({ mimeType: 'image/png', ext: 'png' });
    expect(detectImageMagicBytes(webp)).toEqual({ mimeType: 'image/webp', ext: 'webp' });
    expect(detectImageMagicBytes(gif)).toEqual({ mimeType: 'image/gif', ext: 'gif' });
  });

  it('bytes que no son imagen → null (jamás se persiste un archivo inválido)', () => {
    expect(detectImageMagicBytes(Buffer.from('%PDF-1.7'))).toBeNull();
    expect(detectImageMagicBytes(Buffer.from([0x00, 0x01, 0x02, 0x03]))).toBeNull();
    expect(detectImageMagicBytes(Buffer.alloc(0))).toBeNull();
  });

  it('sha256 hex estable (identidad de contenido)', () => {
    expect(computeSha256Hex(Buffer.from('a'))).toHaveLength(64);
    expect(computeSha256Hex(Buffer.from('a'))).toBe(computeSha256Hex(Buffer.from('a')));
    expect(computeSha256Hex(Buffer.from('a'))).not.toBe(computeSha256Hex(Buffer.from('b')));
    expect(computeSha256Hex(Buffer.from('a'))).toMatch(/^[0-9a-f]{64}$/);
  });
});
