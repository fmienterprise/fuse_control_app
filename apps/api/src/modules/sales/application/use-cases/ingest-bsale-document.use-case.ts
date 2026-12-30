import { Inject, Injectable, Optional } from '@nestjs/common';
import { OrderState, ShippingServiceVariant } from '@fuse/shared-types';
import {
  CreateOrderLineInput,
  IOrderJournalRepository,
  ORDER_JOURNAL_REPOSITORY,
  OrderChannel,
} from '../../domain/order-journal.repository';
import { BsaleErpAdapter } from '../../../../shared/adapters/bsale/bsale-erp.adapter';
import { resolveBsaleAddress } from '../../../../shared/adapters/bsale/bsale-address';
import { AUDIT_LOG_PORT, IAuditLogPort } from '../ports/audit-log.port';

export interface IngestBsaleDocumentPayload {
  bsaleDocumentId: number;
  // el documento ya existe en BSale; FUSE no lo emite
}

export interface IngestBsaleDocumentResult {
  success: boolean;
  salesId: string; // orderJournal.id
  isDuplicate: boolean;
  channel: 'WEB' | 'REDES' | 'TIENDA';
}

export type BsaleDocumentRaw = Record<string, any>;

const LIMA_NORTE_OFFICE_ID = 3;

function extractNumericId(value: any): number | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'object') {
    const rawId = value.id;
    if (rawId !== null && rawId !== undefined && rawId !== '') {
      const parsed = Number(rawId);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
    }
    if (typeof value.href === 'string') {
      const match = value.href.match(/\/(\d+)\.json(?:\?|$)/);
      if (match) {
        const parsed = Number(match[1]);
        return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
      }
    }
    return undefined;
  }
  if (value === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function unwrapCollection(raw: any): any[] {
  if (Array.isArray(raw)) return raw;
  if (raw && Array.isArray(raw.items)) return raw.items;
  return [];
}

function parseBsaleTimestamp(raw: any): Date | null {
  if (!raw) return null;
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) return raw;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = raw < 1e12 ? raw * 1000 : raw;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const asNumber = Number(raw);
    if (Number.isFinite(asNumber)) {
      const ms = asNumber < 1e12 ? asNumber * 1000 : asNumber;
      const d = new Date(ms);
      return Number.isNaN(d.getTime()) ? null : d;
    }
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

export function resolveSellerId(doc: BsaleDocumentRaw): number | undefined {
  const sellers = unwrapCollection(doc?.sellers);
  return (
    extractNumericId(sellers[0]) ??
    extractNumericId(doc?.seller) ??
    extractNumericId(doc?.sellerId) ??
    extractNumericId(doc?.seller_id) ??
    extractNumericId(doc?.user) ??
    extractNumericId(doc?.userId) ??
    extractNumericId(doc?.user_id)
  );
}

export function resolveDocumentTypeId(doc: BsaleDocumentRaw): number | undefined {
  return (
    extractNumericId(doc?.documentType) ??
    extractNumericId(doc?.document_type) ??
    extractNumericId(doc?.documentTypeId) ??
    extractNumericId(doc?.document_type_id)
  );
}

export function resolveOfficeId(doc: BsaleDocumentRaw): number | undefined {
  return (
    extractNumericId(doc?.office) ??
    extractNumericId(doc?.officeId) ??
    extractNumericId(doc?.office_id)
  );
}

export function resolveChannel(doc: BsaleDocumentRaw): OrderChannel {
  const sellerId = resolveSellerId(doc);
  const typeId = resolveDocumentTypeId(doc);
  if (sellerId === 8) return 'WEB';
  if (sellerId === 10) return 'REDES';
  if (sellerId === 7) return 'TIENDA';
  // fallback por tipo si seller no coincide
  if (typeId === 45) return 'REDES';
  if (typeId === 49 || typeId === 50) return 'WEB';
  return 'TIENDA';
}

function mapBsaleStateToInternal(doc: BsaleDocumentRaw): {
  state: OrderState;
  errorCode: string | null;
} {
  const rawState = Number(doc?.state ?? doc?.status ?? 0);
  if (rawState === 1) {
    return { state: OrderState.FAILED, errorCode: 'BSALE_VOIDED' };
  }
  return { state: OrderState.COMPLETED, errorCode: null };
}

function resolveAttrDisplayValue(attr: any): string {
  const rawVal =
    typeof attr?.value === 'string'
      ? attr.value.trim()
      : attr?.value !== null && attr?.value !== undefined
        ? String(attr.value).trim()
        : '';
  const details = Array.isArray(attr?.details)
    ? attr.details
    : Array.isArray(attr?.details?.items)
      ? attr.details.items
      : null;
  if (details) {
    const matched = details.find((d: any) => String(d?.id ?? '') === rawVal);
    const label = matched?.name ?? details[0]?.name;
    if (typeof label === 'string' && label.trim()) {
      return label.trim();
    }
    if (/^\d+$/.test(rawVal)) {
      return '';
    }
  }
  return rawVal;
}

function readAttrValue(attributes: any[], ...names: string[]): string | null {
  const targets = names.map((n) => n.trim().toUpperCase());
  // Attribute order in BSale is not semantic: DIRECCION must win over the
  // AGENCIA fallback even when AGENCIA appears first in the document.
  for (const target of targets) {
    for (const attr of attributes) {
      const rawName = String(attr?.name ?? attr?.dynamicAttribute?.name ?? '')
        .trim()
        .toUpperCase();
      if (!rawName || rawName !== target) continue;
      const val = resolveAttrDisplayValue(attr);
      if (val) return val;
    }
  }
  return null;
}

export function extractClientInfo(
  doc: BsaleDocumentRaw,
  attributes: any[] = unwrapCollection(doc?.attributes),
): {
  customerDniRuc: string;
  customerName: string;
  customerPhone: string | null;
  customerAddress: string | null;
  customerDistrict: string | null;
  customerProvince: string | null;
  customerCarrierHint: string | null;
} {
  const client =
    doc?.client && typeof doc.client === 'object' && !Array.isArray(doc.client) ? doc.client : {};
  const attrDni = readAttrValue(attributes, 'DNI', 'RUC', 'DNI/RUC', 'DNI / RUC');
  const customerDniRuc =
    String(client.code ?? '').trim() ||
    String(doc?.clientCode ?? doc?.client_code ?? '').trim() ||
    attrDni ||
    '';
  const fullName = [client.firstName ?? client.first_name, client.lastName ?? client.last_name]
    .map((part) => (typeof part === 'string' ? part.trim() : ''))
    .filter(Boolean)
    .join(' ');
  const company = typeof client.company === 'string' ? client.company.trim() : '';
  const fallbackName =
    typeof doc?.clientName === 'string'
      ? doc.clientName.trim()
      : typeof doc?.client_name === 'string'
        ? doc.client_name.trim()
        : '';
  const customerName = company || fullName || fallbackName || 'Cliente BSale';

  const rawPhone =
    (typeof client.phone === 'string' ? client.phone.trim() : '') ||
    readAttrValue(attributes, 'NRO DE CELULAR', 'CELULAR', 'TELEFONO', 'TELÉFONO') ||
    '';
  const rawAddress =
    (typeof doc?.address === 'string' ? doc.address.trim() : '') ||
    (typeof client.address === 'string' ? client.address.trim() : '') ||
    readAttrValue(attributes, 'DIRECCION', 'DIRECCIÓN', 'AGENCIA') ||
    '';
  const rawDistrict =
    (typeof doc?.district === 'string' ? doc.district.trim() : '') ||
    (typeof doc?.city === 'string' ? doc.city.trim() : '') ||
    (typeof client.district === 'string' ? client.district.trim() : '') ||
    (typeof client.city === 'string' ? client.city.trim() : '') ||
    readAttrValue(attributes, 'CIUDAD', 'DISTRITO') ||
    '';

  // Keep street and location in their actual fields even when BSale attributes
  // are reversed; existing rows are normalized again by shipment consumers.
  const addressParts = resolveBsaleAddress({ address: rawAddress, district: rawDistrict });
  const rawProvince =
    (typeof addressParts.province === 'string' ? addressParts.province.trim() : '') ||
    (typeof doc?.province === 'string' ? doc.province.trim() : '') ||
    (typeof client.province === 'string' ? client.province.trim() : '') ||
    '';

  return {
    customerDniRuc,
    customerName,
    customerPhone: rawPhone || null,
    customerAddress: addressParts.street || null,
    customerDistrict: addressParts.districtRaw || null,
    customerProvince: rawProvince || null,
    customerCarrierHint: readAttrValue(attributes, 'AGENCIA'),
  };
}

const SALES_CHANNEL_ALIASES: Record<string, string> = {
  ING: 'INSTAGRAM',
  IG: 'INSTAGRAM',
  INSTAGRAM: 'INSTAGRAM',
  WSP: 'WHATSAPP',
  WA: 'WHATSAPP',
  WHATSAPP: 'WHATSAPP',
  FB: 'FACEBOOK',
  FACEBOOK: 'FACEBOOK',
  TT: 'TIKTOK',
  TK: 'TIKTOK',
  TIKTOK: 'TIKTOK',
};

function normalizeSalesChannelLabel(raw: string | null): string | null {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed || /^\d+$/.test(trimmed)) return null;
  return SALES_CHANNEL_ALIASES[trimmed.toUpperCase()] ?? trimmed;
}

