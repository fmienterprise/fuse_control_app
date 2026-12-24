/** Estados de la courier → etiqueta de negocio (es-PE). */
export const TRACKING_STATUS_LABELS: Record<string, string> = {
  registered: 'Registrado en la courier',
  at_origin: 'En la agencia de origen',
  in_transit: 'En camino al destino',
  at_destination: 'Llegó a la agencia de destino',
  out_for_delivery: 'En reparto',
  delivered: 'Entregado',
  returned: 'Devuelto al remitente',
  held: 'Retenido en la courier',
};

/**
 * Estado en TEXTO del portal Shalom (es-PE, p. ej. «EN TRÁNSITO», «LLEGO A
 * AGENCIA DESTINO») → etiqueta de negocio. Es una traducción del texto REAL
 * de la courier: jamás un estado inventado.
 */
export const SHALOM_STATUS_LABELS: Array<[RegExp, string]> = [
  [/ENTREGADO|ENTREGA EXITOSA|ENTREGA CONFORME/i, 'Entregado'],
  [/RETEN|BLOQUE|ANULAD|CANCELAD/i, 'Retenido en la courier'],
  [/REPARTO|PARA ENTREGA/i, 'En reparto'],
  [/EN.?RUTA|TR[AÁ]NSITO|DESPACHAD|EN CAMINO|TRASLADO/i, 'En camino al destino'],
  [/LLEG[OÓ]|LLEGADA|AGENCIA DESTINO|DESTINO/i, 'Llegó a la agencia de destino'],
  [/ORIGEN|RECEPCI[OÓ]N|INGRESO|RECOJO/i, 'En la agencia de origen'],
  [/REGISTR|EMITID|CREAD|INGRESADO/i, 'Registrado en la courier'],
];

export function shalomStatusLabel(
  status: string | null,
  events: Array<{ description: string }>,
): string | null {
  const raw = String(status ?? '').trim();
  if (raw) {
    const hit = SHALOM_STATUS_LABELS.find(([re]) => re.test(raw));
    if (hit) return hit[1];
  }
  if (raw) return raw;
  return events.length > 0 ? events[events.length - 1].description : null;
}

/** Etiqueta de negocio (es-PE) para el estado crudo de Olva. */
export function olvaStatusLabel(
  status: string | null | undefined,
  statusRaw?: string | null,
): string | null {
  const statusKey = String(status || '').toLowerCase();
  return (
    TRACKING_STATUS_LABELS[statusKey] ||
    (typeof statusRaw === 'string' ? statusRaw : status ?? null)
  );
}

/** Eventos crudos de la courier → eventos de la tarjeta (solo descripciones reales). */
export function normalizeTrackingEvents(
  rawEvents: unknown,
): Array<{ at: string | null; description: string; location: string | null }> {
  const events: any[] = Array.isArray(rawEvents) ? rawEvents : [];
  return events
    .map((e: any) => ({
      at: typeof e?.timestamp === 'string' ? e.timestamp : null,
      description: String(e?.description || '').trim(),
      location: typeof e?.location === 'string' && e.location ? e.location : null,
    }))
    .filter((e) => e.description);
}
