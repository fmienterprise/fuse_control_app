/**
 * Puerto de datos (G-04): todo el acceso a `orders_journal` de envíos vive
 * detrás de este puerto; el adaptador Prisma (infraestructura) ejecuta el SQL
 * exacto que antes llevaba el controlador.
 */
export const SHIPPING_DATA_PORT = Symbol('SHIPPING_DATA_PORT');
export interface ShippingOrderRef {
  id: string;
  orderNumber: string;
}

export interface FraudHoldChange {
  held: boolean;
  reason: string | null;
  actor: string;
}

export interface DeliveryBranchChange {
  securityCode: string | null;
  officeId: string | null;
  officeName: string | null;
  officeAddress: string | null;
}

export interface StagedOlvaLabel {
  guideNumber: string;
  orderHint: string;
  receiverDocument: string | null;
  receiverPhone: string | null;
  receiverName: string | null;
  costPen: string | null;
  filename: string | null;
  documentUrl: string | null;
}

export interface GuideRecordInput {
  orderId: string;
  carrier: 'shalom' | 'olva';
  guideNumber: string;
  securityCode?: string | null;
  shalomClave?: string | null;
  documentUrl?: string | null;
  source: 'courier_api' | 'manual_operator';
  oseId?: number | null;
}

export interface ShippingDataPort {
  /** Pedido en la ventana de 50 recientes (mismo orden que el listado). */
  findOrderWindow(orderNumber: string): Promise<{ order: any; idx: number }>;
  /**
   * Tier cotizada (`quote_bulto`) por pedido para el bulto del listado.
   * Con `orderNumber` (opcional) la lectura se acota al UN pedido — la
   * cadena del historial; sin él, la lista completa de siempre.
   */
  fetchQuoteBultoTiers(
    orderNumber?: string,
  ): Promise<Array<{ id: string; quote_bulto: string | null }>>;
  /** Fila de tracking (con fallback si la columna snapshot no existe). */
  findShipmentTrackingRow(orderNumber: string): Promise<any | null>;
  /** Carrier/guía/OSE/documento de la guía de un pedido. */
  findShippingDocumentRow(orderId: string): Promise<any | null>;
  /** Sanidad: persiste el OSE id resuelto para no repetir la búsqueda. */
  persistOseId(orderId: string, oseId: number): Promise<void>;
  /** Referencia de pedido por id UUID o número. */
  findOrderRef(idOrOrderNumber: string): Promise<ShippingOrderRef | null>;
  /** Retención por contracargo (HU-007 CA-5). */
  applyFraudHold(orderId: string, change: FraudHoldChange): Promise<void>;
  getFraudHold(orderId: string): Promise<Record<string, any>>;
  /** Fila para el cambio de courier (T28). */
  findCarrierSwitchRow(idOrOrderNumber: string): Promise<any | null>;
  setShippingCarrier(orderId: string, carrier: string): Promise<void>;
  /** Clave manual Shalom (T29). */
  findClaveOrder(orderNumber: string): Promise<any | null>;
  setShalomClave(orderId: string, shalomClave: string): Promise<void>;
  /** Autocompletado de la extensión Olva (S8). */
  findPrefillRow(orderId: string): Promise<any | null>;
  /** Enrutado del rótulo Olva por destinatario (S8). */
  findPhoneCandidateOrders(
    excludeOrderId: string,
    phoneLast9: string,
    limit: number,
  ): Promise<Array<{ id: string; orderNumber: string }>>;
  stageOlvaLabel(row: StagedOlvaLabel): Promise<void>;
  persistGuideRecord(record: GuideRecordInput): Promise<void>;
  applyDeliveryBranch(orderId: string, branch: DeliveryBranchChange): Promise<void>;
  applySecurityCode(orderId: string, securityCode: string | null): Promise<void>;
  applyQuoteTariffIfEmpty(orderId: string, amount: string): Promise<void>;
  /** Snapshot de seguimiento Olva (S35-API). */
  findGuideRow(orderId: string): Promise<any | null>;
  saveTrackingSnapshot(orderId: string, snapshotJson: string): Promise<void>;
}