/**
 * T32 (S28) / S36 — Extrae canal de venta (`CANAL DE VENTA` / `CANAL VENTA`,
 * resolviendo dropdowns `details[0].name` y normalizando abreviaturas) y
 * usuario de red (`USUARIO DE REDES` / `USUARIOS REDES`) desde los atributos
 * dinámicos de BSale para persistirlos en Postgres (`sales_channel` /
 * `seller_name`).
 */
export function extractSalesChannelAttributes(attributes: any[] = []): {
  salesChannel: string | null;
  sellerName: string | null;
} {
  const rawChannel = readAttrValue(attributes, 'CANAL DE VENTA', 'CANAL VENTA', 'CANAL');
  return {
    salesChannel: normalizeSalesChannelLabel(rawChannel),
    sellerName: readAttrValue(attributes, 'USUARIO DE REDES', 'USUARIOS REDES', 'USUARIO REDES'),
  };
}

/**
 * Instagram del cliente en venta web BSale: solo cuando el canal normalizado
 * es INSTAGRAM y `USUARIO DE REDES` es un handle válido. Persiste en
 * `customer_instagram` igual que la vía Shopify (Address2 tramo 3).
 */
export function deriveCustomerInstagram(
  salesChannel: string | null,
  sellerName: string | null,
): string | null {
  if (salesChannel !== 'INSTAGRAM') return null;
  const handle = String(sellerName ?? '').trim().replace(/^@/, '');
  return /^[A-Za-z0-9._]{1,30}$/.test(handle) ? `@${handle}` : null;
}

