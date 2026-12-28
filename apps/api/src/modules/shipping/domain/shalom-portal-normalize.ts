import {
  describeShape,
  unwrapData,
} from '../../../shared/adapters/shalom/shalom-shipping.adapter';

/**
 * Normalizadores PUROS de las respuestas del portal Shalom (T25 / T26).
 *
 * Fuente REAL: `GET /service-orders/shipments/tracking` (lista en tránsito),
 * `GET /service-orders/shipments/history` y `POST /web/rastrea/estados`. Si
 * la guía NO está en la lista, o el portal no devuelve fechas/estados, el
 * resultado es un vacío honesto: la vista oculta la tarjeta. CERO eventos
 * inventados. Estas funciones no tocan red ni sesión: solo traducen la
 * forma de la respuesta a los eventos+fechas de UNA guía.
 */

/** Claves de guía / OSE que usa el portal en sus listas. */
const GUIDE_KEY_RE = /(guia|guide|tracking[_-]?number|nro[_-]?guia)/i;
const OSE_KEY_RE = /ose/i;

/** Texto comparable: sin puntuación ni mayúsculas («105008301» == "#105008301"). */
function normalize(value: unknown): string {
  return String(value ?? '')
    .replace(/[^\dA-Za-z]/g, '')
    .toLowerCase();
}
/** Recorre el JSON y junta todos los objetos (máx. 10 niveles). */
function collectObjects(node: unknown, depth = 0, out: any[] = []): any[] {
  if (!node || depth > 10) return out;
  if (Array.isArray(node)) {
    for (const item of node) collectObjects(item, depth + 1, out);
    return out;
  }
  if (typeof node === 'object') {
    out.push(node);
    for (const value of Object.values(node as Record<string, unknown>)) {
      if (value && typeof value === 'object') collectObjects(value, depth + 1, out);
    }
  }
  return out;
}

/** ¿Este objeto (o alguno debajo) nombra la guía pedida? */
function mentionsGuide(node: unknown, guide: string): boolean {
  const norm = normalize(guide);
  if (!norm) return false;
  for (const obj of collectObjects(node)) {
    for (const [key, value] of Object.entries(obj)) {
      if (value === null || value === undefined) continue;
      if (GUIDE_KEY_RE.test(key) && normalize(value) === norm) return true;
    }
  }
  return false;
}

/** OSE id (numérico) dentro del árbol indicado. */
function findOse(node: unknown): number | null {
  for (const obj of collectObjects(node)) {
    for (const [key, value] of Object.entries(obj)) {
      if (OSE_KEY_RE.test(key) && /^\d+$/.test(String(value ?? '').trim())) {
        return Number(value);
      }
    }
  }
  return null;
}

/** Busca en toda la respuesta el OSE id de la guía indicada. */
export function findOseIdForGuide(payload: unknown, guide: string): number | null {
  for (const obj of collectObjects(payload)) {
    // El registro que nombra la guía es el que porta su OSE id
    if (mentionsGuide(obj, guide)) {
      const ose = findOse(obj);
      if (ose !== null) return ose;
    }
  }
  return null;
}

export interface ShalomTrackingEvent {
  at: string | null;
  description: string;
  location: string | null;
  status?: string | null;
}

export interface ShalomTrackingResult {
  /** true cuando la lista del portal contiene un registro para esa guía */
  found: boolean;
  status: string | null;
  events: ShalomTrackingEvent[];
  /** Forma de la respuesta (describeShape: claves/tipos, jamás valores). */
  shape: unknown;
}

const ITEM_LIST_KEYS = ['items', 'data', 'envios', 'shipments', 'rows', 'records', 'results', 'list', 'Map'];
const EVENT_LIST_KEYS = /^(events|eventos|historial|timeline|movimientos|tracking_events|detalles|bitacora|historial_eventos)$/i;
const AT_KEYS = ['timestamp', 'date', 'fecha', 'datetime', 'fecha_evento', 'fecha_registro', 'fecha_hora', 'hora_fecha'];
const DESC_KEYS = ['description', 'descripcion', 'evento', 'title', 'titulo', 'observacion', 'detalle', 'movimiento', 'concepto'];
const LOCATION_KEYS = ['location', 'ubicacion', 'sede', 'agencia', 'lugar', 'direccion', 'terminal'];
const STATUS_KEYS = ['estado', 'estado_actual', 'status', 'situacion', 'estatus', 'estado_descripcion', 'ultimo_estado'];
/** Claves más anchas para IDENTIFICAR la guía dentro de un registro. */
const GUIDE_ID_KEYS = /(guia|guide|tracking|remito|numero|nro|codigo|envio)/i;

