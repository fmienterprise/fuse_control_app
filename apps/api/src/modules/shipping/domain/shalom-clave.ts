import { isValidShalomPin } from '../../../shared/adapters/shalom/shalom-shipping.adapter';

export const SHALOM_CLAVE_FORMAT_RE = /^\d{4}$/;

/** T29 (S25) — la clave Shalom son exactamente 4 dígitos numéricos. */
export function shalomClaveFormatError(clave: string): string | null {
  return SHALOM_CLAVE_FORMAT_RE.test(clave)
    ? null
    : 'SHALOM_CLAVE_INVALID: la clave Shalom debe tener exactamente 4 dígitos numéricos.';
}

/**
 * T29 (S25) — regla real de Shalom para el PIN de recojo (4 dígitos, no todos
 * iguales, no consecutivos, no año 1900-2100). Se valida solo cuando la
 * courier rechazó el cambio, para no fabricar un rechazo de FUSE.
 */
export function shalomPinRuleError(clave: string): string | null {
  return isValidShalomPin(clave)
    ? null
    : `SHALOM_CLAVE_INVALID: la clave «${clave}» no cumple la regla de Shalom (4 dígitos, no todos iguales, no consecutivos, no año 1900-2100).`;
}

/** T29 — la clave solo aplica a guías Shalom. */
export function notShalomCarrierMessage(carrier: unknown): string {
  return `NO_SHALOM_COURIER: la clave solo puede actualizarse para guías Shalom, no ${carrier ?? 'desconocida'}`;
}

/** T29 — sin guía y código Shalom no hay nada que cambiar. */
export function guideOrCodeMissingMessage(orderNumber: string): string {
  return `SHALOM_GUIDE_OR_CODE_MISSING: el pedido ${orderNumber} debe tener número de guía y código Shalom antes de cambiar la clave.`;
}

/** T29 — Shalom no confirmó el cambio: FUSE jamás persiste sin confirmación. */
export function claveUpdateTransportError(err: unknown): string {
  const detail = (err as any)?.message || err;
  return `SHALOM_CLAVE_UPDATE_FAILED: error comunicando con Shalom (${detail}); no se modificó la base de datos.`;
}

export function claveUpdateNotConfirmed(guideNumber: string): string {
  return `SHALOM_CLAVE_UPDATE_FAILED: Shalom no confirmó el cambio de clave para la guía ${guideNumber}; no se modificó la base de datos.`;
}
