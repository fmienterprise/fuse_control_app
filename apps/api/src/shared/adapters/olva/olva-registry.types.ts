/**
 * Contratos del Registro de Envíos Olva (G-06): solo datos/contratos
 * (persona, origen, destino, ítem, carrito, rótulo, puerto `OlvaRegistryPort`
 * con su token DI y el contexto de dirección T28). La implementación HTTP
 * (token, carrito, geocodificación) vive en `olva-registry.client.ts`.
 */

/**
 * Contrato del cliente del registro oficial de envíos Olva
 * (service-registro-envios-prod.olvacourier.com — portal registrodeenvios.olvacourier.com).
 * Permite el flujo real de emisión: token → carrito → origen → quién paga →
 * ítem → pago offline → generación → rótulo (PDF).
 *
 * IMPORTANTE — régimen de pago del flete (regla FUSE 21/11/2026):
 * el flete ya está cobrado al cliente en la tienda online; el equipo de Samir
 * lo paga "online o en la misma courier". Por eso el único modo soportado por
 * FUSE es el PREPAGADO (`STORE` u `ONLINE`); `DESTINATION` (pago en destino)
 * está prohibido y debe rechazarse antes de tocar la API.
 */
export type OlvaPaymentModality = 'STORE' | 'ONLINE' | 'DESTINATION';

export interface OlvaRegistryPerson {
  documentType?: string;
  documentNumber?: string;
  firstNames?: string;
  lastName?: string;
  phone?: string;
  email?: string;
}

export interface OlvaRegistryOrigin {
  headquarterId: string;
  ubigeoId: string;
  headquarterName: string;
  address: string;
  ubigeo: string;
  name: string;
  showInsuranceOption?: boolean;
}

export interface OlvaRegistryDestination {
  ubigeoId: string;
  street: string;
  reference: string;
  addressCard?: string;
  latitude?: number;
  longitude?: number;
  deliveryType: 'D' | 'O';
  cargoFlag?: string;
  polygon?: string;
  officeId?: string;
}

export interface OlvaRegistryItem {
  whoReceive: {
    documentType: string;
    documentNumber: string;
    firstNames: string;
    lastName: string;
    phone?: string;
    contactName?: string;
  };
  destination: OlvaRegistryDestination;
  whatSend: {
    shipmentType: number;
    weight: number;
    fragile: boolean;
    height: number;
    width: number;
    length: number;
    articleId: number;
    declaredValue: number;
    sizeId?: string | null;
    customSize?: boolean;
    insuranceAccepted?: boolean;
  };
}

export interface OlvaRegistryCart {
  session_id: string;
  data?: {
    shipment_modality?: string;
    person?: Record<string, unknown>;
    origin?: Record<string, unknown> | null;
    who_pays?: string | null;
    items?: unknown[];
    pricing?: { total?: number; igv_total?: number; original_total?: number };
    presale_result?: Record<string, unknown> | null;
    payment?: Record<string, unknown> | null;
    nroPedidoPreventa?: string | null;
    pin?: string | null;
  };
  [k: string]: unknown;
}

export interface OlvaRegistryLabel {
  pdf_base64?: string;
  filename?: string;
}

export interface OlvaRegistryPort {
  getToken(): Promise<string>;
  createCart(person: OlvaRegistryPerson, shipmentModality?: string): Promise<OlvaRegistryCart>;
  setOrigin(cartId: string, origin: OlvaRegistryOrigin): Promise<unknown>;
  setWhoPays(cartId: string, whoPays: OlvaPaymentModality): Promise<unknown>;
  addItem(cartId: string, item: OlvaRegistryItem): Promise<unknown>;
  updatePin(cartId: string, pin: string): Promise<unknown>;
  createOfflinePayment(cartId: string): Promise<unknown>;
  getCart(cartId: string): Promise<OlvaRegistryCart>;
  generatePresale(cartId: string, payload?: Record<string, unknown>): Promise<unknown>;
  downloadLabel(cartId: string): Promise<OlvaRegistryLabel>;
  deleteCart(cartId: string): Promise<unknown>;
  quoteViaRegistry?(input: {
    originUbigeo?: string;
    destinationUbigeo: string;
    destinationUbigeoId?: string;
    deliveryType?: 'D' | 'O';
    officeId?: string;
    shipmentType?: '1' | '2';
    weightKg?: number;
    lengthCm?: number;
    widthCm?: number;
    heightCm?: number;
  }): Promise<{
    amountPen: number;
    deliveryType: 'D' | 'O';
    originUbigeo: string;
    destinationUbigeo: string;
    source: string;
  }>;
  stores?(): Promise<any>;
  /**
   * Resuelve la dirección real del destinatario contra la geocodificación
   * oficial de Olva: ubigeo_id, coordenadas, polígono y cargo_flag.
   *
   * T28 — si la geocodificación no devuelve ubigeo (bug vivo con
   * SAN ANTONIO · Moquegua) se resuelve con el CATÁLOGO REAL de ubigeos de
   * Olva cruzado con la ciudad/provincia reales de la orden; sin datos
   * reales que resuelvan de forma única lanza un error honesto: nunca se
   * inventa un ubigeo.
   */
  resolveDestination(
    street: string,
    reference: string,
    context?: OlvaDestinationContext,
  ): Promise<{
    ubigeoId: string;
    addressCard?: string;
    latitude?: number;
    longitude?: number;
    polygon?: string;
    cargoFlag?: string;
  }>;
}

export const OLVA_REGISTRY_CLIENT = Symbol('OlvaRegistryClient');

/**
 * T28 — contexto REAL de la dirección del destinatario que el flujo de
 * emisión conoce (fuente: Shopify) y que la geocodificación no siempre
 * devuelve como ubigeo. Nada de esto se inventa: son los campos reales de
 * la orden.
 */
export interface OlvaDestinationContext {
  /** Distrito/ciudad REAL de la dirección de envío. */
  city?: string | null;
  /** Provincia/región REAL de la dirección de envío. */
  province?: string | null;
  /** Tarjeta de dirección ya compuesta con datos reales (si la trae el flujo). */
  addressCard?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}

/** Entrada del catálogo REAL de ubigeos de Olva (1876 distritos). */
export interface OlvaUbigeoEntry {
  ubigeo_code: string;
  ubigeo_id: string;
  department: string;
  province: string;
  district: string;
}
