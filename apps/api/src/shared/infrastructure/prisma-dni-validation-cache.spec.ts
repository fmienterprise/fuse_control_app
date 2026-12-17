import { PrismaDniValidationCache } from './prisma-dni-validation-cache';

describe('PrismaDniValidationCache (caché de veredictos por DNI)', () => {
  it('devuelve null cuando no hay veredicto para el DNI', async () => {
    const $queryRaw = jest.fn().mockResolvedValue([]);
    const cache = new PrismaDniValidationCache({ $queryRaw } as any);

    await expect(cache.find('42918336')).resolves.toBeNull();
    expect($queryRaw).toHaveBeenCalledTimes(1);
  });

  it('mapea la fila persistida a un veredicto', async () => {
    const $queryRaw = jest.fn().mockResolvedValue([
      {
        dni: '42918336',
        verdict: 'VALID',
        payload: { nombres: 'MERY RICSI' },
        source: 'dniruc.apisperu.com',
        checked_at: new Date('2026-12-16T00:00:00.000Z'),
      },
    ]);
    const cache = new PrismaDniValidationCache({ $queryRaw } as any);

    const verdict = await cache.find('42918336');

    expect(verdict).toEqual({
      dni: '42918336',
      status: 'VALID',
      payload: { nombres: 'MERY RICSI' },
      source: 'dniruc.apisperu.com',
      checkedAt: '2026-12-16T00:00:00.000Z',
    });
  });

  it('persiste el veredicto con upsert por DNI (nunca duplica la fila)', async () => {
    const $executeRaw = jest.fn().mockResolvedValue(1);
    const cache = new PrismaDniValidationCache({ $executeRaw } as any);

    await cache.save({
      dni: '61906826',
      status: 'NOT_FOUND',
      payload: null,
      source: 'dniruc.apisperu.com',
      checkedAt: '2026-12-16T00:00:00.000Z',
    });

    expect($executeRaw).toHaveBeenCalledTimes(1);
    const [strings, ...values] = $executeRaw.mock.calls[0];
    const sql = Array.isArray(strings) ? strings.join('?') : String(strings);
    expect(sql).toContain('INSERT INTO dni_validation_cache');
    expect(sql).toContain('ON CONFLICT (dni) DO UPDATE');
    expect(values).toEqual([
      '61906826',
      'NOT_FOUND',
      null,
      'dniruc.apisperu.com',
      '2026-12-16T00:00:00.000Z',
    ]);
  });

  it('castea checked_at a TIMESTAMP: el ISO string llega a Postgres como text', async () => {
    const $executeRaw = jest.fn().mockResolvedValue(1);
    const cache = new PrismaDniValidationCache({ $executeRaw } as any);

    await cache.save({
      dni: '42918336',
      status: 'VALID',
      payload: { nombres: 'MERY RICSI' },
      source: 'dniruc.apisperu.com',
      checkedAt: '2026-12-17T15:00:00.000Z',
    });

    const [strings] = $executeRaw.mock.calls[0];
    const sql = Array.isArray(strings) ? strings.join('?') : String(strings);
    expect(sql).toMatch(/CAST\(\?\s+AS\s+TIMESTAMP/i);
  });
});
