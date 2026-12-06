/**
 * S3 — Delivery address for a BSale sale.
 *
 * BSale dynamic attributes have names (`DIRECCION`, `CIUDAD`), but operators
 * sometimes fill them with reversed semantics: `CIUDAD` contains the street
 * while `DIRECCION` contains the location ("Lima - Cercado de Lima"). Storing
 * values by attribute name alone produces a fragmented delivery address in
 * the sale and in Olva.
 *
 * This resolver never invents text. It identifies which value is the street
 * and which is the location, then composes `street, district, province`.
 * Without enough evidence it preserves the incoming attribute order.
 */

export interface BsaleAddressInput {
  /** DIRECCION value (or `doc.address`/`client.address`). */
  address?: string | null;
  /** CIUDAD/DISTRITO value (or `doc.city`/`client.city`). */
  district?: string | null;
}

export interface BsaleAddressParts {
  /** Street, urbanization or block line. */
  street: string | null;
  /** Location text exactly as received (for example "Lima / Los Olivos"). */
  districtRaw: string | null;
  /** Parsed district (for example "Los Olivos"). */
  district: string | null;
  /** Province/department when present in the source text. */
  province: string | null;
  /** Complete delivery line: "street, district, province". */
  deliveryAddress: string | null;
}

/** Peruvian departments used only to recognize location text. */
const PERU_REGIONS = new Set(
  [
    'AMAZONAS',
    'ANCASH',
    'APURIMAC',
    'AREQUIPA',
    'AYACUCHO',
    'CAJAMARCA',
    'CALLAO',
    'CUSCO',
    'HUANCAVELICA',
    'HUANUCO',
    'ICA',
    'JUNIN',
    'LA LIBERTAD',
    'LAMBAYEQUE',
    'LIMA',
    'LORETO',
    'MADRE DE DIOS',
    'MOQUEGUA',
    'PASCO',
    'PIURA',
    'PUNO',
    'SAN MARTIN',
    'TACNA',
    'TUMBES',
    'UCAYALI',
  ].map((region) => normalize(region)),
);

/** Street markers used by customers when writing an address. */
const STREET_MARKERS = new Set(
  [
    'AV',
    'AVDA',
    'AVENIDA',
    'JR',
    'JIRON',
    'CALLE',
    'CL',
    'PASAJE',
    'PSJ',
    'PJ',
    'URB',
    'URBANIZACION',
    'MZ',
    'MANZANA',
    'LOTE',
    'LT',
    'BLOCK',
    'BLOQUE',
    'SECTOR',
    'ASOC',
    'ASOCIACION',
    'COOP',
    'COOPERATIVA',
    'CARRETERA',
    'CARR',
    'PROLONGACION',
    'ALAMEDA',
    'OVALO',
    'PUEBLO',
    'AAHH',
    'AH',
  ].map((marker) => normalize(marker)),
);

/** Accent-free uppercase text for comparisons only. */
function normalize(value: unknown): string {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

/** Preserve the real text while collapsing repeated whitespace. */
function clean(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function tokens(value: string): string[] {
  return normalize(value)
    .replace(/[.,]/g, ' ')
    .split(' ')
    .filter(Boolean);
}

/** Whether the text describes a street, urbanization or block. */
export function looksLikeStreet(value?: string | null): boolean {
  const raw = clean(value);
  if (!raw) return false;
  const words = tokens(raw);
  if (words.length === 0) return false;

  if (STREET_MARKERS.has(words[0])) return true;

  // Example: "Los Olivos Mz. A Lt. 5" has a street marker and a number.
  const hasNumber = /\d/.test(raw);
  return hasNumber && words.some((word) => STREET_MARKERS.has(word));
}

/**
 * Split location text into district/province only when the source contains a
 * separator and at least one side is a known region. Otherwise keep the whole
 * source as district instead of inventing a split.
 */
function splitLocation(locationRaw: string): { district: string; province: string | null } {
  const match = locationRaw.match(/^(.*?)\s*[-/–—]\s*(.*)$/s);
  if (!match) return { district: locationRaw, province: null };

  const left = clean(match[1]);
  const right = clean(match[2]);
  if (!left || !right) return { district: locationRaw, province: null };

  const leftIsRegion = PERU_REGIONS.has(normalize(left));
  const rightIsRegion = PERU_REGIONS.has(normalize(right));

  // "Lima - Cercado de Lima" / "Lima / Los Olivos" -> district, province.
  if (leftIsRegion && !rightIsRegion) return { district: right, province: left };
  if (rightIsRegion && !leftIsRegion) return { district: left, province: right };
  if (leftIsRegion && rightIsRegion) return { district: right, province: left };

  return { district: locationRaw, province: null };
}

function joinDeliveryAddress(
  street: string | null,
  district: string | null,
  province: string | null,
): string | null {
  const parts: string[] = [];
  const seen = new Set<string>();
  for (const part of [street, district, province]) {
    const text = clean(part);
    if (!text) continue;
    const key = normalize(text);
    if (seen.has(key)) continue;
    seen.add(key);
    parts.push(text);
  }
  return parts.length > 0 ? parts.join(', ') : null;
}

/**
 * Resolve a BSale delivery address from the two raw values. Reversed semantics
 * are applied only with evidence: `district` looks like a street and `address`
 * does not. The input values are never mutated.
 */
export function resolveBsaleAddress(input: BsaleAddressInput = {}): BsaleAddressParts {
  const addressRaw = clean(input.address);
  const districtRawInput = clean(input.district);

  const swap =
    Boolean(districtRawInput) &&
    looksLikeStreet(districtRawInput) &&
    !looksLikeStreet(addressRaw);

  const street = clean(swap ? districtRawInput : addressRaw) || null;
  const locationRaw = clean(swap ? addressRaw : districtRawInput) || null;

  if (!street && !locationRaw) {
    return {
      street: null,
      districtRaw: null,
      district: null,
      province: null,
      deliveryAddress: null,
    };
  }

  if (!locationRaw) {
    return {
      street,
      districtRaw: null,
      district: null,
      province: null,
      deliveryAddress: joinDeliveryAddress(street, null, null),
    };
  }

  const { district, province } = splitLocation(locationRaw);
  return {
    street,
    districtRaw: locationRaw,
    district,
    province,
    deliveryAddress: joinDeliveryAddress(street, district, province),
  };
}
