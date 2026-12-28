/** Nombre de negocio del courier (para mensajes honestos). */
export function courierDisplayName(carrier: unknown): string {
  if (carrier === 'olva') return 'Olva Courier';
  if (carrier === 'shalom') return 'Shalom Pro';
  if (carrier === 'recojo') return 'Recojo en Tienda';
  return '—';
}

/** Normaliza el valor de courier pedido/persistido a los únicos valores válidos. */
export function normalizeCarrier(value: unknown): 'shalom' | 'olva' | null {
  const v = String(value ?? '').trim().toLowerCase();
  return v === 'shalom' || v === 'olva' ? v : null;
}
