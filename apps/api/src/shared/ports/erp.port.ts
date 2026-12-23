export interface ErpStockItem {
  variantId: number;
  productId?: number;
  sku?: string;
  quantity: number;
  quantityReserved: number;
  quantityAvailable: number;
}

export interface BsaleSalesDocumentInput {
  documentTypeId: number;
  officeId: number;
  /** Omitido cuando la instancia no expone vendedor por nombre. */
  sellerId?: number;
  priceListId: number;
  paymentTypeId: number;
  dispatch: number;
  salesId: string;
  clientId: number;
  /**
   * T24 — Observaciones del pedido AL MOMENTO de la creación (RES-CLI-002).
   * Regla real de BSale: los documentos emitidos no son editables, así que el
   * único instante en que el comentario puede escribirse es este POST. El
   * orquestador arma el texto («OBSERVACIONES: <textos> — <autores/fechas>»)
   * y el adaptador lo coloca en el `comment` de la PRIMERA línea de `details`
   * (campo documentado en docs oficiales BSale v1), acotado a 255 caracteres.
   */
  comment?: string;
  /**
   * §7.8 del contrato de emisión (bsale-emission-contract.md): atributos
   * dinámicos que BSale EXIGE en los tipos de venta 49/50 (códigos 106/107/108
   * en recojo y 92–99 en envío). Cada entrada usa el shape canónico de
   * `web_sale_attributes.py` (`dynamicAttributeId` + `description`).
   *
   * Regla de honestidad: SOLO viajan atributos con valor REAL del pedido
   * (teléfono/dirección/distrito de Shopify, DNI/RUC validado y las
   * observaciones locales). Los que no tienen dato real quedan AUSENTES
   * (nunca un valor inventado); sin ningún atributo la clave no viaja.
   */
  dynamicAttributes?: Array<{ dynamicAttributeId: number; description: string }>;
  /**
   * Unix (s) — fecha de emisión del script: medianoche UTC de la fecha de
   * paid_at en Lima (UTC-5). shopify_sale.py: order.emission_timestamp.
   */
  emissionDate?: number;
  /** Unix (s) — paid_at real. shopify_sale.py: order.payment_timestamp. */
  paymentRecordDate?: number;
  details: Array<{
    variantId: number;
    quantity: number;
    netUnitValue: number;
    discount: number;
    taxId: string;
  }>;
  totalAmountPen: number;
}

export interface BsaleDocumentEmissionResult {
  documentId: number;
  salesId: string;
  serialNumber?: string | null;
}

import { CustomerDocumentType } from '@fuse/shared-types';
/** Identidad del cliente BSale resuelta (o dada de alta) antes de emitir. */
export interface BsaleClientResolutionInput {
  /** DNI (8), CE (9), RUC (11) o Pasaporte del pedido — código del cliente en BSale. */
  code: string;
  /** Tipo de documento del cliente (DNI | CE | RUC | PASAPORTE). */
  documentType?: CustomerDocumentType | null;
  /** Nombre del cliente tal como vino de Shopify (se usa solo al dar de alta). */
  name: string;
  /** Omite la consulta RENIEC cuando el operador ya verificó/corrigió manualmente el cliente. */
  skipDniLookup?: boolean;
}

export interface BsaleClientResolutionResult {
  clientId: number;
  /** Nombre real validado por BSale/RENIEC, o null si no fue validado externamente. */
  resolvedName: string | null;
}

/** Atributos dinámicos leídos de un documento BSale (solo lectura). */
export interface BsaleDocumentAttributeRead {
  id?: number | null;
  name?: string | null;
  value?: string | null;
}

/** Comentario + atributos de un documento BSale, leídos con GET. */
export interface BsaleDocumentObservationRead {
  comment: string | null;
  attributes: BsaleDocumentAttributeRead[];
}

/** Precio de variante leído del catálogo de BSale (solo lectura). */
export interface ErpVariantPriceItem {
  variantId: number;
  productId?: number;
  productName?: string;
  sku: string;
  description?: string;
  /** Precio de venta con impuestos (IGV incluido) en PEN, o null si BSale no lo expone. */
  price: number | null;
  /** Valor unitario neto (sin IGV) en PEN, o null si BSale no lo expone. */
  netPrice: number | null;
}

