import { describeShape } from '../../../shared/adapters/shalom/shalom-shipping.adapter';

/**
 * Evidencia de una agencia concreta del catálogo de restricciones Shalom
 * (solo datos de agencias, sin datos personales): qué ve el portal para
 * esa agencia, o `{ present: false }` si no está en el mapa.
 */
export function agencyEntryEvidence(
  restrictions: Record<string, any> | null,
  agencyId: number,
): Record<string, unknown> | null {
  if (!restrictions) return null;
  const entry = restrictions[String(Number(agencyId))];
  if (!entry || typeof entry !== 'object') return { present: false };
  const listish = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map((v) => (v && typeof v === 'object' ? { keys: Object.keys(v) } : v))
      : value && typeof value === 'object'
        ? describeShape(value)
        : value ?? null;
  return {
    present: true,
    enviaNombre: entry?.envia?.nombre ?? null,
    recibeNombre: entry?.recibe?.nombre ?? null,
    paquetesEnvia: listish(entry?.paquetes?.envia),
    paquetesRecibe: listish(entry?.paquetes?.recibe),
    desdeHasta: { envia: entry?.envia ?? null, recibe: entry?.recibe ?? null },
    dimensiones: entry?.dimensiones ?? null,
    shape: describeShape(entry),
  };
}