const str = (value: unknown): string => {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
};

/** Primera clave presente con valor utilizable. */
function pickString(source: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const hit = str(source[key]);
    if (hit) return hit;
  }
  return null;
}

/** Fecha tal cual vino del portal; un epoch numérico se normaliza a ISO. */
function pickDate(source: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const raw = source[key];
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 1_000_000_000) {
      const ms = raw > 10_000_000_000 ? raw : raw * 1000;
      const iso = new Date(ms).toISOString();
      return Number.isNaN(Date.parse(iso)) ? null : iso;
    }
  }
  return null;
}

/** ¿Este objeto nombra la guía pedida (con o sin «#»)? */
function recordMentionsGuide(record: Record<string, unknown>, guide: string): boolean {
  const target = normalize(guide);
  if (!target) return false;
  for (const [key, value] of Object.entries(record)) {
    if (typeof value !== 'string' && typeof value !== 'number') continue;
    if (!GUIDE_KEY_RE.test(key) && !GUIDE_ID_KEYS.test(key)) continue;
    if (normalize(value) === target) return true;
  }
  return false;
}

/** Lista de ítems real (envuelta en data/items/… sin importar la capa). */
function findItemList(node: unknown, depth = 0): unknown[] | null {
  if (Array.isArray(node)) return node;
  if (!node || typeof node !== 'object' || depth > 4) return null;
  const obj = node as Record<string, unknown>;
  for (const key of ITEM_LIST_KEYS) {
    const value = obj[key];
    if (Array.isArray(value)) return value;
    if (value && typeof value === 'object') {
      const inner = findItemList(value, depth + 1);
      if (inner) return inner;
    }
  }
  for (const value of Object.values(obj)) {
    if (Array.isArray(value) && value.length > 0 && typeof value[0] === 'object') return value;
  }
  return null;
}