export type ErpStockMovementType = 'ingreso' | 'salida' | 'ajuste';

export interface ErpStockHistoryQuery {
  bsaleVariantId?: number;
  sku?: string;
  officeId?: number;
}

/** Movimiento real de stock (recepción, consumo o ajuste) leído desde BSale. */
export interface ErpStockHistoryItem {
  /** Fecha ISO-8601 derivada de admissionDate / consumptionDate en BSale. */
  date: string;
  /** Tipo clasificado desde recepciones/consumos de BSale. */
  type: ErpStockMovementType;
  /** Delta con signo (+ en recepciones, - en consumos). */
  quantityDelta: number;
  /** Saldo resultante (`variantStock` del detalle BSale), o null si BSale no lo provee. */
  balance: number | null;
  /** Fuente del movimiento (siempre 'BSale'). */
  source: 'BSale';
  /** Detalle real (documento, número, nota) o null si BSale no lo incluye. */
  detail: string | null;
}

export interface BsaleDocumentShippingInput {
  bsaleDocumentId: number;
  recipient?: string;
  address?: string;
  municipality?: string;
  city?: string;
  observation?: string;
}

export interface BsaleDocumentShippingResult {
  shippingId: number;
  guideNumber?: number | null;
  /** Correlativo del DESPACHO creado en BSale (doc 47), p.ej. `DC01-5158`. */
  guideSerial?: string | null;
}

export interface BsaleDocumentVoidInput {
  /** Documento BSale emitido que se anula (venta 49/50/51…). */
  bsaleDocumentId: number;
  /**
   * Código que el operador reconoce del comprobante (`TK08-1077`). Solo para
   * los mensajes: BSale identifica el documento por su id interno.
   */
  bsaleDocumentNumber?: string | null;
  /** Motivo que viaja en la devolución / nota de crédito. */
  reason: string;
}

export interface BsaleDocumentVoidResult {
  /** Devolución creada (o reutilizada) en BSale. */
  returnId: number;
  creditNoteDocumentId: number | null;
  creditNoteNumber: number | null;
  /** `true` cuando ya existía una devolución para el documento (no se creó otra). */
  alreadyVoided: boolean;
}

export interface BsaleDocumentVoidState {
  /** `state` del documento en BSale (1 = anulado). */
  state: number;
  /** `true` cuando existe una devolución (nota de crédito) para el documento. */
  hasReturn: boolean;
  creditNoteDocumentId: number | null;
  creditNoteNumber: number | null;
}

