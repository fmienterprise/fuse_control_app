export type DateFormatMode = 'locale' | 'relative-day' | 'utc-verified';

export interface FormatDateTimeOptions {
  mode?: DateFormatMode;
  emptyFallback?: string | null;
  prefix?: string;
}

/**
 * Formateador compartido de fecha y hora para vistas operativas de FUSE.
 * Conserva exactamente el formato visible de cada pantalla mediante opciones.
 */
export function formatDateTime(
  iso: string | null | undefined,
  options: FormatDateTimeOptions = {},
): string | null {
  const { mode = 'locale', emptyFallback = '—', prefix = '' } = options;

  if (!iso) return emptyFallback;

  if (mode === 'locale') {
    const formatted = new Date(iso).toLocaleString('es-PE', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
    return prefix ? `${prefix}${formatted}` : formatted;
  }

  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return emptyFallback;

  if (mode === 'relative-day') {
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    const result = sameDay
      ? `hoy, ${hh}:${mm}`
      : `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}, ${hh}:${mm}`;
    return prefix ? `${prefix}${result}` : result;
  }

  // mode === 'utc-verified'
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = d.getUTCFullYear();
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const min = String(d.getUTCMinutes()).padStart(2, '0');
  const base = `${dd}/${mm}/${yyyy} · ${hh}:${min}`;
  return prefix ? `${prefix}${base}` : base;
}

export function fmtFecha(iso: string): string {
  return formatDateTime(iso, { mode: 'locale', emptyFallback: '—' }) ?? '—';
}

export function fmtFechaHora(iso: string | null | undefined): string {
  return formatDateTime(iso, { mode: 'locale', emptyFallback: '—' }) ?? '—';
}

export function formatSyncTime(iso: string | null | undefined): string {
  return formatDateTime(iso, { mode: 'relative-day', emptyFallback: 'sin datos' }) ?? 'sin datos';
}

export function formatVerifiedAt(iso: string | null | undefined): string | null {
  return formatDateTime(iso, {
    mode: 'utc-verified',
    emptyFallback: null,
    prefix: 'Verificada el ',
  });
}
