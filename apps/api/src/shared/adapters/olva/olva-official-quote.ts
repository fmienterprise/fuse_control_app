/**
 * T28 — Cotizador REAL de Olva para FUSE.
 *
 * El cotizador documentado en el módulo 3 (`POST /v1/shipments/quote` sobre
 * api.tracking-peru.com) NO es alcanzable desde FUSE: responde
 * `{"error":{"code":"unauthorized","message":"falta X-API-Key"}}` (HTTP 401)
 * y no existe ninguna clave X-API-Key en el repositorio ni en el entorno
 * (verificado en vivo 2026-11-24). FUSE jamás sustituye esa respuesta por
 * una tarifa inventada.
 *
 * El cotizador OFICIAL y público de Olva es el de su propia web
 * (`https://www.olvacourier.com/cotizar/`, analisis/flujos-envios-recojos-
 * tarifas.md §«Cotizador oficial»): la página carga el catálogo de ubigeos
 * con `action=olva_get_ubigeos` y cotiza con `action=olva_calculate_shipping`
 * vía `POST /wp-admin/admin-ajax.php` (sin autenticación). FUSE usa ESOS
 * mismos endpoints oficiales con los ubigeos reales de origen y destino.
 *
 * Respuesta real (verificada en vivo): {"success":true,"data":{"status":true,
 * "amount":"17.61","excess_weight":0,"delivery_type":"D"}}.
 */

/** Endpoint oficial del cotizador de Olva (WordPress AJAX de olvacourier.com). */
export const OLVA_OFFICIAL_QUOTE_URL =
  process.env.OLVA_QUOTE_URL || 'https://www.olvacourier.com/wp-admin/admin-ajax.php';

/**
 * Origen por defecto de la cotización Olva de FUSE:
 * Independencia (`150112` del catálogo INEI de Olva), donde FUSE registra sus
 * envíos en Olva Lima (en lugar de Lurín `150119`).
 */
export const FUSE_OLVA_ORIGIN_UBIGEO = '150112';

export interface OlvaOfficialQuoteInput {
  originUbigeo: string;
  destinationUbigeo: string;
  weightKg?: number;
  lengthCm?: number;
  widthCm?: number;
  heightCm?: number;
  /** D = entrega a domicilio · O = tienda/agente (valores del cotizador oficial). */
  deliveryType?: 'D' | 'O';
  /** 1 = Documentos · 2 = Paquetes (valores de olvacourier.com/cotizar/). */
  shipmentType?: '1' | '2';
  /** true por defecto, igual que olvacourier.com/cotizar/ (tarifa socio/online). */
  partnerRate?: boolean;
}

export interface OlvaOfficialQuoteResult {
  amountPen: number;
  deliveryType: 'D' | 'O';
  originUbigeo: string;
  destinationUbigeo: string;
  /** Fuente real de la cifra (nunca una tabla interna). */
  source: string;
}

/**
 * Cotiza el flete con el cotizador OFICIAL de Olva.
 * Lanza con el error VERBATIM de la courier cuando no se puede cotizar:
 * el llamador debe dejar la cotización pendiente, nunca inventar un precio.
 */
export async function quoteOlvaOfficial(
  input: OlvaOfficialQuoteInput,
  fetchImpl: typeof fetch = fetch,
): Promise<OlvaOfficialQuoteResult> {
  const origin = String(input.originUbigeo ?? '').trim();
  const destination = String(input.destinationUbigeo ?? '').trim();
  if (!origin || !destination) {
    throw new Error(
      'OLVA_QUOTE_NO_UBIGEO: faltan ubigeos reales de origen y destino para cotizar.',
    );
  }

  const deliveryType: 'D' | 'O' = input.deliveryType === 'O' ? 'O' : 'D';
  const shipmentType: '1' | '2' = input.shipmentType === '1' ? '1' : '2';
  const isDoc = shipmentType === '1';
  const form = new URLSearchParams();
  form.set('action', 'olva_calculate_shipping');
  form.set('partner_rate', input.partnerRate === false ? 'false' : 'true');
  form.set('ubigeo_code_origin', origin);
  form.set('ubigeo_code_destiny', destination);
  form.set('delivery_type', deliveryType);
  form.set('shipment_type', shipmentType);
  form.set('weight', String(input.weightKg ?? (isDoc ? 0.2 : 0.6)));
  form.set('length', String(input.lengthCm ?? (isDoc ? 0 : 30)));
  form.set('width', String(input.widthCm ?? (isDoc ? 0 : 25)));
  form.set('height', String(input.heightCm ?? (isDoc ? 0 : 8)));

  let res: Response;
  try {
    res = await fetchImpl(OLVA_OFFICIAL_QUOTE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'User-Agent': 'FUSE-Control-App/1.0',
      },
      body: form.toString(),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err: any) {
    throw new Error(`OLVA_QUOTE_UNREACHABLE: ${err?.message ?? String(err)}`);
  }

  const text = await res.text().catch(() => '');
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(
      `OLVA_QUOTE_BAD_RESPONSE: HTTP ${res.status} → ${text.slice(0, 300)}`,
    );
  }

  const amount = Number(json?.data?.amount);
  if (!res.ok || json?.success !== true || json?.data?.status !== true || !Number.isFinite(amount)) {
    throw new Error(
      `OLVA_QUOTE_FAILED: HTTP ${res.status} → ${text.slice(0, 300)}`,
    );
  }

  return {
    amountPen: Math.round(amount * 100) / 100,
    deliveryType,
    originUbigeo: origin,
    destinationUbigeo: destination,
    source: 'https://www.olvacourier.com/cotizar/ (olva_calculate_shipping)',
  };
}
