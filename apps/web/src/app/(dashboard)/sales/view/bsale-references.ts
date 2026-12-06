export interface ReferenceDisplay {
  text: string;
  copyValue: string | null;
  isFallback: boolean;
}

export interface BsaleSaleReferenceInput {
  bsaleDocumentId: number | null | undefined;
  serialNumber: string | null | undefined;
  correlativeLoaded?: boolean;
}

export interface DispatchReferenceInput {
  isPickup: boolean;
  shippingGuideNumber: string | null | undefined;
  shippingCarrier?: string | null | undefined;
}

/**
 * Extracts the real BSale document correlative (`serialNumber`) from the
 * `/api/sales/orders/:bsaleDocumentId/document` response, ignoring internal
 * `Doc #<id>` placeholders.
 */
export function extractBsaleSerialNumber(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const record = data as { serialNumber?: unknown; raw?: { serialNumber?: unknown } };
  const candidates = [record.raw?.serialNumber, record.serialNumber];
  for (const candidate of candidates) {
    const value = typeof candidate === 'string' ? candidate.trim() : '';
    if (value && !/^Doc\s*#/i.test(value)) {
      return value;
    }
  }
  return null;
}

/**
 * Formats the "Venta BSale" reference for the order detail view (S14).
 */
export function formatBsaleSaleReference(input: BsaleSaleReferenceInput): ReferenceDisplay {
  if (!input.bsaleDocumentId) {
    return {
      text: 'Sin comprobante emitido',
      copyValue: null,
      isFallback: true,
    };
  }

  const serial = extractBsaleSerialNumber({ serialNumber: input.serialNumber });
  if (serial) {
    return {
      text: serial,
      copyValue: serial,
      isFallback: false,
    };
  }

  if (input.correlativeLoaded === false) {
    return {
      text: 'Consultando correlativo…',
      copyValue: null,
      isFallback: true,
    };
  }

  return {
    text: 'Comprobante sin correlativo',
    copyValue: null,
    isFallback: true,
  };
}

function normalizeCarrierCode(carrier: string | null | undefined): string | null {
  const cleaned = typeof carrier === 'string' ? carrier.trim().toUpperCase() : '';
  if (!cleaned || cleaned === 'RECOJO') return null;
  return cleaned;
}

/**
 * Formats the "Despacho" reference for the order detail view (S14).
 * Uses the persisted courier guide (`shipping_guide_number`) + carrier (`OLVA` / `SHALOM`).
 */
export function formatDispatchReference(input: DispatchReferenceInput): ReferenceDisplay {
  const guide = typeof input.shippingGuideNumber === 'string' ? input.shippingGuideNumber.trim() : '';
  if (!guide) {
    return {
      text: input.isPickup ? 'No aplica' : 'Sin guía emitida',
      copyValue: null,
      isFallback: true,
    };
  }

  const carrier = normalizeCarrierCode(input.shippingCarrier);
  return {
    text: carrier ? `${guide} · ${carrier}` : guide,
    copyValue: guide,
    isFallback: false,
  };
}
