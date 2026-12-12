// Tipos de dominio para el módulo de Envíos Shalom Pro

export type ShipmentStatus = 'pending' | 'in_transit' | 'delivered' | 'held' | 'cancelled';

export interface ShippingAgency {
  id: number;
  name: string;
  department: string;
  province?: string;
  district?: string;
  address?: string;
  ubigeo?: string;
  phone?: string;
  lat?: number;
  lng?: number;
}

export interface TimelineEvent {
  step: string;
  title: string;
  detail: string;
  time: string;
  state: 'completed' | 'current' | 'pending';
}

/**
 * T26 — bulto por envío + ADVERTENCIA de ruta (viene en la cotización
 * `GET /shipping/couriers/shalom-products` y en cada ficha Shalom del
 * listado `GET /shipping/shipments`).
 *
 * `sendable:false` → el bulto NO es enviado por ESA ruta y la decisión
 * (otra sucursal / otra courier / registro manual) es del EQUIPO: FUSE nunca
 * cambia agencia ni courier por su cuenta. `sendable:null` → sin datos reales.
 */
export type ShalomBoxFitSource = 'quoted_tier' | 'default_package';

export interface ShalomCategoryRef {
  id: number;
  title: string;
  /** Etiqueta con la que el equipo cotiza («Caja Paquete M» → «Caja M»). */
  label: string;
  limitsCmKg: { widthCm: number; heightCm: number; lengthCm: number; weightKg: number };
}

export interface ShalomRouteBoxFit {
  box: {
    width: number;
    height: number;
    length: number;
    weight: number;
    source: ShalomBoxFitSource;
    tier: string | null;
  };
  route: { origin: number; destiny: number | null; known: boolean };
  /** Categoría MÁXIMA que la ruta admite (ej.: «La ruta admite hasta Caja M …»). */
  maxCategoryOnRoute: ShalomCategoryRef | null;
  /** Categoría en la que clasifica el bulto resuelto (null si no es enviabile). */
  selectedCategory: (Omit<ShalomCategoryRef, 'limitsCmKg'> & {
    limitsCmKg: ShalomCategoryRef['limitsCmKg'] | null;
  }) | null;
  sendable: boolean | null;
  message: string | null;
  verdict: string | null;
  reason: string | null;
}

export interface ShippingShipment {
  id: string;
  carrier?: 'shalom' | 'olva' | 'recojo';
  orderNumber: string;
  /** T28 — guía REAL de la courier; null = «pendiente de emisión» (nunca una
   *  guía derivada del número del pedido). */
  guideNumber: string | null;
  /** T28 — PIN devuelto por la courier; null = «se genera con la guía». */
  securityCode: string | null;
  customerName: string;
  customerDoc: string;
  /** T28 — teléfono REAL de la orden (Shopify); null = «Sin teléfono» (nunca
   *  un número derivado del DNI). */
  customerPhone: string | null;
  origin: string;
  originAgencyId: number;
  destination: string;
  destinationAgencyId: number;
  destCoords: [number, number];
  status: ShipmentStatus;
  statusLabel: string;
  /** T28 — ETA real de la courier; null = «pendiente de la courier» (nunca una
   *  hora inventada). */
  eta: string | null;
  /** HU-007 CA-5 — retención POR CONTRACARGO real (fraud_hold persistido en
   *  backend, auditada); null/false = sin retención. */
  fraudHold?: boolean;
  fraudHoldReason?: string | null;
  /** Petición P2/P3 — elección de entrega del cliente (precarga editable).
   *  `deliveryBranchFound === false` = la agencia elegida ya no está en el
   *  catálogo vigente: se conserva el texto para revisión del operador. */
  deliveryMode?: string | null;
  deliveryCourier?: 'shalom' | 'olva' | null;
  deliveryBranchId?: string | null;
  deliveryBranchName?: string | null;
  deliveryBranchAddress?: string | null;
  deliveryBranchDepartment?: string | null;
  deliveryChoiceConflict?: boolean;
  deliveryBranchFound?: boolean | null;
  currentStep: number; // 1 a 6
  timeline: TimelineEvent[];
  weightKg: number;
  packageType: string;
  /** Tier de bulto cotizada («Caja XS»/«Caja M»); null si no se cotizó tier. */
  packageTier?: string | null;
  /** T26 — categoría máxima de la ruta + veredicto del bulto (solo Shalom). */
  boxFit?: ShalomRouteBoxFit | null;
  amountPen: number;
  orderTotalPen?: number;
  lat?: number;
  lng?: number;
  createdAt: string;
  updatedAt: string;
}

export interface ShippingQuoteInput {
  originAgencyId: number;
  destinationAgencyId: number;
  weightKg: number;
  widthM?: number;
  heightM?: number;
  lengthM?: number;
}

export interface ShippingQuoteResult {
  amountPen: number;
  estimatedDeliveryHours: number;
  tariffBreakdown?: {
    sobre?: number;
    cajapaquetexxs?: number;
    cajapaquetexs?: number;
    cajapaquetes?: number;
    cajapaquetem?: number;
    cajapaquetel?: number;
  };
}

export interface CreateShipmentInput {
  orderId?: string;
  senderDocument: string;
  senderPhone: string;
  receiverFullName: string;
  receiverDocument: string;
  receiverPhone: string;
  originAgencyId: number;
  destinationAgencyId: number;
  contentDescription: string;
  declaredValuePen: number;
  packageCount: number;
  pickupPin?: string;
}

export interface CreateShipmentResult {
  success: boolean;
  trackingNumber: string;
  guideNumber: string;
  costPen: number;
  voucherUrl?: string;
  error?: string;
}

export interface LiveStats {
  activeShipments: number;
  deliveredToday: number;
  fraudAlerts: number;
  apiLatencyMs: number;
}

export interface ShipmentFilters {
  status?: ShipmentStatus | 'all';
  department?: string;
  search?: string;
  page?: number;
  limit?: number;
}
