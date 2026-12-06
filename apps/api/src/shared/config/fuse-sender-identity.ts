/**
 * Identidad del REMITENTE de FUSE para las couriers (Olva y Shalom).
 *
 * INCIDENTE 2026-11 (guía real Olva 46003610-26): los defaults de desarrollo
 * (nombre «FUSE APPAREL», RUC `20601234567`, teléfono `969165044`) salieron
 * IMPRESOS en un documento real de la courier. Regla FUSE («cero datos
 * inventados»): la identidad del remitente sale SOLO de FUSE_SENDER_*; si
 * falta cualquier campo obligatorio NO se emite la guía y el error nombra las
 * variables que faltan — SIEMPRE antes de tocar la API de la courier.
 *
 * Campos que las couriers reciben como remitente:
 *   · Olva (POST /v1/cart → person): document_type, document_number,
 *     first_names, last_name, phone (email: null).
 *   · Olva legacy (POST /shipments → sender): document_number, phone.
 *   · Shalom (POST /envia_ya/service_order/save): remitente_nombre,
 *     remitente_apellido_paterno, remitente_apellido_materno,
 *     remitente_documento, remitente_telefono.
 * Ninguno de los dos endpoints envía dirección del remitente (el origen de
 * Olva es la sede real del catálogo: no es identidad del remitente), por eso
 * NO existe FUSE_SENDER_ADDRESS.
 */

export const SENDER_CONFIG_ERROR_CODE = 'FUSE_SENDER_CONFIG_MISSING';

/** Campos obligatorios: sin ellos no hay identidad real del remitente. */
export const FUSE_SENDER_REQUIRED_ENV = [
  'FUSE_SENDER_NAME',
  'FUSE_SENDER_DOCUMENT',
  'FUSE_SENDER_PHONE',
] as const;

/** Campos opcionales: si faltan van VACÍOS (jamás un valor inventado). */
export const FUSE_SENDER_OPTIONAL_ENV = [
  'FUSE_SENDER_LAST_NAME',
  'FUSE_SENDER_MIDDLE_NAME',
] as const;

export interface FuseSenderIdentity {
  /** Nombres del remitente (FUSE_SENDER_NAME) — obligatorio. */
  name: string;
  /** RUC/DNI del remitente (FUSE_SENDER_DOCUMENT) — obligatorio. */
  document: string;
  /** Teléfono del remitente (FUSE_SENDER_PHONE) — obligatorio. */
  phone: string;
  /** Apellido paterno (FUSE_SENDER_LAST_NAME) — opcional, '' si falta. */
  lastName: string;
  /** Apellido materno (FUSE_SENDER_MIDDLE_NAME) — opcional, '' si falta. */
  middleName: string;
}

export interface FuseSenderResolution {
  identity: FuseSenderIdentity | null;
  missing: string[];
}

const clean = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** Variables obligatorias ausentes o vacías (un string en blanco NO cuenta). */
export function missingSenderEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  return FUSE_SENDER_REQUIRED_ENV.filter((key) => !clean(env[key]));
}

/** Error honesto que nombra las variables que faltan (patrón de los guards). */
export function senderConfigErrorMessage(missing: string[]): string {
  return (
    `${SENDER_CONFIG_ERROR_CODE}: Falta configurar el remitente real de FUSE (FUSE_SENDER_*): ` +
    `no se emiten guías con datos inventados. Faltan: ${missing.join(', ')}.`
  );
}

/**
 * Resuelve la identidad del remitente SOLO desde FUSE_SENDER_*.
 * Sin config completa → `identity: null` + la lista de variables faltantes.
 */
export function resolveSenderIdentity(
  env: NodeJS.ProcessEnv = process.env,
): FuseSenderResolution {
  const missing = missingSenderEnv(env);
  if (missing.length > 0) return { identity: null, missing };
  return {
    identity: {
      name: clean(env.FUSE_SENDER_NAME),
      document: clean(env.FUSE_SENDER_DOCUMENT),
      phone: clean(env.FUSE_SENDER_PHONE),
      lastName: clean(env.FUSE_SENDER_LAST_NAME),
      middleName: clean(env.FUSE_SENDER_MIDDLE_NAME),
    },
    missing,
  };
}

/** `null` cuando el remitente está configurado; el mensaje honesto cuando no. */
export function senderConfigError(env: NodeJS.ProcessEnv = process.env): string | null {
  const { missing } = resolveSenderIdentity(env);
  return missing.length > 0 ? senderConfigErrorMessage(missing) : null;
}

/** ¿Este error de una courier es el guard de configuración del remitente? */
export function isSenderConfigError(message?: string | null): boolean {
  return typeof message === 'string' && message.startsWith(SENDER_CONFIG_ERROR_CODE);
}
