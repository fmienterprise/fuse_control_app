/**
 * Auditoría L17 hallazgo HIGH #1 — ALCANCE OLVA LIMA/CALLAO en el DOMINIO.
 *
 * La regla vivía SOLO en `apps/web …/sales/view/page.tsx`
 * (`shouldRestrictOlvaToLimaCallao`, líneas 500-521): el navegador filtraba
 * el dropdown de distritos pero `POST /shipping/quote` y `confirm-quote`
 * aceptaban cualquier destino. Este módulo posee la regla (port VERBATIM de
 * los literales del front — la fuente de verdad) y la expone como contrato
 * server-owned `olvaScope: 'lima_callao' | 'national'`.
 *
 * Fuentes portadas (líneas verificadas en page.tsx / sales-view-helpers.ts):
 *   · `normalizeUbigeoToken`            page.tsx:485-491
 *   · `isLimaOrCallaoMetroUbigeo`       page.tsx:492-499
 *   · `shouldRestrictOlvaToLimaCallao`  page.tsx:500-521
 *   · `isProvinciaDestination`          sales-view-helpers.ts:911-945
 *   · `resolvePreselectedZona`          sales-view-helpers.ts:976-981
 *
 * Módulo puro: datos + consultas. Sin I/O, sin Nest, sin Prisma, sin
 * excepciones — lo indeterminado se devuelve `null` y el flujo decide.
 */

/** Alcance geográfico Olva devuelto por el servidor (contrato V2). */
export type OlvaScope = 'lima_callao' | 'national';

/** Parámetros EXACTOS de `shouldRestrictOlvaToLimaCallao` del front. */
export interface OlvaScopeParams {
  envioCarrier: string;
  effectiveBulto: string;
  shippingServiceVariantId: number | null | undefined;
  /** Zona de la ficha: 'lima' | 'provincia' (null cuando aún no hay ficha). */
  fichaZona: string | null | undefined;
}

/** Destino resuelto contra el que se evalúa la cobertura. */
export interface OlvaDestinationInput {
  /** Código UBIGEO de 6 dígitos (p. ej. `150112`). */
  ubigeoCode?: string | null;
  /** Departamento del catálogo oficial de Olva. */
  department?: string | null;
  /** Provincia del catálogo oficial de Olva. */
  province?: string | null;
}

/** page.tsx:485-491 — recorte, mayúsculas y acentos fuera (verbatim). */
export function normalizeUbigeoToken(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toUpperCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');
}

/**
 * page.tsx:492-499 — ¿el distrito del catálogo Olva cae en Lima Metropolitana
 * o Callao? (verbatim: LIMA → provincia LIMA o CALLAO; CALLAO → provincia
 * CALLAO; cualquier otro departamento, no).
 */
export function isLimaCallaoMetroUbigeo(u: {
  department?: unknown;
  province?: unknown;
}): boolean {
  const dept = normalizeUbigeoToken(u.department);
  const prov = normalizeUbigeoToken(u.province);
  if (dept === 'LIMA') return prov === 'LIMA' || prov === 'CALLAO';
  if (dept === 'CALLAO') return prov === 'CALLAO';
  return false;
}

/**
 * Misma cobertura a nivel de CÓDIGO UBIGEO cuando el catálogo no está a mano:
 * provincia Lima = `1501xx`, provincia Callao = `0701xx` (las únicas cuyo
 * par departamento·provincia pasa `isLimaCallaoMetroUbigeo`). Un código que
 * no sea un UBIGEO peruano de 6 dígitos NUNCA se asume en cobertura.
 */
export function isLimaCallaoMetroUbigeoCode(ubigeoCode: unknown): boolean {
  const code = String(ubigeoCode ?? '').trim();
  return /^1501\d{2}$/.test(code) || /^0701\d{2}$/.test(code);
}

