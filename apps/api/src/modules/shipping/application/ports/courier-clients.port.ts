import { AuthUser } from '@fuse/shared-types';
import type { PickupCodeContext } from '../../../../shared/ports/shipping.port';

export const OLVA_REGISTRY_PORT = Symbol('OLVA_REGISTRY_PORT');
export const SHALOM_PORTAL_PORT = Symbol('SHALOM_PORTAL_PORT');
export const SHALOM_CATALOG_PORT = Symbol('SHALOM_CATALOG_PORT');
export const OLVA_TRACKING_PORT = Symbol('OLVA_TRACKING_PORT');
export const COURIER_DOCUMENT_HTTP_PORT = Symbol('COURIER_DOCUMENT_HTTP_PORT');
export const SHALOM_SESSION_PORT = Symbol('SHALOM_SESSION_PORT');
export const COURIER_PROBE_PORT = Symbol('COURIER_PROBE_PORT');

/** Registro de envíos Olva (ubigeos, oficinas, cotizador oficial, probes). */
export interface OlvaRegistryPort {
  ubigeos(): Promise<{ data?: any[] }>;
  stores(): Promise<{ data?: any[] }>;
  quoteViaRegistry?(input: Record<string, unknown>): Promise<any>;
  probeToken(): Promise<{ ok: boolean; httpStatus: number; message?: string }>;
  probeExtranet(): Promise<{ ok: boolean; httpStatus?: number; message?: string }>;
}

/** Consultas de LECTURA al portal Shalom (sesión del servidor). */
export interface ShalomPortalPort {
  fetchInTransitTracking(): Promise<any | null>;
  fetchShipmentsHistory(): Promise<any | null>;
  fetchRastreaEstados?(oseId: number | string): Promise<any | null>;
  findOseIdByGuide?(guideNumber: string): Promise<number | null>;
}

/** Subconjunto del adaptador Shalom: catálogo, restricciones y clave de recojo. */
export interface ShalomCatalogPort {
  getProductCatalog(): Promise<{ success: boolean; products: any[]; message?: string }>;
  getAgencyRestrictions(): Promise<Record<string, any> | null>;
  updatePickupCode?(
    guideNumber: string,
    securityCode: string,
    newPin: string,
    context?: PickupCodeContext,
  ): Promise<boolean>;
}

/** Subconjunto del adaptador Olva: seguimiento (fácil de mockear). */
export interface OlvaTrackingPort {
  trackShipment(trackingCode: string, orderCode?: string): Promise<any>;
}

/** Cliente HTTP de Shalom para el rótulo (token + PDF) y descargas públicas. */
export interface CourierDocumentHttpPort {
  post<T = any>(path: string, body: Record<string, unknown>): Promise<T>;
  getBinary(path: string): Promise<{ status: number; contentType: string; body: Buffer }>;
  /** Descarga pública (URL real de la courier) con timeout honesto. */
  fetchPublicDocument(url: string): Promise<{ status: number; contentType: string; body: Buffer }>;
}

/** Importación/consulta de la sesión manual de Shalom. */
export interface ShalomSessionPort {
  importSession(cookie: unknown, user?: AuthUser): Promise<any>;
  getManualInfo(probeOk: boolean): Promise<any>;
}

/** Verificación de credenciales por courier (estado HTTP exacto). */
export interface CourierProbePort {
  probeSession(): Promise<{ ok: boolean; httpStatus?: number; message?: string }>;
  probeToken(): Promise<{ ok: boolean; httpStatus: number; message?: string }>;
  probeExtranet(): Promise<{ ok: boolean; httpStatus?: number; message?: string }>;
}
