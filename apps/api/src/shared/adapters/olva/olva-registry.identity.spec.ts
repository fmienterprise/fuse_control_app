import { OlvaRegistryClient } from './olva-registry.client';

/**
 * Olva — cómo se obtiene la sesión del Registro de Envíos.
 *
 * FUSE no tiene credenciales de convenio: la sesión se obtiene con la
 * identidad pública del propio portal de Olva (la misma que usa el
 * navegador). Lo que identifica a FUSE en cada envío es el remitente real
 * (razón social, RUC y teléfono, desde FUSE_SENDER_*), que viaja en el
 * carrito de cada guía. Si algún día existieran credenciales propias,
 * estas mandan sobre la identidad pública.
 */

const fakeConfig = (values: Record<string, string>) =>
  ({ get: (key: string) => values[key] }) as any;

const okResponse = (body: any) => ({
  ok: true,
  status: 200,
  headers: { get: () => null },
  text: async () => JSON.stringify(body),
  json: async () => body,
});

describe('OlvaRegistryClient — identidad de acceso al Registro de Envíos', () => {
  it('sin credenciales propias usa la identidad pública del portal y NO falla', async () => {
    const fetchImpl = jest.fn(async (_url: any, _init: any) =>
      okResponse({ access_token: 'token-publico', expires_in: 900 }),
    );
    const client = new OlvaRegistryClient(fakeConfig({}), fetchImpl as any);

    await expect(client.getToken()).resolves.toBe('token-publico');

    const body = JSON.parse((fetchImpl.mock.calls[0][1] as any).body);
    expect(body.client_id).toBe('app_web_id');
  });

  it('probeToken sin credenciales propias sondea el portal de verdad', async () => {
    const fetchImpl = jest.fn(async (_url: any, _init: any) =>
      okResponse({ access_token: 'token-publico', expires_in: 900 }),
    );
    const client = new OlvaRegistryClient(fakeConfig({}), fetchImpl as any);

    const probe = await client.probeToken();

    expect(probe.ok).toBe(true);
    expect(probe.httpStatus).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('con credenciales propias las usa y nunca las públicas', async () => {
    const fetchImpl = jest.fn(async (_url: any, _init: any) =>
      okResponse({ access_token: 'token-real', expires_in: 900 }),
    );
    const client = new OlvaRegistryClient(
      fakeConfig({
        OLVA_REGISTRY_CLIENT_ID: 'fuse-id',
        OLVA_REGISTRY_CLIENT_SECRET: 'fuse-secret',
      }),
      fetchImpl as any,
    );

    await client.getToken();

    const body = JSON.parse((fetchImpl.mock.calls[0][1] as any).body);
    expect(body.client_id).toBe('fuse-id');
    expect(body.client_secret).toBe('fuse-secret');
  });
});