export function extractOrderLines(doc: BsaleDocumentRaw): {
  lines: CreateOrderLineInput[];
  shippingServiceVariantId: number | null;
} {
  const rawDetails = unwrapCollection(doc?.details ?? doc?.items).filter(
    (detail: any) => detail && typeof detail === 'object',
  );
  let shippingServiceVariantId: number | null = null;

  const lines: CreateOrderLineInput[] = rawDetails.map((detail: any) => {
    const bsaleVariantId =
      extractNumericId(detail?.variant) ??
      extractNumericId(detail?.variantId) ??
      extractNumericId(detail?.variant_id) ??
      0;
    const quantity = Math.max(1, Number(detail?.quantity ?? 1) || 1);
    const unitGross = Number(
      detail?.totalUnitValue ?? detail?.unitValue ?? detail?.netUnitValue ?? 0,
    );
    const discountPen = Number(detail?.totalDiscount ?? 0);
    const netUnitValue = Number(detail?.netUnitValue ?? 0);
    const discountPercent = Number(detail?.discount ?? 0);

    const isShippingService =
      bsaleVariantId === ShippingServiceVariant.LIMA_Y_CALLAO ||
      bsaleVariantId === ShippingServiceVariant.PROVINCIA;

    if (isShippingService && shippingServiceVariantId === null) {
      shippingServiceVariantId = bsaleVariantId;
    }

    return {
      shopifyVariantId: null,
      bsaleVariantId,
      quantity,
      unitPricePen: Number.isFinite(unitGross) ? unitGross.toFixed(2) : '0.00',
      discountPen: Number.isFinite(discountPen) ? discountPen.toFixed(2) : '0.00',
      bsaleNetUnitValue: Number.isFinite(netUnitValue) ? netUnitValue : 0,
      bsaleDiscountPercent: Number.isFinite(discountPercent) ? discountPercent : 0,
      isShippingService,
      imageUrl: null,
    };
  });

  return { lines, shippingServiceVariantId };
}

