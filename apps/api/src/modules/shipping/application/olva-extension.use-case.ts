import { BadRequestException, HttpException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import {
  normalizeOlvaTracking,
  parseRemitoAnio,
} from '../../../shared/adapters/olva/olva-shipping.adapter';
import {
  DOCUMENT_STORAGE,
  DocumentStoragePort,
  StoredDocument,
  assertNoDataUri,
  buildShippingDocReference,
} from '../../../shared/ports/document-storage.port';
import { evaluateRecipientMatch, digitsOnly, phoneLast9 } from '../domain/label-routing';
import { TRACKING_STATUS_LABELS } from '../domain/tracking-status';
import { SHIPPING_AUDIT_PORT, ShippingAuditPort } from './ports/shipping-audit.port';
import { SHIPPING_DATA_PORT, ShippingDataPort } from './ports/shipping-data.port';
import { DualWriteOrdersService } from '../../sales/application/dual-write-orders.service';

export interface AttachOlvaGuideBody {
  guideNumber: string;
  costPen?: number | null;
  pdfBase64?: string | null;
  filename?: string | null;
  presaleId?: string | number | null;
  originLabel?: string | null;
  /** Destinatario real del carrito Olva (lo aporta la extensión). */
  receiverPhone?: string | null;
  receiverDocument?: string | null;
  receiverName?: string | null;
  /** PIN de recojo (4 dígitos) y metadatos de oficina cuando deliveryType === 'O'. */
  pickupPin?: string | null;
  deliveryType?: 'D' | 'O' | null;
  officeId?: string | null;
  officeName?: string | null;
  officeAddress?: string | null;
}

export interface OlvaTrackingSnapshotBody {
  rawPayload?: unknown;
  trackingNumber?: string;
  status?: string | null;
  statusLabel?: string | null;
  estimatedDelivery?: string | null;
  events?: Array<{
    at?: string | null;
    timestamp?: string | null;
    description?: string | null;
    location?: string | null;
  }>;
}

/**
 * S8 (T8a) — Adjunta guía Olva y rótulo PDF capturados post-pago desde la
 * extensión Chrome `fuse-x-olva`, y S35-API — persiste un snapshot real de
 * seguimiento Olva cuando la VPS sufre bloqueo WAF (202 sgcaptcha).
 */
@Injectable()
export class OlvaExtensionUseCase {
  private readonly logger = new Logger(OlvaExtensionUseCase.name);

  constructor(
    @Inject(SHIPPING_DATA_PORT) private readonly data: ShippingDataPort,
    @Optional() @Inject(SHIPPING_AUDIT_PORT) private readonly audit?: ShippingAuditPort,
    @Optional() @Inject(DOCUMENT_STORAGE) private readonly docs?: DocumentStoragePort,
    /** Fase 2 (T4) — espejo orders/order_shipments (opcional: tests legados sin él). */
    @Optional() private readonly dualWrite?: DualWriteOrdersService,
  ) {}

  async attachGuide(orderNumber: string, body: AttachOlvaGuideBody, user?: AuthUser) {
    const cleanGuide =
      typeof body?.guideNumber === 'string' ? body.guideNumber.trim() : '';
    if (!cleanGuide) {
      throw new BadRequestException(
        'guideNumber es obligatorio y debe ser un texto no vacío.',
      );
    }

    const { order } = await this.data.findOrderWindow(orderNumber);

    let documentUrl: string | null = null;
    if (typeof body?.pdfBase64 === 'string' && body.pdfBase64.trim()) {
      const cleanBase64 = body.pdfBase64
        .trim()
        .replace(/^data:application\/pdf;base64,/i, '')
        .trim();
      if (cleanBase64) {
        // Fase 1 (DB-02): el PDF NUNCA se persiste como data: URI en la base.
        // Va al storage (filesystem configurable) y en la columna solo entra
        // la referencia `shipping-docs/{storageKey}` (sha256 en el filename).
        if (!this.docs) {
          throw new HttpException(
            'DOCUMENT_STORAGE_UNAVAILABLE: no hay storage de documentos configurado; el rótulo no se guardó.',
            503,
          );
        }
        let stored: StoredDocument;
        try {
          stored = await this.docs.savePdf(order.id, Buffer.from(cleanBase64, 'base64'));
        } catch (err: any) {
          throw new HttpException(
            `DOCUMENT_STORAGE_UNAVAILABLE: no se pudo guardar el rótulo del pedido ${orderNumber}: ${err?.message ?? err}`,
            503,
          );
        }
        documentUrl = buildShippingDocReference(stored.storageKey);
        assertNoDataUri(documentUrl, 'shipping_document_url');
      }
    }

    const parsedCostPen =
      typeof body?.costPen === 'number' &&
      Number.isFinite(body.costPen) &&
      body.costPen > 0
        ? body.costPen
        : null;

    const cleanOriginLabel =
      typeof body?.originLabel === 'string' && body.originLabel.trim()
        ? body.originLabel.trim()
        : 'OLVA LIMA (Independencia)';

    const rawPickupPin = String(body?.pickupPin ?? '').trim();
    const cleanPin = /^\d{4}$/.test(rawPickupPin) ? rawPickupPin : null;
    const cleanOfficeId = String(body?.officeId ?? '').trim();
    const cleanOfficeName = String(body?.officeName ?? '').trim();
    const cleanOfficeAddress = String(body?.officeAddress ?? '').trim();
    const isStoreBranch = body?.deliveryType === 'O' && Boolean(cleanOfficeId);

    // --- Destinatario real del carrito Olva vs. pedido activo ---------------
    // La extensión pega la guía en el pedido que esté ACTIVO en FUSE; si el
    // operador estaba registrando a otro cliente, el rótulo caía en el pedido
    // equivocado (incidente 21/12: rótulo de Patrick sobre #1772).
    // Regla: jamás se pierde el PDF. Se rutea al pedido que corresponde, o si
    // no hay coincidencia única, va a la bandeja `olva_label_staging`.
    const receiverPhone = digitsOnly(body?.receiverPhone);
    const receiverDocument = digitsOnly(body?.receiverDocument);
    const receiverName =
      typeof body?.receiverName === 'string' ? body.receiverName.trim() : '';
    const { phoneMismatch, docMismatch } = evaluateRecipientMatch({
      receiverPhone,
      receiverDocument,
      activePhone: String((order as any).customer_phone ?? ''),
      activeDocument: String((order as any).customerDniRuc ?? ''),
    });

    let targetOrder: { id: string; orderNumber: string } = order;
    let redirectedFrom: string | null = null;
    let staged = false;

    if (phoneMismatch || docMismatch) {
      const candidates: Array<{ id: string; orderNumber: string }> =
        receiverPhone.length >= 8
          ? await this.data.findPhoneCandidateOrders(
              order.id,
              phoneLast9(receiverPhone),
              5,
            )
          : [];

      if (candidates.length === 1) {
        targetOrder = candidates[0];
        redirectedFrom = order.orderNumber;
      } else if (documentUrl) {
        // Sin coincidencia única: el PDF se guarda para asignarlo después.
        staged = true;
        assertNoDataUri(documentUrl, 'document_url');
        await this.data.stageOlvaLabel({
          guideNumber: cleanGuide,
          orderHint: order.orderNumber,
          receiverDocument: receiverDocument || null,
          receiverPhone: receiverPhone || null,
          receiverName: receiverName || null,
          costPen: parsedCostPen !== null ? parsedCostPen.toFixed(2) : null,
          filename: typeof body?.filename === 'string' ? body.filename : null,
          documentUrl,
        });
      } else {
        throw new BadRequestException(
          `OLVA_LABEL_RECIPIENT_MISMATCH: el destinatario del rótulo no corresponde al pedido ${orderNumber}. ` +
            'No se adjuntó nada; vuelve a intentarlo cuando llegue el PDF para guardarlo sin asignar.',
        );
      }
    }

    if (!staged) {
      assertNoDataUri(documentUrl, 'shipping_document_url');
      await this.data.persistGuideRecord({
        orderId: targetOrder.id,
        carrier: 'olva',
        guideNumber: cleanGuide,
        securityCode: cleanPin,
        documentUrl,
        source: 'olva_extension' as any,
        oseId: null,
      });

      if (isStoreBranch) {
        await this.data.applyDeliveryBranch(targetOrder.id, {
          securityCode: cleanPin,
          officeId: cleanOfficeId,
          officeName: cleanOfficeName || null,
          officeAddress: cleanOfficeAddress || null,
        });
      } else if (cleanPin !== null) {
        await this.data.applySecurityCode(targetOrder.id, cleanPin);
      }

      if (parsedCostPen !== null) {
        try {
          await this.data.applyQuoteTariffIfEmpty(targetOrder.id, parsedCostPen.toFixed(2));
        } catch {
          // best-effort: no bloquear la captura de guía si falla la tarifa
        }
      }

      // Fase 2 (T4) — dual-write: guide/security_code/delivery_branch/quote_tariff
      // → orders + order_shipments (solo si la guía quedó en un pedido real).
      await this.dualWrite?.syncOrder(targetOrder.id);
    }

    await this.audit?.write({
      userId: user?.id ?? null,
      actorRole: user?.role || 'Sistema',
      actionCode: staged ? 'OLVA_LABEL_STAGED' : 'OLVA_GUIDE_ATTACHED_FROM_EXTENSION',
      targetRef: staged ? order.id : targetOrder.id,
      payloadDiff: {
        orderNumber: staged ? order.orderNumber : targetOrder.orderNumber,
        guideNumber: cleanGuide,
        costPen: parsedCostPen,
        hasPdf: Boolean(documentUrl),
        ...(!staged ? { hasPickupPin: Boolean(cleanPin) } : {}),
        originLabel: cleanOriginLabel,
        ...(redirectedFrom ? { redirectedFrom } : {}),
        ...(staged
          ? { staged: true, receiver: receiverName || receiverDocument || receiverPhone }
          : {}),
      },
    });

    return {
      success: true,
      carrier: 'olva',
      orderId: staged ? order.id : targetOrder.id,
      orderNumber: staged ? null : targetOrder.orderNumber,
      guideNumber: cleanGuide,
      hasPdf: Boolean(documentUrl),
      pickupPin: cleanPin,
      ...(redirectedFrom ? { redirected: true, redirectedFrom } : {}),
      ...(staged
        ? {
            staged: true,
            message:
              'Rótulo guardado en la bandeja de rótulos sin asignar: el destinatario no coincide con ningún pedido abierto.',
          }
        : {}),
    };
  }

  /**
   * S35-API — Snapshot de seguimiento Olva enviado desde la extensión
   * residencial `FUSE × Olva` cuando la VPS sufre bloqueo WAF (202 sgcaptcha).
   */
  async saveTrackingSnapshot(orderNumber: string, body: OlvaTrackingSnapshotBody, user?: AuthUser) {
    const { order } = await this.data.findOrderWindow(orderNumber);

    const guideRow = await this.data.findGuideRow(order.id);

    const guideSeed = String(body?.trackingNumber || guideRow?.shipping_guide_number || '').trim();
    const parsed = parseRemitoAnio(guideSeed);
    const formattedGuide = parsed.formattedCode || guideSeed;

    let trackingNumber = formattedGuide;
    let status: string | null = null;
    let statusLabel: string | null = null;
    let estimatedDelivery: string | null = null;
    let events: Array<{ at: string | null; description: string; location: string | null }> = [];

    if (body?.rawPayload !== undefined && body?.rawPayload !== null) {
      const normalized = normalizeOlvaTracking(
        body.rawPayload,
        formattedGuide,
        parsed.remito,
        parsed.anio.slice(-2),
      );
      if (!normalized) {
        throw new BadRequestException(
          'OLVA_TRACKING_SNAPSHOT_INVALID: el payload de Olva no contiene estado ni eventos reales.',
        );
      }
      trackingNumber = normalized.tracking_number || formattedGuide;
      status = normalized.status ?? normalized.status_raw ?? null;
      const statusKey = String(status || '').toLowerCase();
      statusLabel =
        TRACKING_STATUS_LABELS[statusKey] || normalized.status || normalized.status_raw || null;
      estimatedDelivery = normalized.estimated_delivery ?? null;
      events = normalized.events
        .map((e) => ({
          at: typeof e.timestamp === 'string' ? e.timestamp : null,
          description: String(e.description || '').trim(),
          location: typeof e.location === 'string' && e.location ? e.location : null,
        }))
        .filter((e) => e.description);
    } else {
      status = body?.status ? String(body.status).trim() : null;
      statusLabel = body?.statusLabel ? String(body.statusLabel).trim() : status;
      estimatedDelivery =
        typeof body?.estimatedDelivery === 'string' ? body.estimatedDelivery : null;
      events = (Array.isArray(body?.events) ? body.events : [])
        .map((e: any) => ({
          at:
            typeof e?.at === 'string'
              ? e.at
              : typeof e?.timestamp === 'string'
                ? e.timestamp
                : null,
          description: String(e?.description ?? '').trim(),
          location: typeof e?.location === 'string' && e.location.trim() ? e.location.trim() : null,
        }))
        .filter((e) => e.description);
      if (events.length === 0 && !status && !statusLabel) {
        throw new BadRequestException(
          'OLVA_TRACKING_SNAPSHOT_INVALID: debe enviar rawPayload válido o status/events reales.',
        );
      }
    }

    const syncedAt = new Date().toISOString();
    const snapshot = {
      trackingNumber,
      status,
      statusLabel,
      estimatedDelivery,
      events,
      source: 'fuse_x_olva_extension',
      syncedAt,
    };

    await this.data.saveTrackingSnapshot(order.id, JSON.stringify(snapshot));

    // Fase 2 (T4) — dual-write: shipping_tracking_snapshot → order_shipments.
    await this.dualWrite?.syncOrder(order.id);

    await this.audit?.write({
      userId: user?.id ?? null,
      actorRole: user?.role || 'Sistema',
      actionCode: 'OLVA_TRACKING_SNAPSHOT_SAVED',
      targetRef: order.id,
      payloadDiff: {
        orderNumber: order.orderNumber ?? orderNumber,
        trackingNumber,
        status,
        eventsCount: events.length,
        source: 'fuse_x_olva_extension',
      },
    });

    return {
      ok: true,
      orderNumber: order.orderNumber ?? orderNumber,
      trackingNumber,
      status,
      eventsCount: events.length,
      syncedAt,
    };
  }
}