export interface IErpPort {
  fetchOfficeStocks(officeId: number): Promise<ErpStockItem[]>;
  /**
   * Lectura paginada de precios del catálogo de variantes de BSale en la lista
   * de precios activa (`GET /v1/variants.json?limit=50&offset=<n>&expand=[product,prices]&price_list_id=<priceListId>`).
   * Solo lectura; nunca inventa precios.
   */
  fetchVariantPrices(): Promise<ErpVariantPriceItem[]>;
  /**
   * Unidad 3a — Lectura paginada del historial real de movimientos de stock en BSale
   * (`GET /v1/stocks/receptions.json` y `GET /v1/stocks/consumptions.json` + detalles).
   * Solo lectura; cero movimientos ni saldos inventados.
   */
  fetchStockHistory(query: ErpStockHistoryQuery): Promise<ErpStockHistoryItem[]>;
  emitSalesDocument(input: BsaleSalesDocumentInput): Promise<BsaleDocumentEmissionResult>;
  /**
   * Resuelve el clientId de BSale por código DNI/RUC (búsqueda primero,
   * alta solo si no existe). Lanza errores tipados (CLIENT_* / BSALE_HTTP_ERROR).
   */
  resolveOrCreateClient(input: BsaleClientResolutionInput): Promise<number>;
  /**
   * T24 (S20) — Resuelve o crea el cliente en BSale y devuelve también el
   * nombre real validado por BSale/RENIEC para persistirlo en FUSE.
   */
  resolveOrCreateClientWithName?(
    input: BsaleClientResolutionInput,
  ): Promise<BsaleClientResolutionResult>;
  /**
   * Espejo de observaciones FUSE hacia un documento BSale ya emitido.
   * Lanza COMMENT_MIRROR_FAILED con el detalle de cada intento.
   *
   * NOTA T24: en la instancia 18618 este camino responde
   * `400 The requested document is not editable` (documentos emitidos
   * bloqueados); el espejo post-emisión real usa `addClientNote`.
   */
  addDocumentComment(documentId: number, text: string): Promise<void>;
  /**
   * T24 — Espejo de observaciones al REGISTRO DEL CLIENTE (respaldo
   * post-emisión): `PUT /v1/clients/{id}.json` con fetch-merge del `note`
   * (entrada «[FUSE <fecha>] <texto>»). Devuelve el `note` resultante
   * verbatim para la auditoría. Lanza COMMENT_MIRROR_FAILED con el detalle.
   *
   * @param code DNI/RUC del pedido — se resuelve el cliente por igualdad exacta.
   * @param text Observación cruda (el adaptador agrega el prefijo [FUSE fecha]).
   */
  addClientNote(code: string, text: string): Promise<{ clientId: number; note: string }>;
  /**
   * HU-009 CA-1 — LECTURA de observaciones desde BSale (dirección contraria al
   * espejo): `GET /documents/{id}.json` (comment) +
   * `GET /documents/{id}/attributes.json` (atributos dinámicos).
   * Lanza BSALE_READ_FAILED cuando BSale no responde (el llamador lo traduce
   * a un estado de hueco honesto, nunca a datos guardados como nuevos).
   */
  readDocumentObservations(documentId: number): Promise<BsaleDocumentObservationRead>;
  /**
   * HU-009 CA-1 — LECTURA de la nota del cliente BSale (`GET /clients/{id}.json`
   * → `note`), resuelto por igualdad EXACTA de código DNI/RUC.
   * CLIENT_NOT_FOUND = el pedido no tiene cliente en BSale (no es un fallo de lectura).
   */
  readClientNote(code: string): Promise<{ clientId: number; note: string | null }>;
  /**
   * Despacho real en BSale (`POST /v1/shippings.json`) que descuenta stock del
   * documento emitido usando sus líneas reales de detalle.
   */
  createDocumentShipping?(
    input: BsaleDocumentShippingInput,
  ): Promise<BsaleDocumentShippingResult>;
  /**
   * Anula un documento BSale ya emitido. La API v1 no permite `DELETE`, así que
   * se emite una devolución por el total (`POST /v1/returns.json`) que genera la
   * nota de crédito y devuelve el stock. Idempotente: si el documento ya tiene
   * una devolución devuelve la existente (`alreadyVoided: true`) sin crear otra
   * (una segunda nota de crédito devolvería el stock dos veces).
   */
  voidDocument?(input: BsaleDocumentVoidInput): Promise<BsaleDocumentVoidResult>;
  /**
   * Estado de anulación de un documento BSale: `state === 1` cuando el
   * documento fue anulado, o `hasReturn === true` cuando existe una devolución
   * (nota de crédito) asociada. Solo lectura; la consulta es automática antes de
   * tocar la orden.
   */
  getDocumentVoidState?(
    bsaleDocumentId: number,
    bsaleDocumentNumber?: string | null,
  ): Promise<BsaleDocumentVoidState>;
  /**
   * Anula los despachos activos (`DC01`) asociados a un documento BSale
   * mediante `DELETE /v1/shippings/:id.json`, devolviendo el stock a la
   * oficina SIN anular ni modificar la boleta/ticket de venta.
   */
  voidDocumentShipping?(
    bsaleDocumentId: number,
    shippingSerial?: string | null,
  ): Promise<{ voidedShippingIds: number[]; alreadyVoided: boolean }>;
}

export const ERP_PORT = Symbol('IErpPort');
