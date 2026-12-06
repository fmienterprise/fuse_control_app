import { createCipheriv, randomBytes } from 'node:crypto';
import {
  ShalomPortalQueryService,
  normalizeShalomRastreaEstados,
} from './shalom-portal-query.service';

function encryptRastreaPayload(payload: unknown, sessionKeyBase64: string): string {
  const key = Buffer.from(sessionKeyBase64, 'base64');
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-256-cbc', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, encrypted]).toString('base64');
}

describe('ShalomPortalQueryService — tracking autenticado /web/rastrea/estados (T26 / S22)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.SHALOM_RASTREA_TOKEN;
    delete process.env.SHALOM_RASTREA_SESSION_KEY;
    delete process.env.SHALOM_RASTREA_PROXY_TOKEN;
    delete process.env.SHALOM_RASTREA_COOKIE;
  });

  it('consulta POST https://shalom.com.pe/api/v1/web/rastrea/estados con ose_id + credenciales de sesión y descifra {encrypted:true,data}', async () => {
    const sessionKey = randomBytes(32).toString('base64');
    process.env.SHALOM_RASTREA_SESSION_KEY = sessionKey;
    process.env.SHALOM_RASTREA_TOKEN = 'test-rastrea-auth-token';

    const decryptedBody = {
      success: true,
      message: 'En tránsito',
      data: {
        origen: { fecha: '2026-12-01 09:30:00', sede: 'LOS OLIVOS' },
        transito: { fecha: '2026-12-02 15:45:00', sede: 'TRUJILLO' },
        destino: null,
        entregado: null,
      },
    };
    const ciphertext = encryptRastreaPayload(decryptedBody, sessionKey);

    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/api/local/session')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'set-cookie': 'proxy_sess=synthetic-cookie; Path=/' }),
          json: async () => ({ csrf: 'synthetic-proxy-csrf', expiresAt: Math.floor(Date.now() / 1000) + 300 }),
          text: async () => JSON.stringify({ csrf: 'synthetic-proxy-csrf' }),
        } as unknown as Response;
      }
      if (url === 'https://shalom.com.pe/api/v1/web/rastrea/estados') {
        const headers = init?.headers as Record<string, string>;
        expect(init?.method).toBe('POST');
        expect(headers['X-Session-Key']).toBe(sessionKey);
        expect(headers['X-Proxy-Token']).toBe('synthetic-proxy-csrf');
        expect(headers['X-Auth-Token']).toBe('test-rastrea-auth-token');
        expect(headers['Cookie']).toContain('enviashalom_session=synthetic-portal-sess');
        expect(JSON.parse(String(init?.body))).toEqual({ ose_id: 106620694 });
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ encrypted: true, data: ciphertext }),
          text: async () => JSON.stringify({ encrypted: true, data: ciphertext }),
        } as unknown as Response;
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });
    global.fetch = fetchMock as any;

    const httpMock = {
      getSession: jest.fn().mockReturnValue({
        instanceId: 'manual-import',
        sessionCookie: 'enviashalom_session=synthetic-portal-sess',
        xsrfToken: 'synthetic-xsrf',
        expiresAt: new Date(Date.now() + 3600_000),
        user: { id: 1, name: 'Op', document: '00000000', phone: '000000000' },
      }),
    };
    const service = new ShalomPortalQueryService(httpMock as any);

    const res = await service.fetchRastreaEstados(106620694);

    expect(res).toEqual(decryptedBody);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('normalizeShalomRastreaEstados convierte etapas reales (origen, tránsito, destino, entregado) en eventos cronológicos', () => {
    const normalized = normalizeShalomRastreaEstados({
      success: true,
      message: 'Entregado',
      data: {
        origen: { fecha: '2026-12-01 09:30:00', sede: 'LOS OLIVOS' },
        transito: { fecha: '2026-12-02 15:45:00' },
        destino: { fecha: '2026-12-03 08:10:00', sede: 'CHICLAYO' },
        entregado: { fecha: '2026-12-03 16:20:00', cliente: { nombre: 'Cliente Prueba' } },
      },
    });

    expect(normalized.found).toBe(true);
    expect(normalized.status).toBe('Entregado');
    expect(normalized.events).toHaveLength(4);
    expect(normalized.events[0]).toMatchObject({
      at: '2026-12-01 09:30:00',
      location: 'LOS OLIVOS',
    });
    expect(normalized.events[3]).toMatchObject({
      at: '2026-12-03 16:20:00',
      status: 'Entregado',
    });
  });

  it('normalizeShalomRastreaEstados devuelve found:false cuando la respuesta viene vacía o fallida', () => {
    expect(normalizeShalomRastreaEstados(null).found).toBe(false);
    expect(normalizeShalomRastreaEstados({ success: false, message: 'No autorizado' }).found).toBe(false);
    expect(normalizeShalomRastreaEstados({ success: true, data: {} }).found).toBe(false);
  });
});
