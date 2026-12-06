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
