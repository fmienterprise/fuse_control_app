import { DefaultBsaleHttpClient } from './bsale-http.client';

/**
 * T51 (S1) — Delta de anulaciones: métodos ADITIVOS de consulta reciente en
 * el cliente HTTP de BSale (`GET /documents.json?state=1` + `GET
 * /returns.json`), con ventana acotada, manejo de errores idéntico a `get`
 * (`BSALE_HTTP_ERROR` conserva status + cuerpo) y `AbortSignal.timeout(20s)`
 * — R2.F: los métodos nuevos NO repiten el defecto de timeout ausente de los
 * existentes (los existentes quedan intactos: fuera de alcance).
 */
describe('DefaultBsaleHttpClient — delta de anulaciones (T51)', () => {
  const ENV_ORIGINAL = process.env;
  const FETCH_ORIGINAL = global.fetch;
  let timeoutSpy: jest.SpyInstance;

  beforeEach(() => {
    process.env = { ...ENV_ORIGINAL };
    process.env.BSALE_API_BASE = 'https://api.bsale.test/v1';
    process.env.BSALE_ACCESS_TOKEN = 'token-delta';
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () => '{}',
      json: async () => ({ items: [] }),
    }) as any;
    timeoutSpy = jest.spyOn(AbortSignal, 'timeout');
  });

  afterEach(() => {
    timeoutSpy.mockRestore();
    global.fetch = FETCH_ORIGINAL;
    process.env = ENV_ORIGINAL;
    jest.useRealTimers();
  });

  it('listRecentVoidedDocuments consulta GET /documents.json con state=1, ventana acotada, limit/offset, token, AbortSignal.timeout(20s) y devuelve solo documentos anulados', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-29T12:00:00.000Z'));
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () => '{}',
      json: async () => ({
        items: [
          { id: 18076, state: 1 },
          { id: 18077, state: 0 }, // no anulado → fail-closed, fuera
          { id: 18078 }, // sin state → fail-closed, fuera
          { id: '18079', status: 1 }, // id string + estado alternativo → dentro
        ],
      }),
    });

    const docs = await new DefaultBsaleHttpClient().listRecentVoidedDocuments();

    // Ventana: now − 48h = 2026-12-27T12:00Z → piso al día UTC − 1 día extra
    // (misma regla documentada que listDocuments, TK09-1095: emissionDate =
    // medianoche UTC del día de Lima) = 2026-12-26T00:00Z.
    const expectedSince = Math.floor(Date.parse('2026-12-26T00:00:00Z') / 1000);
    const expectedUntil = Math.floor(Date.parse('2026-12-29T12:00:00Z') / 1000);
    const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(url).toBe(
      `https://api.bsale.test/v1/documents.json?state=1&emissiondaterange=[${expectedSince},${expectedUntil}]&limit=100&offset=0`,
    );
    expect(init.headers.access_token).toBe('token-delta');
    expect(init.headers.Accept).toBe('application/json');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.signal.aborted).toBe(false);
    expect(timeoutSpy).toHaveBeenCalledWith(20_000);
    expect(docs).toEqual([{ id: 18076 }, { id: 18079 }]);
  });

  it('listRecentVoidedDocuments falla con BSALE_HTTP_ERROR conservando status + cuerpo de BSale (mismo estilo que get) y con status adjunto', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: false,
      status: 401,
      statusText: 'Unauthorized',
      text: async () => '{"message":"token inválido"}',
      json: async () => ({}),
    });

    const client = new DefaultBsaleHttpClient();
    await expect(client.listRecentVoidedDocuments()).rejects.toThrow(
      'BSALE_HTTP_ERROR: 401 Unauthorized | {"message":"token inválido"}',
    );
    let caught: any = null;
    try {
      await client.listRecentVoidedDocuments();
    } catch (err: any) {
      caught = err;
    }
    expect(caught).not.toBeNull();
    expect(caught.status).toBe(401);
  });

  it('listRecentReturns pagina /returns.json con limit/offset, extrae la referencia inequívoca al documento original, filtra por ventana reciente y aplica timeout(20s)', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-29T12:00:00.000Z'));
    const nowSeconds = Math.floor(Date.parse('2026-12-29T12:00:00Z') / 1000);
    const recentEpoch = nowSeconds - 3_600; // 1h atrás → dentro de la ventana
    const oldEpoch = nowSeconds - 10 * 86_400; // 10 días atrás → fuera
    const pages: Record<number, any[]> = {
      0: [
        { id: 1, reference_document: { id: 18076 }, emission_date: recentEpoch },
        { id: 2, reference_document_id: 18077, emission_date: oldEpoch },
      ],
      2: [
        { id: 3, referenceDocumentId: 18078 }, // sin fecha → se conserva (fail-safe)
        { id: 4, reference_document: { href: '/v1/documents/18080.json' }, emission_date: '2026-12-29T10:00:00Z' },
      ],
      4: [],
    };
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      const offset = Number(new URL(url).searchParams.get('offset') ?? 0);
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        text: async () => '{}',
        json: async () => ({ items: pages[offset] ?? [] }),
      };
    });

    const returns = await new DefaultBsaleHttpClient().listRecentReturns({ limit: 2 });

    const calls = (global.fetch as jest.Mock).mock.calls;
    expect(calls.map(([url]) => url)).toEqual([
      'https://api.bsale.test/v1/returns.json?limit=2&offset=0',
      'https://api.bsale.test/v1/returns.json?limit=2&offset=2',
      'https://api.bsale.test/v1/returns.json?limit=2&offset=4',
    ]);
    expect(calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expect(timeoutSpy).toHaveBeenCalledWith(20_000);
    // 18077 (fecha vieja) queda fuera de la ventana; 18076/18078/18080 entran.
    expect(returns).toEqual([
      { referenceDocumentId: 18076 },
      { referenceDocumentId: 18078 },
      { referenceDocumentId: 18080 },
    ]);
  });

  it('listRecentReturns acota el barrido a 3 páginas aunque todas vengan llenas', async () => {
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      const offset = Number(new URL(url).searchParams.get('offset') ?? 0);
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        text: async () => '{}',
        json: async () => ({ items: [{ id: offset + 1, reference_document_id: 20000 + offset }] }),
      };
    });

    const returns = await new DefaultBsaleHttpClient().listRecentReturns({ limit: 1 });

    expect((global.fetch as jest.Mock).mock.calls).toHaveLength(3);
    expect(returns).toHaveLength(3);
  });

  it('listRecentReturns descarta items sin referencia inequívoca al documento original (fail-closed)', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () => '{}',
      json: async () => ({
        items: [
          { id: 9, emission_date: Math.floor(Date.now() / 1000) }, // sin referencia
          { id: 10, credit_note: { id: 300 } }, // solo NC, sin doc referenciado
        ],
      }),
    });

    const returns = await new DefaultBsaleHttpClient().listRecentReturns();

    expect(returns).toEqual([]);
  });
});
