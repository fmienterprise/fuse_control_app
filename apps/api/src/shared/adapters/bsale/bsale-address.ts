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
    'CUZCO',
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

/**
 * Provinces and canonical towns of the Lima Region ("Lima Provincias"), which
 * are classified as Provincia shipments even though their department is "Lima".
 */
const LIMA_PROVINCIAS = new Set(
  [
    'BARRANCA',
    'CAJATAMBO',
    'CANTA',
    'CANETE',
    'HUARAL',
    'HUAROCHIRI',
    'HUAURA',
    'OYON',
    'YAUYOS',
    'HUACHO',
    'CHANCAY',
    'PARAMONGA',
    'PATIVILCA',
    'SUPE',
    'SUPE PUERTO',
    'PUERTO SUPE',
    'MALA',
    'ASIA',
    'IMPERIAL',
    'SAN VICENTE DE CANETE',
    'MATUCANA',
  ].map((name) => normalize(name)),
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

type SplitSeparator = '/' | ',' | 'dash';

/** Strip balanced outer parentheses wrapping the entire location string. */
function stripOuterParens(value: string): string {
  let result = clean(value);
  while (result.startsWith('(') && result.endsWith(')')) {
    let depth = 0;
    let wrapsWhole = true;
    for (let i = 0; i < result.length; i += 1) {
      if (result[i] === '(') depth += 1;
      else if (result[i] === ')') depth -= 1;
      if (depth === 0 && i < result.length - 1) {
        wrapsWhole = false;
        break;
      }
    }
    if (!wrapsWhole || depth !== 0) break;
    const inner = clean(result.slice(1, -1));
    if (!inner) break;
    result = inner;
  }
  return result;
}

function isLimaProvinciaSegment(segment: string): boolean {
  const candidates = segment
    .split(/[()–—/-]/)
    .map((part) =>
      normalize(part)
        .replace(/^(?:PROVINCIA|DISTRITO)\s+DE\s+/, '')
        .trim(),
    )
    .filter(Boolean);
  return candidates.some((candidate) => LIMA_PROVINCIAS.has(candidate));
}

function hasLeadingRegionPath(value: string): boolean {
  const unwrapped = stripOuterParens(value);
  const match = unwrapped.match(/^([^,/–—-]+?)\s*(?:\/|,|(?:\s+[-–—]\s*|\s*[-–—]\s+))\s*.+$/s);
  if (!match) return false;
  return PERU_REGIONS.has(normalize(match[1]));
}

/** Whether the text describes a street, urbanization or block. */
export function looksLikeStreet(value?: string | null): boolean {
  const raw = clean(value);
  if (!raw) return false;
  if (hasLeadingRegionPath(raw)) return false;

  const words = tokens(raw);
  if (words.length === 0) return false;

  // "Pueblo Libre" is a district in Lima, not a street marker ("Pueblo Joven").
  const effectiveWords =
    words[0] === 'PUEBLO' && words[1] === 'LIBRE' ? words.slice(2) : words;
  if (effectiveWords.length === 0) return false;

  if (STREET_MARKERS.has(effectiveWords[0])) return true;

  // Example: "Los Olivos Mz. A Lt. 5" has a street marker and a number.
  const hasNumber = /\d/.test(raw);
  return hasNumber && effectiveWords.some((word) => STREET_MARKERS.has(word));
}

function resolveRegionFromSegments(
  segments: string[],
  separator: SplitSeparator,
): { district: string; province: string } | null {
  if (segments.length < 2) return null;

  const first = segments[0];
  const last = segments[segments.length - 1];
  const firstIsRegion = PERU_REGIONS.has(normalize(first));
  const lastIsRegion = PERU_REGIONS.has(normalize(last));

  let regionIndex = -1;
  if (firstIsRegion && !lastIsRegion) {
    regionIndex = 0;
  } else if (lastIsRegion && !firstIsRegion) {
    regionIndex = segments.length - 1;
  } else if (firstIsRegion && lastIsRegion) {
    // Comma-separated locations follow "district, department"; slash/dash paths
    // follow "department / district".
    regionIndex = separator === ',' ? segments.length - 1 : 0;
  } else {
    return null;
  }

  const matchedRegion = segments[regionIndex];
  const matchedRegionKey = normalize(matchedRegion);

  const remaining: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < segments.length; i += 1) {
    if (i === regionIndex) continue;
    const seg = segments[i];
    const key = normalize(seg);
    if (!key || key === matchedRegionKey || seen.has(key)) continue;
    seen.add(key);
    remaining.push(seg);
  }

  // When every segment repeats the matched region (e.g. "Tacna, Tacna"), keep
  // the counterpart segment as district.
  if (remaining.length === 0) {
    const fallbackIndex = regionIndex === 0 ? segments.length - 1 : 0;
    remaining.push(segments[fallbackIndex]);
  }

  const isLimaProvincia =
    matchedRegionKey === 'LIMA' && remaining.some((seg) => isLimaProvinciaSegment(seg));

  return {
    district: remaining.join(', '),
    province: isLimaProvincia ? 'Lima Provincias' : matchedRegion,
  };
}

/**
 * Split location text into district/province only when the source contains a
 * separator and a boundary segment is a known Peruvian region. Otherwise keep
 * the whole source as district instead of inventing a split.
 */
function splitLocation(locationRaw: string): { district: string; province: string | null } {
  const unwrapped = stripOuterParens(locationRaw);
  const candidates: Array<{ segments: string[]; separator: SplitSeparator }> = [];

  if (unwrapped.includes('/')) {
    candidates.push({
      segments: unwrapped.split(/\s*\/\s*/).map(clean).filter(Boolean),
      separator: '/',
    });
  }

  if (unwrapped.includes(',')) {
    candidates.push({
      segments: unwrapped.split(/\s*,\s*/).map(clean).filter(Boolean),
      separator: ',',
    });
  }

  // Prefer dash separators with whitespace on at least one side so hyphenated
  // district names like "Ate-Vitarte" stay intact.
  if (/(?:\s+[-–—]\s*|\s*[-–—]\s+)/.test(unwrapped)) {
    candidates.push({
      segments: unwrapped.split(/(?:\s+[-–—]\s*|\s*[-–—]\s+)/).map(clean).filter(Boolean),
      separator: 'dash',
    });
  }

  // Fallback for tight dashes without surrounding spaces (e.g. "Lima-Los Olivos").
  if (/[-–—]/.test(unwrapped)) {
    const firstMatch = unwrapped.match(/^(.*?)\s*[-–—]\s*(.*)$/s);
    if (firstMatch) {
      const left = clean(firstMatch[1]);
      const right = clean(firstMatch[2]);
      if (left && right) {
        candidates.push({ segments: [left, right], separator: 'dash' });
      }
    }
    const lastMatch = unwrapped.match(/^(.*)\s*[-–—]\s*(.*?)$/s);
    if (lastMatch) {
      const left = clean(lastMatch[1]);
      const right = clean(lastMatch[2]);
      if (left && right) {
        candidates.push({ segments: [left, right], separator: 'dash' });
      }
    }
  }

  for (const candidate of candidates) {
    const resolved = resolveRegionFromSegments(candidate.segments, candidate.separator);
    if (resolved) return resolved;
  }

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
