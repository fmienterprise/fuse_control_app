/**
 * Roles del sistema (RBAC)
 * Sa = SuperAdmin (FMI Enterprise)
 * Ow = Dirección / Propietario (Samir FUSE)
 * Op = Operador de Almacén y Ventas
 * Cat = Catálogo y Marketing
 */
export enum UserRole {
  SUPER_ADMIN = 'Sa',
  OWNER = 'Ow',
  OPERATOR = 'Op',
  CATALOG = 'Cat',
}

/**
 * Estados de la máquina de ventas (OrderIngestionStateMachine)
 */
export enum OrderState {
  RECEIVED = 'RECEIVED',
  VALIDATED = 'VALIDATED',
  MAY_WRITE = 'MAY_WRITE',
  RECONCILING = 'RECONCILING',
  COMPLETED = 'COMPLETED',
  REVIEW_REQUIRED = 'REVIEW_REQUIRED',
  FAILED = 'FAILED',
}

/**
 * Tipos de documento interno BSale verificados en producción
 */
export enum BsaleDocumentType {
  RECOJO_LIMA_NORTE = 49, // VENTA WEB RT LN (flete S/ 0.00)
  ENVIO = 50,             // VENTA WEB ENVIO (con variante de servicio 453 o 454)
}

/**
 * Variantes de servicio de transporte en BSale
 */
export enum ShippingServiceVariant {
  LIMA_Y_CALLAO = 453,   // ENVIO LIMA
  PROVINCIA = 454,        // ENVIO PROVINCIA
}

/**
 * Estado del emparejamiento de variantes
 */
export enum MatchStatus {
  MATCH_CONFIRMADO = 'MATCH_CONFIRMADO', // Una de las 214 equivalencias base
  AUTO_SKU = 'AUTO_SKU',                 // Emparejado 1-a-1 por SKU compartido y talla
  REVIEW_REQUIRED = 'REVIEW_REQUIRED',   // SKU huérfano, colisión o sku: null
}

/**
 * Estados del ciclo de vida de campañas
 */
export enum CampaignStatus {
  SCHEDULED = 'SCHEDULED',
  SNAPSHOT_TAKEN = 'SNAPSHOT_TAKEN',
  ACTIVE = 'ACTIVE',
  COMPLETED = 'COMPLETED',
  ROLLED_BACK = 'ROLLED_BACK',
}

/**
 * Contrato de usuario autenticado
 */
export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
}

/**
 * DTO para inicio de sesión
 */
export interface LoginRequestDto {
  email: string;
  password: string;
}

export interface StepUpVerifyDto {
  pin: string;
  actionCode: string;
}

/**
 * Supported customer identity document types (Peru / SUNAT + Foreigners).
 */
export type CustomerDocumentType = 'DNI' | 'CE' | 'RUC' | 'PASAPORTE';

export const CUSTOMER_DOCUMENT_TYPES: readonly CustomerDocumentType[] = [
  'DNI',
  'CE',
  'RUC',
  'PASAPORTE',
] as const;

const DNI_PATTERN = /^\d{8}$/;
const CE_PATTERN = /^\d{9}$/;
const RUC_PATTERN = /^(?:10|15|16|17|20)\d{9}$/;
const PASAPORTE_EXPLICIT_PATTERN = /^[A-Z0-9]{6,12}$/;
const PASAPORTE_INFER_PATTERN = /^(?=.*[A-Z])[A-Z0-9]{6,12}$/;
const ALL_ZEROS_PATTERN = /^0+$/;

export function normalizeCustomerDocumentType(
  raw: string | null | undefined,
): CustomerDocumentType | null {
  const clean = String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[\s_-]+/g, '');
  if (!clean) return null;
  if (clean === 'DNI') return 'DNI';
  if (clean === 'CE' || clean === 'CARNETDEEXTRANJERIA' || clean === 'CARNEDEEXTRANJERIA') {
    return 'CE';
  }
  if (clean === 'RUC') return 'RUC';
  if (clean === 'PASAPORTE' || clean === 'PASSPORT' || clean === 'PAS') return 'PASAPORTE';
  return null;
}

