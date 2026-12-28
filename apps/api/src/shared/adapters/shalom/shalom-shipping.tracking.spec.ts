import { createCipheriv, randomBytes } from 'node:crypto';
import { ShalomShippingAdapter, decryptShalomRastreaPayload, unwrapRastreaResponse } from './shalom-shipping.adapter';
import { applySenderEnv, clearSenderEnv, createMockHttpClient } from './shalom-shipping.harness';

beforeEach(() => applySenderEnv());
afterEach(() => clearSenderEnv());

describe('T26 (S22) — Tracking Shalom autenticado (/api/v1/web/rastrea/estados) y descifrado AES-CBC', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.SHALOM_RASTREA_TOKEN;
    delete process.env.SHALOM_RASTREA_SESSION_KEY;
    delete process.env.SHALOM_RASTREA_PROXY_TOKEN;
    delete process.env.SHALOM_RASTREA_COOKIE;
  });

  const encryptAesCbc = (data: unknown, keyBase64: string): string => {
    const key = Buffer.from(keyBase64, 'base64');
    const iv = randomBytes(16);
    const cipher = createCipheriv('aes-256-cbc', key, iv);
    const body = Buffer.from(typeof data === 'string' ? data : JSON.stringify(data), 'utf8');
    const enc = Buffer.concat([cipher.update(body), cipher.final()]);
    return Buffer.concat([iv, enc]).toString('base64');
  };

  it('decryptShalomRastreaPayload y unwrapRastreaResponse descifran payload {encrypted:true, data} con clave de sesión AES-256-CBC', () => {
    const key = randomBytes(32).toString('base64');
    const plain = { success: true, message: 'En tránsito', data: { origen: { fecha: '2026-12-01 10:00' } } };
    const encrypted = encryptAesCbc(plain, key);

    expect(decryptShalomRastreaPayload(encrypted, key)).toEqual(plain);
    expect(unwrapRastreaResponse({ encrypted: true, data: encrypted }, key)).toEqual(plain);
    expect(unwrapRastreaResponse(plain, key)).toEqual(plain);
  });

  it('trackByOse autentica contra /api/local/session + POST /api/v1/web/rastrea/estados con ose_id y descifra la respuesta', async () => {
    const sessionKey = randomBytes(32).toString('base64');
    process.env.SHALOM_RASTREA_SESSION_KEY = sessionKey;
    process.env.SHALOM_RASTREA_TOKEN = 'synthetic-web-token';

    const payload = {
      success: true,
      message: 'En destino',
      data: {
        numero_orden: '106612405',
        origen: { fecha: '2026-12-01 08:00' },
        destino: { fecha: '2026-12-03 11:20' },
      },
    };
    const encrypted = encryptAesCbc(payload, sessionKey);

    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/api/local/session')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ csrf: 'csrf-tok-1', expiresAt: Math.floor(Date.now() / 1000) + 600 }),
          text: async () => JSON.stringify({ csrf: 'csrf-tok-1' }),
        } as unknown as Response;
      }
      if (url === 'https://shalom.com.pe/api/v1/web/rastrea/estados') {
        const headers = init?.headers as Record<string, string>;
        expect(headers['X-Proxy-Token']).toBe('csrf-tok-1');
        expect(headers['X-Session-Key']).toBe(sessionKey);
        expect(headers['X-Auth-Token']).toBe('synthetic-web-token');
        expect(JSON.parse(String(init?.body))).toEqual({ ose_id: 108614515 });
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ encrypted: true, data: encrypted }),
          text: async () => JSON.stringify({ encrypted: true, data: encrypted }),
        } as unknown as Response;
      }
      throw new Error(`URL inesperada: ${url}`);
    }) as any;

    const mockHttpClient = createMockHttpClient();
    const adapter = new ShalomShippingAdapter(mockHttpClient as any);

    const tracked = await adapter.trackByOse(108614515);

    expect(tracked).toEqual({
      oseId: 108614515,
      trackingNumber: '106612405',
      guideNumber: '106612405',
      status: 'En destino',
    });
  });

  it('trackByOse devuelve null honesto cuando Shalom responde 401 o payload inválido (nunca datos inventados)', async () => {
    process.env.SHALOM_RASTREA_PROXY_TOKEN = 'csrf-tok-2';
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 401,
      headers: new Headers(),
      json: async () => ({ success: false, message: 'No autorizado' }),
      text: async () => JSON.stringify({ success: false, message: 'No autorizado' }),
    })) as any;

    const mockHttpClient = createMockHttpClient();
    const adapter = new ShalomShippingAdapter(mockHttpClient as any);

    await expect(adapter.trackByOse(108614515)).resolves.toBeNull();
  });
});
