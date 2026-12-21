import { OrderState } from '@fuse/shared-types';
export { ORDER_JOURNAL_REPOSITORY } from '../application/use-cases/ingest-paid-order.use-case';

export type OrderSource = 'SHOPIFY' | 'BSALE';
export type OrderChannel = 'WEB' | 'REDES' | 'TIENDA';

export interface CreateOrderLineInput {
  shopifyVariantId?: string | null;
  bsaleVariantId: number;
  quantity: number;
  unitPricePen: string | number;
  discountPen?: string | number;
  bsaleNetUnitValue?: string | number;
  bsaleDiscountPercent?: string | number;
  isShippingService?: boolean;
  imageUrl?: string | null;
}

export interface CreateOrderWithLinesInput {
  shopifyOrderId?: string | null;
  orderNumber: string;
  salesId: string;
  source?: OrderSource;
  channel?: OrderChannel;
  state?: OrderState;
  documentTypeId: number;
  shippingServiceVariantId?: number | null;
  bsaleDocumentId?: number | null;
  bsaleSerialNumber?: string | null;
  sellerId?: number | null;
  customerDniRuc?: string;
  customerDocumentType?: string | null;
  customerDocumentNumber?: string | null;
  customerName?: string;
  errorCode?: string | null;
  grossTotalPen: string | number;
  paidAt: Date;
  shopifyCreatedAt?: string | Date | null;
  customerPhone?: string | null;
  customerAddress?: string | null;
  customerDistrict?: string | null;
  customerProvince?: string | null;
  quoteBulto?: string | null;
  quoteZona?: string | null;
  quoteTariffPen?: string | null;
  customerCarrierHint?: string | null;
  // P2/P3 — elección de entrega del cliente (pantalla intermedia Shopify).
  deliveryMode?: string | null;
  deliveryCourier?: string | null;
  deliveryBranchId?: string | null;
  deliveryBranchName?: string | null;
  deliveryBranchAddress?: string | null;
  deliveryBranchDepartment?: string | null;
  deliveryChoiceSource?: string | null;
  deliveryChoiceConflict?: boolean | null;
  deliveryBranchFound?: boolean | null;
  deliveryAddress2Raw?: string | null;
  deliveryLatitude?: number | null;
  deliveryLongitude?: number | null;
  customerInstagram?: string | null;
  deliveryZip?: string | null;
  deliveryRegion?: string | null;
  salesChannel?: string | null;
  sellerName?: string | null;
  lines?: CreateOrderLineInput[];
}

export interface BsaleVoidSnapshot {
  orderId: string;
  state: OrderState;
  errorCode?: string | null;
  salesId?: string | null;
  bsaleDocumentId?: number | null;
  bsaleSerialNumber?: string | null;
  documentTypeId?: number | null;
}

export interface BsaleVoidIdentityPatch {
  bsaleDocumentId?: number;
  bsaleSerialNumber?: string;
}

export interface IOrderJournalRepository {
  findByShopifyOrderId(shopifyOrderId: string): Promise<any | null>;
  findByBsaleDocumentId(documentId: number, docTypeId: number): Promise<any | null>;
  findById?(id: string): Promise<any | null>;
  findBySalesId?(salesId: string): Promise<any | null>;
  createOrderWithLines(data: CreateOrderWithLinesInput | any): Promise<any>;
  saveState?(
    orderId: string,
    state: OrderState,
    patch?: {
      bsaleDocumentId?: number | null;
      bsaleSerialNumber?: string | null;
      customerName?: string | null;
      errorCode?: string | null;
      reviewContext?: any;
    },
  ): Promise<void>;
  transitionToBsaleVoided?(
    snapshot: BsaleVoidSnapshot,
    identityPatch?: BsaleVoidIdentityPatch,
  ): Promise<boolean>;
  saveContactFields?(
    orderId: string,
    contact: {
      customerPhone?: string | null;
      customerAddress?: string | null;
      customerDistrict?: string | null;
      customerCarrierHint?: string | null;
    },
  ): Promise<void>;
  /**
   * Corrige la modalidad (documentTypeId + variante de envío) de una fila
   * creada pero aún sin emitir. Lo usa la ingesta cuando Shopify delata el
   * retiro en tienda (PICK_UP) tras una primera pasada como envío.
   */
  reclassifyDeliveryModality?(
    orderId: string,
    modality: { documentTypeId: number; shippingServiceVariantId: number | null },
  ): Promise<void>;
}
