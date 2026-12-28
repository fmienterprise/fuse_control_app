/**
 * S8 (T8a) — datos saneados del receptor para autocompletar el registro de
 * envío en la extensión `fuse-x-olva`. Reglas de negocio puras.
 */

/** Shalom/Olva Perú: DNI = 8 dígitos; todo lo demás largo → RUC. */
export function senderDocumentType(documentNumber: string): 'DNI' | 'RUC' {
  return /^\d{8}$/.test(documentNumber) ? 'DNI' : 'RUC';
}

/** Tipo de documento del receptor: 11 dígitos → RUC, 8 o 0 → DNI, resto → CE. */
export function receiverDocumentType(digitsOnly: string): 'RUC' | 'DNI' | 'CE' {
  if (digitsOnly.length === 11) return 'RUC';
  if (digitsOnly.length === 8 || digitsOnly.length === 0) return 'DNI';
  return 'CE';
}

/** «Ana Maria Perez Gomez» → nombres / apellidos (los 2 últimos tokens son apellidos). */
export function splitReceiverName(fullName: string): { firstNames: string; lastName: string } {
  const nameParts = fullName.split(/\s+/).filter(Boolean);
  if (nameParts.length === 2) {
    return { firstNames: nameParts[0], lastName: nameParts[1] };
  }
  if (nameParts.length >= 3) {
    return { firstNames: nameParts.slice(0, -2).join(' '), lastName: nameParts.slice(-2).join(' ') };
  }
  return { firstNames: fullName, lastName: '' };
}

/** Shalom espera teléfono sin prefijo +51 (solo 9 dígitos). */
export function stripPeruPhonePrefix(rawPhone: string): string {
  return rawPhone.replace(/^\+51\s*/, '');
}

/** Valor declarado en soles con 2 decimales; sin valor real → 0 (nunca inventado). */
export function roundDeclaredValuePen(rawDeclared: number): number {
  return Number.isFinite(rawDeclared) && rawDeclared > 0
    ? Math.round(rawDeclared * 100) / 100
    : 0;
}

/** Modalidad de entrega: solo `courier_branch` es tienda/agente (O); todo lo demás es domicilio (D). */
export function resolveDeliveryType(deliveryMode: unknown): 'O' | 'D' {
  return deliveryMode === 'courier_branch' ? 'O' : 'D';
}

/** PIN de recojo: solo aplica en modalidad O y si el código es un PIN de 4 dígitos real. */
export function pickupPinFor(deliveryType: 'O' | 'D', rawSecurityCode: string): string | null {
  return deliveryType === 'O' && /^\d{4}$/.test(rawSecurityCode) ? rawSecurityCode : null;
}