function extractPaidAt(doc: BsaleDocumentRaw): Date {
  const generationDate = parseBsaleTimestamp(doc?.generationDate ?? doc?.generation_date);
  if (generationDate) return generationDate;
  const payments = unwrapCollection(doc?.payments);
  for (const payment of payments) {
    const paymentDate = parseBsaleTimestamp(
      payment?.recordDate ?? payment?.record_date ?? payment?.createdAt ?? payment?.created_at,
    );
    if (paymentDate) return paymentDate;
  }
  const emissionDate = parseBsaleTimestamp(
    doc?.emissionDate ?? doc?.emission_date,
  );
  return emissionDate ?? new Date();
}

interface ExistingOrderSyncInput {
  existing: any;
  bsaleDocumentId: number;
  documentTypeId: number;
  serialNumber: string | null;
  externalState: OrderState;
  externalErrorCode: string | null;
  channel: OrderChannel;
  attachDocumentIdentity?: boolean;
}

@Injectable()
export class IngestBsaleDocumentUseCase {
  constructor(
    @Inject(ORDER_JOURNAL_REPOSITORY) private readonly repo: IOrderJournalRepository,
    private readonly bsaleErp: BsaleErpAdapter,
    @Inject(AUDIT_LOG_PORT)
    private readonly audit: IAuditLogPort,
  ) {}

  private duplicateResult(existing: any, channel: OrderChannel): IngestBsaleDocumentResult {
    return {
      success: true,
      salesId: existing.id,
      isDuplicate: true,
      channel: (existing.channel as OrderChannel) || channel,
    };
  }

