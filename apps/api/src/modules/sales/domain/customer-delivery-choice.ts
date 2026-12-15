import { findDeliveryPoint } from '../../delivery-points/delivery-points.catalog';

/**
 * P2–P5 — Elección de entrega del cliente capturada por el tema Shopify en la
 * pantalla intermedia pre-checkout (obligatoria) y registrada en la orden:
 *
 *  - P2: atributos del carrito que llegan en `note_attributes`
 *    (`delivery_mode`, `courier`, `branch_id`, `branch_name`,
 *    `branch_address`, `branch_department`).
 *  - P3: `shipping_address.address2` del checkout con el formato estricto
 *    acordado (`RECOJO EN TIENDA - LOS OLIVOS`, `OLVA - DOMICILIO`,
 *    `SHALOM - AGENCIA <ter_id> - <nombre>`, …).
 *
 * Precedencia (P5.3): atributos P2 > Address2 (P3) > AGENCIA de BSale.
 * Sin ninguna de las dos señales la elección es null y la ingesta se comporta
 * exactamente como siempre (regresión cero).
 *
 * Nota sobre Address2: solo se interpreta el formato estricto P3. Cualquier
 * otro texto (la "línea 2" normal de una dirección) se ignora — jamás alimenta
 * la detección de courier por texto libre.
 */

export type CustomerDeliveryMode = 'store_pickup' | 'home_delivery' | 'courier_branch';
export type CustomerDeliveryCourier = 'olva' | 'shalom';
export type CustomerDeliverySource = 'NOTE_ATTRIBUTES' | 'ADDRESS2';

export interface CustomerDeliveryChoice {
  deliveryMode: CustomerDeliveryMode;
  courier: CustomerDeliveryCourier | null;
  branchId: string | null;
  branchName: string | null;
  branchAddress: string | null;
  branchDepartment: string | null;
  source: CustomerDeliverySource;
}

export interface ResolvedCustomerDeliveryChoice {
  choice: CustomerDeliveryChoice | null;
  /** Address2 contradice los atributos P2 (P2.4): se marca, no se pisa. */
  conflict: boolean;
  /** true/false si hubo branch_id validado contra el catálogo; null si no aplica. */
  branchFound: boolean | null;
  rawAddress2: string | null;
  /**
   * Coordenadas del pin del mapa (solo domicilio): sufijo `| lat,lng` de
   * Address2. Null sin pin, con sufijo inválido o si el modo efectivo no es
   * domicilio.
   */
  deliveryLatitude: number | null;
  deliveryLongitude: number | null;
  /**
   * Instagram del cliente para coordinar la entrega. Precedencia: atributo
   * limpio `customer_instagram` del tema (cualquier modo) > tercer tramo de
   * Address2 (`| @handle`, solo domicilio) > respaldo `instagram_user`
   * (solo domicilio). Null si no lo dejó.
   */
  customerInstagram: string | null;
  /**
   * CP de envío del tema (`delivery_zip`): domicilio `000000`, agencia el CP
   * real o vacío, retiro vacío. Vacío → null, sin error.
   */
  deliveryZip: string | null;
  /**
   * Región de entrega del tema (`delivery_region`, código `PE-xxx`):
   * domicilio la elegida, agencia la de la agencia, retiro `PE-LMA`.
   * Vacío → null, sin error.
   */
  deliveryRegion: string | null;
}

export type NoteAttributesInput =
  | Array<{ name?: string | null; value?: string | null }>
  | Record<string, string | null | undefined>
  | null
  | undefined;

const DELIVERY_MODES: CustomerDeliveryMode[] = [
  'store_pickup',
  'home_delivery',
  'courier_branch',
];

function cleanText(value: unknown): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeKey(key: string): string {
  return key
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\s-]+/g, '_');
}

function attributesToMap(attrs: NoteAttributesInput): Map<string, string> {
  const map = new Map<string, string>();
  if (!attrs) return map;
  if (Array.isArray(attrs)) {
    for (const item of attrs) {
      if (!item?.name) continue;
      map.set(normalizeKey(String(item.name)), cleanText(item.value));
    }
  } else if (typeof attrs === 'object') {
    for (const [key, value] of Object.entries(attrs)) {
      map.set(normalizeKey(key), cleanText(value));
    }
  }
  return map;
}

function parseCourier(value: string | undefined): CustomerDeliveryCourier | null {
  const v = cleanText(value).toLowerCase();
  return v === 'olva' || v === 'shalom' ? v : null;
}

