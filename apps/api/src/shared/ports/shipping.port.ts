export interface ShalomCustomerIdentity {
  id: number;
  documentType: string;
  documentNumber: string;
  fullName: string;
  name: string;
  lastName: string;
  surname: string;
  phone: string;
}

export interface ShippingAgency {
  id: number;
  name: string;
  code: string;
  department: string;
  province: string;
  district: string;
  address: string;
  ubigeo: string;
}

export interface ShippingQuoteInput {
  originAgencyId: number;
  destinationAgencyId: number;
  weightKg: number;
  widthM?: number;
  heightM?: number;
  lengthM?: number;
  volumeM3?: number;
}

export interface ShippingQuoteResult {
  amountPen: number;
  estimatedDeliveryHours: number;
  tariffBreakdown?: Record<string, number>;
}

export interface CreateShipmentInput {
  /**
   * Documento/teléfono del remitente — SOLO se llenan desde FUSE_SENDER_*
   * (shared/config/fuse-sender-identity). Los adaptadores leen FUSE_SENDER_*
   * directamente: sin config completa NO se emite (nunca un default).
   */
  senderDocument: string;
  senderPhone: string;
  receiverDocument: string;
  receiverFullName: string;
  receiverPhone: string;
  originAgencyId: number;
  destinationAgencyId: number;
  contentDescription: string;
  declaredValuePen: number;
  packageCount: number;
  serviceType?: string;
  paymentType?: string;
  insurance?: boolean;
  pickupCode?: string;
  /**
   * Bulto POR ENVÍO (T26): la caja real que se declara a la courier, salida
   * de la tier COTIZADA del pedido («Caja XS|S|M|L»). Sin ella → el
   * adaptador cae en su constante actual (SHALOM_PACKAGE).
   */
  package?: { width: number; height: number; length: number; weight: number };
}

export interface CreateShipmentResult {
  success: boolean;
  trackingNumber: string;
  guideNumber: string;
  costPen: number;
  voucherUrl?: string;
  labelUrl?: string;
  securityCode?: string;
  oseId?: number;
  series?: string;
  error?: string;
}

export interface IShippingPort {
  // Identidad
  searchPerson(documentType: string, documentNumber: string): Promise<ShalomCustomerIdentity | null>;
  
  // Agencias y cobertura
  listAgencies(department?: string): Promise<ShippingAgency[]>;
  listAgenciesNear(lat: number, lng: number, radiusKm?: number): Promise<ShippingAgency[]>;
  getUbigeos(): Promise<Array<{ ubi_id: string; departamento: string; provincia: string; distrito: string }>>;
  /**
   * Restricciones de categorías de la courier. `null` = catálogo NO
   * disponible: nunca un catálogo inventado (regla «cero datos inventados»).
   */
  getRestrictions(): Promise<{
    peso_maximo_kg: number;
    volumen_maximo_m3: number;
    categorias_permitidas: string[];
    categorias_restringidas: string[];
    dimensiones_maximas_cm: { largo: number; ancho: number; alto: number };
  } | null>;
  
  // Cotización
  quoteTariff(input: ShippingQuoteInput): Promise<ShippingQuoteResult>;
  
  // Emisión de guías
  createShipment(input: CreateShipmentInput): Promise<CreateShipmentResult>;
  createShipmentBulk(orders: CreateShipmentInput[]): Promise<{
    success: boolean;
    total: number;
    successful: number;
    failed: number;
    orders: Array<{
      index: number;
      success: boolean;
      guideNumber?: string;
      trackingNumber?: string;
      securityCode?: string;
      oseId?: number;
      error?: string;
    }>;
  }>;
  
  // Tracking
  trackShipment(trackingCode: string, orderCode?: string): Promise<any>;
  trackBatch(trackingCodes: string[]): Promise<Array<{
    trackingNumber: string;
    status: string;
    currentLocation: string;
    lastEvent: string;
  }>>;
  trackByOse(oseId: number | string): Promise<{
    oseId: number;
    trackingNumber: string;
    guideNumber: string;
    status: string;
  } | null>;
  
  // Autogestiones
  updatePickupCode(guideNumber: string, securityCode: string, newPin: string): Promise<boolean>;
  holdShipment(guideNumber: string, securityCode: string): Promise<boolean>;
  releaseShipment(guideNumber: string, securityCode: string): Promise<boolean>;
  changeDestination(guideNumber: string, securityCode: string, newDestinationAgencyId: number): Promise<boolean>;
  
  // Documentos
  getLabelUrl(oseId: number | string): Promise<string | null>;
  getVoucherUrl(oseId: number | string): Promise<string | null>;
  
  // Cancelación
  cancelShipment(guideNumberOrOseId: string | number): Promise<boolean>;
  
  // Salud
  checkSessionHealth(): Promise<{ healthy: boolean; ttlSeconds?: number }>;
}

export const SHIPPING_PORT = Symbol('IShippingPort');
export const OLVA_SHIPPING_PORT = Symbol('IOlvaShippingPort');