  /** Apply only the external void transition; active reads never resurrect FAILED. */
  private async synchronizeExistingOrder(
    input: ExistingOrderSyncInput,
  ): Promise<IngestBsaleDocumentResult> {
    const {
      existing,
      bsaleDocumentId,
      documentTypeId,
      serialNumber,
      externalState,
      externalErrorCode,
      channel,
      attachDocumentIdentity = false,
    } = input;
    const result = this.duplicateResult(existing, channel);
    const isVoided = externalState === OrderState.FAILED && externalErrorCode === 'BSALE_VOIDED';
    if (!isVoided) return result;

    const existingSerialNumber = String(existing.bsaleSerialNumber ?? '').trim();
    const hasIdentityConflict =
      (existing.bsaleDocumentId !== null &&
        existing.bsaleDocumentId !== undefined &&
        Number(existing.bsaleDocumentId) !== bsaleDocumentId) ||
      (existing.documentTypeId !== null &&
        existing.documentTypeId !== undefined &&
        Number(existing.documentTypeId) !== documentTypeId) ||
      Boolean(existingSerialNumber && serialNumber && existingSerialNumber !== serialNumber);
    if (hasIdentityConflict) return result;

    const alreadyVoided =
      existing.state === OrderState.FAILED && existing.errorCode === 'BSALE_VOIDED';
    const identityPatch: { bsaleDocumentId?: number; bsaleSerialNumber?: string } = {};

    if (attachDocumentIdentity) {
      if (existing.bsaleDocumentId === null || existing.bsaleDocumentId === undefined) {
        identityPatch.bsaleDocumentId = bsaleDocumentId;
      }
      if (!existingSerialNumber && serialNumber) {
        identityPatch.bsaleSerialNumber = serialNumber;
      }
    }

    const hasIdentityPatch =
      identityPatch.bsaleDocumentId !== undefined || identityPatch.bsaleSerialNumber !== undefined;
    if (alreadyVoided && !hasIdentityPatch) return result;
    if (!this.repo.transitionToBsaleVoided) {
      throw new Error(`ORDER_STATE_SYNC_UNAVAILABLE: ${existing.id}`);
    }

    const wonTransition = await this.repo.transitionToBsaleVoided(
      {
        orderId: existing.id,
        state: existing.state as OrderState,
        errorCode: existing.errorCode ?? null,
        salesId: existing.salesId ?? null,
        bsaleDocumentId: existing.bsaleDocumentId ?? null,
        bsaleSerialNumber: existing.bsaleSerialNumber ?? null,
        documentTypeId: existing.documentTypeId ?? null,
      },
      identityPatch,
    );
    if (!wonTransition) return result;

    if (!alreadyVoided) {
      const auditDocumentId = existing.bsaleDocumentId ?? bsaleDocumentId;
      const auditSerialNumber = existing.bsaleSerialNumber || serialNumber;
      const orderLabel = existing.orderNumber || existing.salesId || existing.id;
      await this.audit.write({
        userId: null,
        actorRole: 'Sistema',
        actionCode: 'SALE_DOCUMENT_VOIDED',
        targetRef: existing.id,
        payloadDiff: {
          orderNumber: existing.orderNumber ?? null,
          salesId: existing.salesId ?? null,
          bsaleDocumentId: auditDocumentId,
          bsaleSerialNumber: auditSerialNumber,
          documentTypeId,
          previousState: existing.state,
          previousErrorCode: existing.errorCode ?? null,
          state: OrderState.FAILED,
          errorCode: 'BSALE_VOIDED',
          text: `Venta ${orderLabel} anulada en BSale — Doc #${auditDocumentId}${auditSerialNumber ? ` (${auditSerialNumber})` : ''}. Estado anterior: ${existing.state}.`,
        },
      });
    }

    return result;
  }