/** P2 — lee `note_attributes`. Sin `delivery_mode` válido → null. */
export function parseNoteAttributes(
  attrs: NoteAttributesInput,
): CustomerDeliveryChoice | null {
  const map = attributesToMap(attrs);
  const modeRaw = cleanText(map.get('delivery_mode')).toLowerCase();
  const mode = DELIVERY_MODES.find((m) => m === modeRaw);
  if (!mode) return null;
  const branchId = cleanText(map.get('branch_id')) || null;
  return {
    deliveryMode: mode,
    courier: parseCourier(map.get('courier')),
    branchId,
    branchName: cleanText(map.get('branch_name')) || null,
    branchAddress: cleanText(map.get('branch_address')) || null,
    branchDepartment: cleanText(map.get('branch_department')) || null,
    source: 'NOTE_ATTRIBUTES',
  };
}

function normalizeAddress2(raw: string): string {
  return raw
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s*-\s*/g, ' - ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * P3 — parser ESTRICTO de Address2. Solo los formatos de la tabla acordada;
 * cualquier otro texto devuelve null (hint vacío, sin error, flujo actual).
 */
export function parseAddress2Choice(
  raw: string | null | undefined,
): CustomerDeliveryChoice | null {
  const value = cleanText(raw);
  if (!value) return null;
  const normalized = normalizeAddress2(value);

  if (/^RECOJO EN TIENDA\b/.test(normalized)) {
    return {
      deliveryMode: 'store_pickup',
      courier: null,
      branchId: null,
      branchName: null,
      branchAddress: null,
      branchDepartment: null,
      source: 'ADDRESS2',
    };
  }

  const branchMatch = /^(OLVA|SHALOM) - AGENCIA\s+(\d+)(?:\s+-\s+(.+))?$/.exec(
    normalized,
  );
  if (branchMatch) {
    return {
      deliveryMode: 'courier_branch',
      courier: branchMatch[1].toLowerCase() as CustomerDeliveryCourier,
      branchId: branchMatch[2],
      branchName: branchMatch[3]?.trim() || null,
      branchAddress: null,
      branchDepartment: null,
      source: 'ADDRESS2',
    };
  }

  const homeMatch = /^(OLVA|SHALOM) - DOMICILIO\b/.test(normalized)
    ? normalized
    : null;
  if (homeMatch) {
    const courier = /^OLVA\b/.test(normalized) ? 'olva' : 'shalom';
    return {
      deliveryMode: 'home_delivery',
      courier: courier as CustomerDeliveryCourier,
      branchId: null,
      branchName: null,
      branchAddress: null,
      branchDepartment: null,
      source: 'ADDRESS2',
    };
  }

  return null;
}

/**
 * Pin de domicilio (tema vivo): Address2 puede traer el sufijo
 * `OLVA - DOMICILIO | -12.059938219964755,-77.0519256591797` cuando el
 * cliente dejó el pin en el mapa. Se parte por ` | `: el tramo 1 es el
 * formato P3 estricto y el tramo 2 son coordenadas decimales `lat,lng`
 * (precisión completa); un tercer tramo opcional (Instagram, ver abajo)
 * se ignora aquí. El sufijo SOLO vale en domicilio; cualquier otra
 * cosa devuelve null sin error (dirección escrita a mano).
 */
function parseAddress2PinCoordinates(
  raw: string | null | undefined,
): { latitude: number; longitude: number } | null {
  const value = cleanText(raw);
  if (!value || !value.includes('|')) return null;
  const segments = value.split('|').map((s) => s.trim());
  if (segments.length < 2 || segments.length > 3) return null;
  const [modePart, coordsPart] = segments;
  if (parseAddress2Choice(modePart)?.deliveryMode !== 'home_delivery') return null;
  const match = /^([+-]?\d+(?:\.\d+)?),([+-]?\d+(?:\.\d+)?)$/.exec(
    coordsPart.replace(/\s+/g, ''),
  );
  if (!match) return null;
  const latitude = Number(match[1]);
  const longitude = Number(match[2]);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  if (latitude === 0 && longitude === 0) return null;
  return { latitude, longitude };
}

/**
 * Instagram del cliente — tercer tramo opcional de Address2 en domicilio:
 * `OLVA - DOMICILIO | lat,lng | @handle`. Sin tercer tramo → null, sin error.
 * El campo completo nunca supera los 255 caracteres del checkout.
 */
function parseAddress2Instagram(raw: string | null | undefined): string | null {
  const value = cleanText(raw);
  if (!value || value.length > 255 || !value.includes('|')) return null;
  const segments = value.split('|').map((s) => s.trim());
  if (segments.length !== 3) return null;
  const match = /^@([A-Za-z0-9._]{1,30})$/.exec(segments[2]);
  return match ? `@${match[1]}` : null;
}

function cleanInstagramHandle(raw: string | undefined): string | null {
  const handle = cleanText(raw).replace(/^@/, '');
  return /^[A-Za-z0-9._]{1,30}$/.test(handle) ? `@${handle}` : null;
}

/** Respaldo: atributo `instagram_user` del pedido (mismo valor que el tramo 3). */
function parseInstagramAttribute(attrs: NoteAttributesInput): string | null {
  return cleanInstagramHandle(attributesToMap(attrs).get('instagram_user'));
}

/** Clave limpia del tema: atributo `customer_instagram` (con @ o vacío). */
function parseCustomerInstagramAttribute(attrs: NoteAttributesInput): string | null {
  return cleanInstagramHandle(attributesToMap(attrs).get('customer_instagram'));
}

function contradicts(
  fromNotes: CustomerDeliveryChoice,
  fromAddress2: CustomerDeliveryChoice,
): boolean {
  const notesPickup = fromNotes.deliveryMode === 'store_pickup';
  const addrPickup = fromAddress2.deliveryMode === 'store_pickup';
  if (notesPickup !== addrPickup) return true;
  if (
    fromNotes.courier &&
    fromAddress2.courier &&
    fromNotes.courier !== fromAddress2.courier
  ) {
    return true;
  }
  if (
    fromNotes.deliveryMode === 'courier_branch' &&
    fromAddress2.deliveryMode === 'courier_branch' &&
    fromNotes.branchId &&
    fromAddress2.branchId &&
    fromNotes.branchId !== fromAddress2.branchId
  ) {
    return true;
  }
  return false;
}

/**
 * Resuelve la elección final del cliente (P2 > P3) y la validación del branch
 * contra el catálogo vigente (P4.3): si el punto existe se rellenan los datos
 * faltantes; si ya no existe se CONSERVA toda la elección y branchFound=false
 * (la bandeja muestra el aviso; nunca descarte silencioso).
 */
export function resolveCustomerDeliveryChoice(input: {
  noteAttributes?: NoteAttributesInput;
  address2?: string | null;
}): ResolvedCustomerDeliveryChoice {
  const fromNotes = parseNoteAttributes(input.noteAttributes);
  const fromAddress2 = parseAddress2Choice(input.address2);
  const rawAddress2 = cleanText(input.address2) || null;

  const base = fromNotes ?? fromAddress2;
  const conflict =
    fromNotes !== null && fromAddress2 !== null
      ? contradicts(fromNotes, fromAddress2)
      : false;

  // Claves limpias del tema (aditivas): se leen directo de los atributos,
  // con o sin elección P2/P3. Vacío → null, sin error.
  const customerInstagramAttr = parseCustomerInstagramAttribute(input.noteAttributes);
  const attrMap = attributesToMap(input.noteAttributes);
  const deliveryZip = cleanText(attrMap.get('delivery_zip')) || null;
  const deliveryRegion = cleanText(attrMap.get('delivery_region')) || null;

  if (!base) {
    return {
      choice: null,
      conflict,
      branchFound: null,
      rawAddress2,
      deliveryLatitude: null,
      deliveryLongitude: null,
      customerInstagram: customerInstagramAttr,
      deliveryZip,
      deliveryRegion,
    };
  }

  let choice = base;
  let branchFound: boolean | null = null;
  if (
    base.deliveryMode === 'courier_branch' &&
    base.courier &&
    base.branchId
  ) {
    const point = findDeliveryPoint(base.courier, base.branchId);
    if (point) {
      branchFound = true;
      choice = {
        ...base,
        branchName: base.branchName ?? point.name,
        branchAddress: base.branchAddress ?? (point.address || null),
        branchDepartment: base.branchDepartment ?? (point.department || null),
      };
    } else {
      branchFound = false;
    }
  }

  // Pin del mapa: coordenadas solo si Address2 dice domicilio Y el modo
  // efectivo (el que manda) también es domicilio.
  const pin =
    choice.deliveryMode === 'home_delivery' &&
    fromAddress2?.deliveryMode === 'home_delivery'
      ? parseAddress2PinCoordinates(input.address2)
      : null;

  // Instagram: la clave limpia `customer_instagram` (cualquier modo) manda;
  // si no viene, tramo 3 de Address2 (solo si Address2 también dice
  // domicilio) con respaldo en `instagram_user`. Esos dos, solo domicilio.
  const customerInstagram =
    customerInstagramAttr ??
    (choice.deliveryMode === 'home_delivery'
      ? ((fromAddress2?.deliveryMode === 'home_delivery'
          ? parseAddress2Instagram(input.address2)
          : null) ?? parseInstagramAttribute(input.noteAttributes))
      : null);

  return {
    choice,
    conflict,
    branchFound,
    rawAddress2,
    deliveryLatitude: pin?.latitude ?? null,
    deliveryLongitude: pin?.longitude ?? null,
    customerInstagram,
    deliveryZip,
    deliveryRegion,
  };
}

/**
 * Hint de courier derivado de la elección (P3.2/P5.3): palabra del courier
 * para la cadena histórica (`customer_carrier_hint`). El dato estructurado
 * vive en sus propias columnas; esto solo alimenta la detección legada.
 */
export function deliveryChoiceCarrierHint(
  choice: CustomerDeliveryChoice | null,
): string | null {
  if (!choice?.courier) return null;
  return choice.courier.toUpperCase();
}
