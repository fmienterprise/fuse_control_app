/**
 * Forma de las respuestas del portal Shalom (G-06): descripción de forma
 * para logs sin PII, desenvoltura `{success, data:{…}}` y búsqueda
 * recursiva de campos (guía/código) en la forma real.
 */

/**
 * T18d — descripción de FORMA de una respuesta del portal (claves + tipos).
 * Los strings quedan como `str(n)` y los números como `num`: los logs de
 * diagnóstico jamás volcarán datos personales, cookies ni tokens.
 */
export function describeShape(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return String(value);
  if (Array.isArray(value)) {
    return {
      type: 'array',
      length: value.length,
      first: value.length > 0 ? describeShape(value[0], depth + 1) : null,
    };
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = depth >= 4 ? typeof v : describeShape(v, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string') return `str(${value.length})`;
  if (typeof value === 'number') return 'num';
  if (typeof value === 'boolean') return 'bool';
  return typeof value;
}

/**
 * T18d — el portal envuelve TODAS las respuestas en {success, message,
 * data:{…}} y a veces con DOS capas (captura en vivo: recipients/search →
 * data.data.uuid; products → data.data[…]). Desenvuelve hasta el objeto de
 * negocio (máx. 4 capas). Compatibles con la forma simple de una sola capa.
 */
export function unwrapData(value: any): any {
  let v = value;
  for (let i = 0; i < 4; i++) {
    if (
      v &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      'success' in v &&
      'data' in v &&
      v.data &&
      typeof v.data === 'object'
    ) {
      v = v.data;
    } else {
      break;
    }
  }
  return v;
}

/** Búsqueda recursiva de un campo por nombre (p. ej. guia/codigo) en la forma real. */
export function findFieldBy(value: any, re: RegExp, depth = 0): any {
  if (!value || typeof value !== 'object' || depth > 5) return undefined;
  for (const [k, v] of Object.entries(value)) {
    if (re.test(k) && (typeof v === 'string' || typeof v === 'number')) return v;
  }
  for (const v of Object.values(value)) {
    const hit = findFieldBy(v, re, depth + 1);
    if (hit !== undefined && hit !== null && hit !== '') return hit;
  }
  return undefined;
}