  async execute(payload: IngestBsaleDocumentPayload): Promise<IngestBsaleDocumentResult> {
    const bsaleDocumentId = Number(payload?.bsaleDocumentId);
    if (!Number.isFinite(bsaleDocumentId) || bsaleDocumentId <= 0) {
      throw new Error(`INVALID_BSALE_DOCUMENT_ID: ${String(payload?.bsaleDocumentId)}`);
    }

    const { document: doc, rawAttributes } =
      await this.bsaleErp.readDocumentWithAttributes(bsaleDocumentId);
    if (!doc || typeof doc !== 'object') {
      throw new Error(`BSALE_DOCUMENT_NOT_FOUND: ${bsaleDocumentId}`);
    }

    const documentTypeId = resolveDocumentTypeId(doc);
    if (!documentTypeId) {
      throw new Error(`BSALE_DOCUMENT_MISSING_TYPE: documento ${bsaleDocumentId}`);
    }

    const channel = resolveChannel(doc);
    const serialNumber =
      typeof doc.serialNumber === 'string' && doc.serialNumber.trim()
        ? doc.serialNumber.trim()
        : typeof doc.serial_number === 'string' && doc.serial_number.trim()
          ? doc.serial_number.trim()
          : null;
    const { state, errorCode } = mapBsaleStateToInternal(doc);
    const docSalesId = typeof doc.salesId === 'string' ? doc.salesId.trim() : '';

    // 1. Idempotencia estricta por (bsaleDocumentId, documentTypeId)
    const existingByDoc = await this.repo.findByBsaleDocumentId(bsaleDocumentId, documentTypeId);
    if (existingByDoc) {
      return this.synchronizeExistingOrder({
        existing: existingByDoc,
        bsaleDocumentId,
        documentTypeId,
        serialNumber,
        externalState: state,
        externalErrorCode: errorCode,
        channel,
      });
    }

    // Defensa adicional: si el documento BSale fue emitido por FUSE para una orden Shopify
    // (salesId = SHOPIFY-<id>) y aún está en tránsito de conciliación sin bsaleDocumentId poblado.
    if (docSalesId && this.repo.findBySalesId) {
      const existingBySalesId = await this.repo.findBySalesId(docSalesId);
      if (existingBySalesId) {
        return this.synchronizeExistingOrder({
          existing: existingBySalesId,
          bsaleDocumentId,
          documentTypeId,
          serialNumber,
          externalState: state,
          externalErrorCode: errorCode,
          channel,
          attachDocumentIdentity: true,
        });
      }
    }

    // A pre-reissue document keeps the old SHOPIFY-* salesId. Locate the current
    // order by Shopify ID, but synchronize only if the document or exact current
    // salesId still matches; otherwise this is a stale historical read.
    const shopifyMatch = docSalesId.match(/^SHOPIFY-(\d+)(?:-R\d+)?$/);
    if (shopifyMatch) {
      const currentByShopify = await this.repo.findByShopifyOrderId(shopifyMatch[1]);
      if (currentByShopify) {
        const sameDocument =
          Number(currentByShopify.bsaleDocumentId) === bsaleDocumentId &&
          Number(currentByShopify.documentTypeId) === documentTypeId;
        const sameSalesId = String(currentByShopify.salesId ?? '').trim() === docSalesId;
        if (!sameDocument && !sameSalesId) {
          return this.duplicateResult(currentByShopify, channel);
        }
        return this.synchronizeExistingOrder({
          existing: currentByShopify,
          bsaleDocumentId,
          documentTypeId,
          serialNumber,
          externalState: state,
          externalErrorCode: errorCode,
          channel,
          attachDocumentIdentity: sameSalesId,
        });
      }
    }

    const sellerId = resolveSellerId(doc) ?? null;
    const officeId = resolveOfficeId(doc) ?? LIMA_NORTE_OFFICE_ID;

    const orderNumber =
      serialNumber ||
      (doc.number !== undefined && doc.number !== null && String(doc.number).trim()
        ? String(doc.number).trim()
        : `BSALE-${bsaleDocumentId}`);

    const totalRaw = Number(doc.totalAmount ?? doc.total_amount ?? doc.total ?? 0);
    const grossTotalPen = Number.isFinite(totalRaw) ? totalRaw.toFixed(2) : '0.00';

    const attrs =
      Array.isArray(rawAttributes) && rawAttributes.length > 0
        ? rawAttributes
        : unwrapCollection(doc?.attributes);
    const {
      customerDniRuc,
      customerName,
      customerPhone,
      customerAddress,
      customerDistrict,
      customerProvince,
      customerCarrierHint,
    } = extractClientInfo(doc, attrs);
    const { salesChannel, sellerName } = extractSalesChannelAttributes(attrs);
    const customerInstagram = deriveCustomerInstagram(salesChannel, sellerName);
    const { lines, shippingServiceVariantId } = extractOrderLines(doc);
    const paidAt = extractPaidAt(doc);
    const paymentsCount = unwrapCollection(doc.payments).length;

    let created: any;
    try {
      created = await this.repo.createOrderWithLines({
        shopifyOrderId: null,
        orderNumber,
        salesId: `BSALE-${bsaleDocumentId}`,
        source: 'BSALE',
        channel,
        state,
        errorCode,
        documentTypeId,
        shippingServiceVariantId,
        bsaleDocumentId,
        bsaleSerialNumber: serialNumber,
        sellerId,
        customerDniRuc,
        customerName,
        grossTotalPen,
        paidAt,
        shopifyCreatedAt: null,
        ...(customerProvince ? { customerProvince } : {}),
        ...(salesChannel ? { salesChannel } : {}),
        ...(sellerName ? { sellerName } : {}),
        ...(customerInstagram ? { customerInstagram } : {}),
        lines,
      });
    } catch (err: any) {
      // Idempotencia ante carrera concurrente (P2002 en bsaleDocumentId_documentTypeId o salesId)
      if (err?.code === 'P2002') {
        const concurrent = await this.repo.findByBsaleDocumentId(bsaleDocumentId, documentTypeId);
        if (concurrent) {
          return this.synchronizeExistingOrder({
            existing: concurrent,
            bsaleDocumentId,
            documentTypeId,
            serialNumber,
            externalState: state,
            externalErrorCode: errorCode,
            channel,
          });
        }
      }
      throw err;
    }

    if (
      (customerPhone || customerAddress || customerDistrict || customerCarrierHint) &&
      this.repo.saveContactFields
    ) {
      await this.repo.saveContactFields(created.id, {
        customerPhone,
        customerAddress,
        customerDistrict,
        customerCarrierHint,
      });
    }

    await this.audit.write({
      userId: null,
      actorRole: 'Sistema',
      actionCode: 'SALE_DOCUMENT_EMITTED',
      targetRef: created.id,
      payloadDiff: {
        source: 'BSALE',
        channel,
        bsaleDocumentId,
        bsaleSerialNumber: serialNumber,
        documentTypeId,
        sellerId,
        officeId,
        state,
        totalPen: grossTotalPen,
        linesCount: lines.length,
        paymentsCount,
        text: `Venta BSale registrada (${channel})${serialNumber ? ` — ${serialNumber}` : ` — Doc #${bsaleDocumentId}`}`,
      },
    });

    return {
      success: true,
      salesId: created.id,
      isDuplicate: false,
      channel,
    };
  }

