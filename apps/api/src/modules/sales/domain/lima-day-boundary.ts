/**
 * S8 — Interpreta una fecha ISO (YYYY-MM-DD) como día calendario en
 * América/Lima (UTC-5 fijo, sin horario de verano). `endOfDay` devuelve el
 * último milisegundo del día; en caso contrario el primero. Las fechas de
 * calendario inválidas devuelven null.
 *
 * Regla de negocio: los filtros «desde/hasta» del panel de ventas son
 * inclusivos en Lima y se validan ANTES de leer la base.
 */
export function parseLimaDayBoundary(raw: string | undefined, endOfDay: boolean): Date | null {
  const value = String(raw ?? '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcMidnight = new Date(Date.UTC(year, month - 1, day));
  if (
    utcMidnight.getUTCFullYear() !== year ||
    utcMidnight.getUTCMonth() !== month - 1 ||
    utcMidnight.getUTCDate() !== day
  ) {
    return null;
  }
  const limaMidnightMs =
    Date.UTC(year, month - 1, day + (endOfDay ? 1 : 0)) + 5 * 60 * 60 * 1000;
  return new Date(endOfDay ? limaMidnightMs - 1 : limaMidnightMs);
}
