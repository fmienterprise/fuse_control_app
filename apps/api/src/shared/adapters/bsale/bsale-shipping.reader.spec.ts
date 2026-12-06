import { BsaleShippingReader } from './bsale-shipping.reader';

describe('BsaleShippingReader (S11)', () => {
  const activeShipping = (id: number) => ({
    id,
    state: 0,
    office: { id: 3 },
    shippingDate: 1796310000,
    client: { id: 77 },
    guide: { id: 8000 + id, number: `G-${id}` },
    details: {
      items: [
        {
          id: 1,
          quantity: 2,
          detail: { variant: { id: 101 } },
        },
      ],
    },
  });

  it('reads recent shippings with bounded pagination, guide/details expansion, and no shippingdate assumption', async () => {
    const http = {
      get: jest
        .fn()
        .mockResolvedValueOnce({ count: 3, items: [] })
        .mockResolvedValueOnce({ items: [activeShipping(1), activeShipping(2)] })
        .mockResolvedValueOnce({ items: [{ ...activeShipping(3), state: 1 }] })
        .mockResolvedValue({ id: 77, code: '72188944' }),
    };
    const reader = new BsaleShippingReader(http as any);

    const rows = await reader.listRecentActive({ officeId: 3, limit: 2, maxPages: 2 });

    expect(rows.map((row) => row.id)).toEqual([1, 2]);
    expect(http.get).toHaveBeenCalledTimes(5);
    const listCalls = http.get.mock.calls
      .filter(([path]) => String(path).startsWith('/shippings.json'))
      .slice(1);
    expect(listCalls).toHaveLength(2);
    expect(String(listCalls[0][0])).toContain('officeid=3');
    expect(String(listCalls[0][0])).toContain('limit=2');
    expect(String(listCalls[0][0])).toContain('offset=0');
    expect(String(listCalls[1][0])).toContain('offset=2');
    for (const [path] of listCalls) {
      expect(String(path)).toContain('expand=');
      expect(decodeURIComponent(String(path))).toContain('[guide,details]');
      expect(String(path)).not.toContain('shippingdate');
    }
    expect(rows[0].clientCode).toBe('72188944');
    expect(rows[0].guideId).toBe(8001);
    expect(rows[0].details).toEqual([{ variantId: 101, quantity: 2 }]);
  });

  it('filters out non-active rows and rows outside office 3 even when the API returns them', async () => {
    const http = {
      get: jest.fn().mockResolvedValue({
        items: [
          activeShipping(1),
          { ...activeShipping(2), state: 1 },
          { ...activeShipping(3), office: { id: 9 } },
        ],
      }),
    };
    const reader = new BsaleShippingReader(http as any);

    const rows = await reader.listRecentActive({ officeId: 3, limit: 3, maxPages: 1 });

    expect(rows.map((row) => row.id)).toEqual([1]);
  });

  it('maps an exact shippingId relation and preserves an inline client identity without another read', async () => {
    const http = {
      get: jest.fn().mockResolvedValue({
        ...activeShipping(10),
        client: { id: 77, code: '10456789012' },
      }),
    };
    const reader = new BsaleShippingReader(http as any);

    const row = await reader.readByRelation({ shippingId: 10 });

    expect(row?.id).toBe(10);
    expect(row?.clientCode).toBe('10456789012');
    expect(http.get).toHaveBeenCalledTimes(1);
    expect(String(http.get.mock.calls[0][0])).toContain('/shippings/10.json');
  });

  it('maps guideId only when the relation resolves to exactly one shipping', async () => {
    const http = {
      get: jest.fn().mockResolvedValue({ items: [{ ...activeShipping(11), client: { id: 77, code: '72188944' } }] }),
    };
    const reader = new BsaleShippingReader(http as any);

    const row = await reader.readByRelation({ guideId: 8011 });

    expect(row?.id).toBe(11);
    expect(String(http.get.mock.calls[0][0])).toContain('guideid=8011');
  });

  it('returns null for ambiguous guide relations or when client expansion is unavailable', async () => {
    const ambiguousHttp = {
      get: jest.fn().mockResolvedValue({ items: [activeShipping(1), activeShipping(2)] }),
    };
    const ambiguousReader = new BsaleShippingReader(ambiguousHttp as any);
    expect(await ambiguousReader.readByRelation({ guideId: 9000 })).toBeNull();

    const clientFailureHttp = {
      get: jest.fn((path: string) => {
        if (path.startsWith('/clients/')) return Promise.reject(new Error('client unavailable'));
        return Promise.resolve(activeShipping(12));
      }),
    };
    const reader = new BsaleShippingReader(clientFailureHttp as any);
    const row = await reader.readByRelation({ shippingId: 12 });
    expect(row?.clientCode).toBeNull();
  });

  it('reads the tail of the oldest-first collection so recent dispatches are evaluated', async () => {
    const http = {
      get: jest
        .fn()
        .mockResolvedValueOnce({ count: 8394, items: [] })
        .mockResolvedValueOnce({ items: [] }),
    };
    const reader = new BsaleShippingReader(http as any);

    await reader.listRecentActive({ officeId: 3, limit: 50, maxPages: 2 });

    const listCalls = http.get.mock.calls.map(([path]) => String(path));
    expect(listCalls[1]).toContain('offset=8294');
  });

  it.each([
    ['maps an exact amount', '116.00', 116],
    ['preserves a missing amount', null, null],
  ])('%s', async (_label, totalAmount, expected) => {
    const base = activeShipping(1);
    const http = {
      get: jest.fn()
        .mockResolvedValueOnce({ count: 1, items: [] })
        .mockResolvedValueOnce({
          items: [{
            ...base,
            client: { id: 77, code: '72188944' },
            recipient: 'Miguel Angel Rodriguez Carrasco',
            guide: { ...base.guide, serialNumber: 'DC01-5125', totalAmount },
          }],
        }),
    };

    const rows = await new BsaleShippingReader(http as any)
      .listRecentActive({ officeId: 3, limit: 1, maxPages: 1 });

    expect(rows[0].recipient).toBe('Miguel Angel Rodriguez Carrasco');
    expect(rows[0].guideSerial).toBe('DC01-5125');
    expect(rows[0].guideTotalAmount).toBe(expected);
  });
});