  /**
   * T51 — Entrada del delta de anulaciones: aplica la transición
   * BSALE_VOIDED ya conocida por una señal externa (documento listado en
   * `state=1`, o Nota de Crédito/devolución cuyo `reference_document` apunta
   * al documento — el ojo ciego de `mapBsaleStateToInternal`, que solo ve
   * `state===1` y deja el original en `state:0`) SIN re-leer el documento en
   * BSale.
   *
   * Reutiliza exactamente la ruta existente (`synchronizeExistingOrder` →
   * CAS winner-only `transitionToBsaleVoided` + auditoría
   * `SALE_DOCUMENT_VOIDED`), por lo que conserva sus invariantes:
   * idempotencia (una sola transición por carrera), «active reads never
   * resurrect FAILED» y «solo el ganador audita».
   *
   * `applied` = la fila estaba activa y esta llamada dirigió la transición
   * por el CAS (una carrera perdida queda en `true`: la anulación ya la estaba
   * aplicando otro ciclo). `salesId` = id del journal encontrado, o null.
   */
  async applyVoidTransition(payload: {
    bsaleDocumentId: number;
    documentTypeId: number;
  }): Promise<{ applied: boolean; salesId: string | null }> {
    const bsaleDocumentId = Number(payload?.bsaleDocumentId);
    if (!Number.isFinite(bsaleDocumentId) || bsaleDocumentId <= 0) {
      throw new Error(`INVALID_BSALE_DOCUMENT_ID: ${String(payload?.bsaleDocumentId)}`);
    }
    const documentTypeId = Number(payload?.documentTypeId);
    if (!Number.isFinite(documentTypeId) || documentTypeId <= 0) {
      throw new Error(`INVALID_BSALE_DOCUMENT_TYPE_ID: ${String(payload?.documentTypeId)}`);
    }

    const existing = await this.repo.findByBsaleDocumentId(bsaleDocumentId, documentTypeId);
    if (!existing) return { applied: false, salesId: null };

    const wasActive = !(
      existing.state === OrderState.FAILED && existing.errorCode === 'BSALE_VOIDED'
    );
    await this.synchronizeExistingOrder({
      existing,
      bsaleDocumentId,
      documentTypeId,
      serialNumber: existing.bsaleSerialNumber ?? null,
      externalState: OrderState.FAILED,
      externalErrorCode: 'BSALE_VOIDED',
      channel: (existing.channel as OrderChannel) || resolveChannel({}),
    });
    return { applied: wasActive, salesId: existing.id };
  }
}