export function normalizeCustomerDocumentNumber(raw: string | null | undefined): string {
  return String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

/**
 * Infers document type strictly by pattern when no explicit customer_document_type is provided:
 * - 8 digits (not all zeros) -> DNI
 * - 9 digits (not all zeros) -> CE
 * - 11 digits starting with 10/15/16/17/20 -> RUC
 * - 6-12 alphanumeric containing at least 1 letter -> PASAPORTE
 */
export function inferCustomerDocumentType(
  rawNumber: string | null | undefined,
): CustomerDocumentType | null {
  const num = normalizeCustomerDocumentNumber(rawNumber);
  if (!num || ALL_ZEROS_PATTERN.test(num)) return null;
  if (DNI_PATTERN.test(num)) return 'DNI';
  if (CE_PATTERN.test(num)) return 'CE';
  if (RUC_PATTERN.test(num)) return 'RUC';
  if (PASAPORTE_INFER_PATTERN.test(num)) return 'PASAPORTE';
  return null;
}

export interface CustomerDocumentValidationResult {
  valid: boolean;
  documentType?: CustomerDocumentType;
  documentNumber?: string;
  error?: string;
}

/**
 * Validates a document number against an explicit type, or infers the type when omitted.
 */
export function validateCustomerDocument(
  rawNumber: string | null | undefined,
  explicitType?: string | null,
): CustomerDocumentValidationResult {
  const num = normalizeCustomerDocumentNumber(rawNumber);
  if (!num || ALL_ZEROS_PATTERN.test(num)) {
    return {
      valid: false,
      error: 'Ingresa un documento válido: DNI (8 dígitos), CE (9 dígitos), RUC (11 dígitos) o Pasaporte (6–12 alfanumérico).',
    };
  }

  const parsedType = normalizeCustomerDocumentType(explicitType);
  if (explicitType && String(explicitType).trim() !== '' && !parsedType) {
    return {
      valid: false,
      error: 'Tipo de documento no válido. Usa DNI, CE, RUC o PASAPORTE.',
    };
  }

  if (parsedType) {
    const ok =
      (parsedType === 'DNI' && DNI_PATTERN.test(num)) ||
      (parsedType === 'CE' && CE_PATTERN.test(num)) ||
      (parsedType === 'RUC' && RUC_PATTERN.test(num)) ||
      (parsedType === 'PASAPORTE' && PASAPORTE_EXPLICIT_PATTERN.test(num));
    if (!ok) {
      const hint: Record<CustomerDocumentType, string> = {
        DNI: 'DNI debe tener exactamente 8 dígitos numéricos.',
        CE: 'Carné de Extranjería (CE) debe tener exactamente 9 dígitos numéricos.',
        RUC: 'RUC debe tener 11 dígitos empezando por 10, 15, 16, 17 o 20.',
        PASAPORTE: 'Pasaporte debe tener entre 6 y 12 caracteres alfanuméricos.',
      };
      return { valid: false, error: hint[parsedType] };
    }
    return { valid: true, documentType: parsedType, documentNumber: num };
  }

  const inferred = inferCustomerDocumentType(num);
  if (!inferred) {
    return {
      valid: false,
      error: 'Documento inválido: usa DNI (8 dígitos), CE (9 dígitos), RUC (11 dígitos: 10/15/16/17/20) o Pasaporte (6–12 alfanumérico).',
    };
  }
  return { valid: true, documentType: inferred, documentNumber: num };
}

export interface ShopifyNoteAttributeLike {
  name?: string | null;
  key?: string | null;
  value?: string | null;
}

/**
 * Resolves customer document type and number from Shopify note_attributes
 * (`customer_document_type`, `customer_document_number`) with backward-compatible
 * fallback to `company`. Returns `{ documentType: null, documentNumber: null }` when
 * empty or invalid (never throws).
 */
export function resolveCustomerDocumentFromShopify(input: {
  noteAttributes?: ReadonlyArray<ShopifyNoteAttributeLike> | null;
  company?: string | null;
}): {
  documentType: CustomerDocumentType | null;
  documentNumber: string | null;
} {
  let attrType: string | null = null;
  let attrNumber: string | null = null;

  if (Array.isArray(input.noteAttributes)) {
    for (const item of input.noteAttributes) {
      const k = String(item?.name ?? item?.key ?? '')
        .trim()
        .toLowerCase();
      const v = String(item?.value ?? '').trim();
      if (!v) continue;
      if (k === 'customer_document_type') attrType = v;
      if (k === 'customer_document_number') attrNumber = v;
    }
  }

  const rawNumber = attrNumber || String(input.company ?? '').trim();
  if (!rawNumber) {
    return {
      documentType: normalizeCustomerDocumentType(attrType),
      documentNumber: null,
    };
  }

  const checked = validateCustomerDocument(rawNumber, attrType);
  if (checked.valid) {
    return {
      documentType: checked.documentType ?? null,
      documentNumber: checked.documentNumber ?? null,
    };
  }

  // Fallback: if explicit type disagreed with company or note_attribute, still try pure inference on rawNumber
  if (attrType) {
    const inferred = validateCustomerDocument(rawNumber);
    if (inferred.valid) {
      return {
        documentType: inferred.documentType ?? null,
        documentNumber: inferred.documentNumber ?? null,
      };
    }
  }

  return {
    documentType: normalizeCustomerDocumentType(attrType),
    documentNumber: null,
  };
}

/**
 * Maps CustomerDocumentType to BSale Peru client creation flags.
 * - DNI:       companyOrPerson=0, isForeigner=0
 * - CE:        companyOrPerson=0, isForeigner=1
 * - RUC:       companyOrPerson=1, isForeigner=0
 * - PASAPORTE: companyOrPerson=0, isForeigner=1
 */
export function resolveBsaleClientFlags(
  documentType: CustomerDocumentType | null | undefined,
  fallbackNumber?: string | null,
): { companyOrPerson: 0 | 1; isForeigner: 0 | 1 } {
  const effectiveType = documentType ?? inferCustomerDocumentType(fallbackNumber);
  switch (effectiveType) {
    case 'RUC':
      return { companyOrPerson: 1, isForeigner: 0 };
    case 'CE':
    case 'PASAPORTE':
      return { companyOrPerson: 0, isForeigner: 1 };
    case 'DNI':
    default:
      return { companyOrPerson: 0, isForeigner: 0 };
  }
}