function normalizeEvent(raw: unknown): ShalomTrackingEvent | null {
  if (!raw) return null;
  if (typeof raw === 'string' || typeof raw === 'number') {
    const description = str(raw);
    return description ? { at: null, description, location: null } : null;
  }
  if (typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const description = pickString(record, DESC_KEYS);
  if (!description) return null;
  return {
    at: pickDate(record, AT_KEYS),
    description,
    location: pickString(record, LOCATION_KEYS),
    status: pickString(record, STATUS_KEYS),
  };
}

/**
 * Normaliza la lista de tracking del portal a los eventos+fechas de UNA guía.
 * Devuelve `found:false` cuando la guía no está en la lista (el llamador
 * responde available:false: jamás se inventa un evento).
 */
export function normalizeShalomTracking(payload: unknown, guide: string): ShalomTrackingResult {
  const empty = (shape: unknown): ShalomTrackingResult => ({
    found: false,
    status: null,
    events: [],
    shape,
  });

  const root = unwrapData(payload);
  const list = findItemList(root);
  if (!list) return empty(describeShape(payload));

  const shape = describeShape(list);
  const records = list.filter((r) => r && typeof r === 'object') as Record<string, unknown>[];
  const record = records.find((r) => recordMentionsGuide(r, guide));
  if (!record) return empty(shape);

  const events: ShalomTrackingEvent[] = [];
  for (const key of Object.keys(record)) {
    if (!EVENT_LIST_KEYS.test(key)) continue;
    const value = record[key];
    if (!Array.isArray(value)) continue;
    for (const raw of value) {
      const event = normalizeEvent(raw);
      if (event) events.push(event);
    }
    if (events.length > 0) break;
  }

  let status = pickString(record, STATUS_KEYS);

  // El registro puede traer un ÚNICO estado+fecha en lugar de una lista.
  if (events.length === 0) {
    const at = pickDate(record, AT_KEYS);
    const description = status || pickString(record, ['ultimo_movimiento', 'ultima_actualizacion', 'actividad']);
    if (description) {
      events.push({
        at,
        description,
        location: pickString(record, LOCATION_KEYS),
        status: status ?? null,
      });
    }
  }

  if (!status) {
    const withStatus = [...events].reverse().find((e) => e.status);
    status = withStatus?.status ?? null;
  }

  return { found: true, status, events, shape };
}

const RASTREA_STAGES: Array<{
  key: string;
  label: string;
  description: string;
}> = [
  { key: 'registrado', label: 'Registrado', description: 'Envío registrado en Shalom' },
  { key: 'origen', label: 'En origen', description: 'Recepcionado en agencia de origen' },
  { key: 'transito', label: 'En tránsito', description: 'En tránsito hacia agencia de destino' },
  { key: 'reparto', label: 'En reparto', description: 'En reparto a domicilio' },
  { key: 'destino', label: 'En destino', description: 'Llegó a la agencia de destino' },
  { key: 'entregado', label: 'Entregado', description: 'Entregado al destinatario' },
];

function extractStageLocation(stage: Record<string, unknown>): string | null {
  const direct = pickString(stage, LOCATION_KEYS);
  if (direct) return direct;
  for (const nestedKey of ['agencia', 'sede', 'terminal', 'sucursal']) {
    const nested = stage[nestedKey];
    if (nested && typeof nested === 'object') {
      const name = pickString(nested as Record<string, unknown>, ['nombre', 'name', 'ter_nombre', 'sede']);
      if (name) return name;
    }
  }
  return null;
}

/**
 * Normaliza la respuesta descifrada de `POST /api/v1/web/rastrea/estados`
 * (etapas `registrado`, `origen`, `transito`, `reparto`, `destino`, `entregado`
 * y/o lista de eventos) a `{ found, status, events, shape }`.
 */
export function normalizeShalomRastreaEstados(payload: unknown): ShalomTrackingResult {
  const empty = (shape: unknown): ShalomTrackingResult => ({
    found: false,
    status: null,
    events: [],
    shape,
  });

  if (!payload || typeof payload !== 'object') return empty(describeShape(payload));
  const rootObj = payload as Record<string, unknown>;
  if (rootObj.success === false) return empty(describeShape(payload));

  const data = unwrapData(rootObj.data ?? rootObj);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return empty(describeShape(payload));
  }
  const record = data as Record<string, unknown>;
  const shape = describeShape(record);
  const events: ShalomTrackingEvent[] = [];

  for (const key of Object.keys(record)) {
    if (!EVENT_LIST_KEYS.test(key)) continue;
    const value = record[key];
    if (!Array.isArray(value)) continue;
    for (const raw of value) {
      const event = normalizeEvent(raw);
      if (event) events.push(event);
    }
    if (events.length > 0) break;
  }

  let lastStageLabel: string | null = null;
  if (events.length === 0) {
    for (const stageDef of RASTREA_STAGES) {
      const stageRaw = record[stageDef.key];
      if (!stageRaw || typeof stageRaw !== 'object') continue;
      const stage = stageRaw as Record<string, unknown>;
      const at = pickDate(stage, AT_KEYS);
      const location = extractStageLocation(stage);
      let description = pickString(stage, DESC_KEYS) || stageDef.description;
      if (stageDef.key === 'destino' && stage.rechazo) {
        description = 'Observación en agencia de destino';
      } else if (stageDef.key === 'entregado') {
        if (record.tiene_cambio_destino) {
          description = 'Cambio de destino realizado';
        } else if (record.tiene_devolucion_mercaderia) {
          description = 'Retorno al origen entregado';
        }
      }
      if (at || location || Object.keys(stage).length > 0) {
        events.push({ at, description, location, status: stageDef.label });
        lastStageLabel = stageDef.label;
      }
    }
  }

  let status =
    pickString(record, STATUS_KEYS) ||
    str(rootObj.message) ||
    lastStageLabel ||
    null;

  if (!status && record.tiene_cambio_destino) status = 'Cambió de destino';
  if (!status && record.tiene_devolucion_mercaderia) status = 'Retornó al origen';

  if (events.length === 0 && !status) {
    return empty(shape);
  }

  return { found: true, status, events, shape };
}