/**
 * page.tsx:500-521 — REGLA DE RESTRICCIÓN (verbatim):
 *   · carrier ≠ olva o bulto fuera de {sobre, caja_xs, caja_s, caja_m} → false;
 *   · método de Shopify 454 (Envío Provincia) → false (cobertura nacional);
 *   · método 453 (Envío Lima/Callao) → true salvo que la ficha sea 'provincia';
 *   · sin método → true SOLO cuando la ficha es 'lima'.
 */
export function shouldRestrictOlvaToLimaCallao(params: OlvaScopeParams): boolean {
  const validBulto =
    params.effectiveBulto === 'sobre' ||
    params.effectiveBulto === 'caja_xs' ||
    params.effectiveBulto === 'caja_s' ||
    params.effectiveBulto === 'caja_m';
  if (params.envioCarrier !== 'olva' || !validBulto) return false;
  if (params.shippingServiceVariantId === 454) return false;
  if (params.shippingServiceVariantId === 453) return params.fichaZona !== 'provincia';
  return params.fichaZona === 'lima';
}

/** Traduce la regla al contrato del DTO: `lima_callao` restringe, `national` no. */
export function olvaScopeFor(params: OlvaScopeParams): OlvaScope {
  return shouldRestrictOlvaToLimaCallao(params) ? 'lima_callao' : 'national';
}

/**
 * ¿El destino resuelto queda dentro de la cobertura Lima/Callao?
 *   · con departamento+provincia (catálogo Olva) manda `isLimaCallaoMetroUbigeo`;
 *   · sin texto se usa el código UBIGEO;
 *   · sin ninguna evidencia → `null` (indeterminado: el flujo decide y nunca
 *     inventa cobertura).
 */
export function olvaDestinationInScope(destination: OlvaDestinationInput): boolean | null {
  const department = String(destination.department ?? '').trim();
  const province = String(destination.province ?? '').trim();
  if (department && province) return isLimaCallaoMetroUbigeo({ department, province });
  const code = String(destination.ubigeoCode ?? '').trim();
  if (code) return isLimaCallaoMetroUbigeoCode(code);
  return null;
}

/**
 * Texto honesto del 400 cuando el destino queda fuera de cobertura
 * (convención de mensajes del backend: prefijo de código + destino real).
 */
export function olvaScopeRejectMessage(destinationLabel: string): string {
  return `OLVA_SCOPE_LIMA_CALLAO: el destino «${destinationLabel}» queda fuera de la cobertura Lima/Callao de Olva; con zona 'lima' solo se admiten distritos de Lima y Callao.`;
}

// ---------------------------------------------------------------------------
// Zona preseleccionada de la ficha (port de sales-view-helpers.ts) — alimenta
// `fichaZona` en el DTO del pedido ANTES de que exista una cotización.
// ---------------------------------------------------------------------------

const PERU_PROVINCE_DEPARTMENTS = new Set<string>([
  'amazonas',
  'ancash',
  'apurimac',
  'arequipa',
  'ayacucho',
  'cajamarca',
  'cusco',
  'cuzco',
  'huancavelica',
  'huanuco',
  'ica',
  'junin',
  'la libertad',
  'lambayeque',
  'loreto',
  'madre de dios',
  'moquegua',
  'pasco',
  'piura',
  'puno',
  'san martin',
  'tacna',
  'tumbes',
  'ucayali',
]);

const LIMA_PROVINCIAS_TOKENS = new Set<string>([
  'barranca',
  'cajatambo',
  'canta',
  'canete',
  'huaral',
  'huarochiri',
  'huaura',
  'oyon',
  'yauyos',
  'huacho',
  'chancay',
  'paramonga',
  'pativilca',
  'supe',
  'mala',
  'imperial',
  'san vicente de canete',
  'matucana',
]);

function normalizeLocationValue(raw?: string | null): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

function isLimaOrCallaoProvinceLabel(normalized: string): boolean {
  if (normalized === 'lima' || normalized === 'callao') return true;
  if (/^lima\s*\((provincia|departamento)\)$/.test(normalized)) return true;
  if (
    normalized === 'lima metropolitana' ||
    normalized === 'provincia constitucional del callao'
  ) {
    return true;
  }
  return false;
}

