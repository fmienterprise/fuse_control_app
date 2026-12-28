import { parseLimaDayBoundary } from './lima-day-boundary';

describe('parseLimaDayBoundary (S8 — días inclusivos en América/Lima)', () => {
  it('devuelve el inicio del día en Lima (UTC-5) para dateFrom', () => {
    expect(parseLimaDayBoundary('2026-12-01', false)?.toISOString()).toBe(
      '2026-12-01T05:00:00.000Z',
    );
  });

  it('devuelve el último milisegundo del día en Lima para dateTo', () => {
    expect(parseLimaDayBoundary('2026-12-02', true)?.toISOString()).toBe(
      '2026-12-03T04:59:59.999Z',
    );
  });

  it('acepta espacios alrededor y días de calendario válidos', () => {
    expect(parseLimaDayBoundary('  2026-12-01  ', false)?.toISOString()).toBe(
      '2026-12-01T05:00:00.000Z',
    );
    expect(parseLimaDayBoundary('2024-02-29', false)?.toISOString()).toBe(
      '2024-02-29T05:00:00.000Z',
    );
  });

  it('rechaza formatos y fechas de calendario inválidas con null', () => {
    expect(parseLimaDayBoundary(undefined, false)).toBeNull();
    expect(parseLimaDayBoundary('', false)).toBeNull();
    expect(parseLimaDayBoundary('01/12/2026', false)).toBeNull();
    expect(parseLimaDayBoundary('2026-13-01', false)).toBeNull();
    expect(parseLimaDayBoundary('2026-02-30', false)).toBeNull();
    expect(parseLimaDayBoundary('2026-02-29', false)).toBeNull();
  });
});
