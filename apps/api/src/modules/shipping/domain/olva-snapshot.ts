export interface OlvaPersistedSnapshot {
  trackingNumber: string | null;
  status: string | null;
  statusLabel: string | null;
  estimatedDelivery: string | null;
  events: Array<{ at: string | null; description: string; location: string | null }>;
  source: string;
  syncedAt: string | null;
}

/**
 * Snapshot de seguimiento Olva persistido (`shipping_tracking_snapshot`)
 * cuando la courier no responde en vivo: jamás inventa eventos; solo sirve
 * lo que la extensión `FUSE × Olva` sincronizó antes.
 */
export function parsePersistedOlvaSnapshot(raw: unknown): OlvaPersistedSnapshot | null {
  if (!raw) return null;
  let obj: any = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const events = (Array.isArray(obj.events) ? obj.events : [])
    .map((e: any) => ({
      at:
        typeof e?.at === 'string'
          ? e.at
          : typeof e?.timestamp === 'string'
            ? e.timestamp
            : null,
      description: String(e?.description ?? '').trim(),
      location: typeof e?.location === 'string' && e.location.trim() ? e.location.trim() : null,
    }))
    .filter((e: any) => e.description);
  const status = typeof obj.status === 'string' && obj.status.trim() ? obj.status.trim() : null;
  const statusLabel =
    typeof obj.statusLabel === 'string' && obj.statusLabel.trim()
      ? obj.statusLabel.trim()
      : status;
  if (events.length === 0 && !status && !statusLabel) return null;
  return {
    trackingNumber:
      typeof obj.trackingNumber === 'string' && obj.trackingNumber.trim()
        ? obj.trackingNumber.trim()
        : null,
    status,
    statusLabel,
    estimatedDelivery: typeof obj.estimatedDelivery === 'string' ? obj.estimatedDelivery : null,
    events,
    source:
      typeof obj.source === 'string' && obj.source.trim()
        ? obj.source.trim()
        : 'fuse_x_olva_extension',
    syncedAt: typeof obj.syncedAt === 'string' ? obj.syncedAt : null,
  };
}