function extractLocationSegments(raw?: string | null): string[] {
  const normalized = normalizeLocationValue(raw);
  if (!normalized) return [];
  return normalized
    .split(/[/,\-–—·;|()]+/)
    .map((segment) => segment.replace(/^[.\s]+|[.\s]+$/g, '').replace(/\s+/g, ' '))
    .filter(Boolean);
}

export interface DestinationOrderInput {
  shippingServiceVariantId?: number | null;
  customerProvince?: string | null;
  customerDistrict?: string | null;
  deliveryBranchDepartment?: string | null;
}

export interface CarrierPreselectionOrderInput {
  shippingCarrier?: string | null;
  customerCarrierHint?: string | null;
  shippingServiceVariantId?: number | null;
}

/**
 * sales-view-helpers.ts:953-974 — courier preseleccionado del pedido (verbatim,
 * sin la prioridad de `shipmentPreferredCarrier` que vive en el satélite de
 * envíos y no forma parte del DTO de detalle):
 *   1. courier persistido en la orden · 2) hint del cliente ·
 *   3) método de Shopify 454 → Shalom, resto → Olva.
 * Es la raíz de la regla de alcance: decide si este pedido es OLVA.
 */
export function resolvePreselectedCarrier(
  order: CarrierPreselectionOrderInput,
  shipmentPreferredCarrier?: string | null,
): 'shalom' | 'olva' {
  const preferred = String(shipmentPreferredCarrier ?? '').trim().toLowerCase();
  if (preferred === 'shalom' || preferred === 'olva') return preferred;

  const persisted = String(order.shippingCarrier ?? '').trim().toLowerCase();
  if (persisted === 'shalom' || persisted === 'olva') return persisted;

  const hint = String(order.customerCarrierHint ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');
  if (/\bshalom\b/.test(hint)) return 'shalom';
  if (/\bolva\b/.test(hint)) return 'olva';

  return order.shippingServiceVariantId === 454 ? 'shalom' : 'olva';
}

/**
 * sales-view-helpers.ts:911-945 — ¿el destino es «Envío a Provincia»?
 * (verbatim: método 454 → true; etiquetas de provincia fuera de Lima/Callao →
 * true; «lima provincias» y departamentos/tokens de provincia escritos en el
 * distrito → true; Lima Metropolitana y Callao → false).
 */
export function isProvinciaDestination(
  order: DestinationOrderInput,
  destinationProvince?: string | null,
): boolean {
  if (order.shippingServiceVariantId === 454) return true;

  const provinceCandidates = [
    order.customerProvince,
    order.deliveryBranchDepartment,
    destinationProvince,
  ];

  let isExplicitLimaMetro = false;

  for (const candidate of provinceCandidates) {
    const normalized = normalizeLocationValue(candidate);
    if (!normalized) continue;
    if (normalized === 'lima provincias') return true;
    if (normalized === 'lima metropolitana') {
      isExplicitLimaMetro = true;
      continue;
    }
    if (!isLimaOrCallaoProvinceLabel(normalized)) return true;
  }

  const districtSegments = extractLocationSegments(order.customerDistrict);
  for (const segment of districtSegments) {
    if (segment === 'lima provincias') return true;
    if (PERU_PROVINCE_DEPARTMENTS.has(segment)) return true;
    if (!isExplicitLimaMetro && LIMA_PROVINCIAS_TOKENS.has(segment)) return true;
  }

  return false;
}

/**
 * sales-view-helpers.ts:976-981 — zona preseleccionada de la ficha:
 * provincia → 'provincia', Lima/Callao (o sin datos) → 'lima' (verbatim).
 */
export function resolvePreselectedZona(
  order: DestinationOrderInput,
  destinationProvince?: string | null,
): 'lima' | 'provincia' {
  return isProvinciaDestination(order, destinationProvince) ? 'provincia' : 'lima';
}
