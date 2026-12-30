import {
  BadRequestException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  CourierDocumentFailureReason,
  CourierDocumentResolution,
  CourierDocumentStatusResponse,
  isCourierSessionFailure,
  isExplicitCourierDocumentExpiry,
} from '../domain/courier-document';
import {
  DOCUMENT_STORAGE,
  DocumentStoragePort,
  ShippingDocReference,
} from '../../../shared/ports/document-storage.port';
import {
  COURIER_DOCUMENT_HTTP_PORT,
  CourierDocumentHttpPort,
  SHALOM_PORTAL_PORT,
  ShalomPortalPort,
} from './ports/courier-clients.port';
import { SHIPPING_DATA_PORT, ShippingDataPort } from './ports/shipping-data.port';

export type {
  CourierDocumentFailureReason,
  CourierDocumentStatusResponse,
} from '../domain/courier-document';

/**
 * T37 / TK08-1118 — mensaje honesto cuando el fallo es la SESIÓN de Shalom
 * vencida y no el documento de la guía (nunca filtra el texto crudo del
 * portal; la guía emitida sigue siendo válida).
 */
export const SHALOM_SESSION_EXPIRED_MESSAGE =
  'Sesión Shalom vencida: reimporta la sesión de pro.shalom.pe para volver a pedir el rótulo de la guía.';

/**
 * F4 — documento REAL de la courier (PDF) de la guía del pedido: es la URL
 * que guarda la emisión (`shipping_document_url`) resuelta aquí, así el
 * botón «Descargar documento de la courier (PDF)» descarga el documento
 * VERDADERO de la courier sin exponer tokens ni cookies.
 *
 * · Olva → el PDF/data-URI que devolvió la courier (o su URL real).
 * · Shalom → OSE id real + `POST /rotulo/token` → `GET /rotulo/pdf/{ose}?
 *   token=…` (o la URL firmada que devuelva el portal), descargado con la
 *   sesión del servidor.
 * Sin documento real → 404/502 honesto: jamás un PDF inventado.
 */
@Injectable()
export class CourierDocumentUseCase {
  private readonly logger = new Logger(CourierDocumentUseCase.name);

  constructor(
    @Inject(SHIPPING_DATA_PORT) private readonly data: ShippingDataPort,
    @Inject(SHALOM_PORTAL_PORT) private readonly shalomPortal: ShalomPortalPort,
    @Inject(COURIER_DOCUMENT_HTTP_PORT) private readonly http: CourierDocumentHttpPort,
    /** Fase 1 (DB-02): sirve referencias `shipping-docs/...` desde el storage. */
    @Optional() @Inject(DOCUMENT_STORAGE) private readonly docs?: DocumentStoragePort,
  ) {}

  /** Bytes del documento + tipo + nombre de archivo (el controlador los sirve). */
  async getDocument(
    orderNumber: string,
  ): Promise<{ body: Buffer; contentType: string; filename: string }> {
    const resolved = await this.resolveCourierDocument(orderNumber);
    if (resolved.ok !== true) {
      throw (resolved as Extract<CourierDocumentResolution, { ok: false }>).error;
    }

    const { plan, guideNumber } = resolved;
    if (plan.kind === 'olva_data') {
      return { body: plan.body, contentType: plan.contentType, filename: `olva-${guideNumber}.pdf` };
    }

    if (plan.kind === 'olva_url') {
      const doc = await this.http.fetchPublicDocument(plan.url);
      this.logger.log(
        `[OLVA] documento ${guideNumber} → HTTP ${doc.status} ${doc.contentType} ${doc.body.length} bytes`,
      );
      if (doc.status < 200 || doc.status >= 300 || doc.body.length === 0) {
        throw new HttpException(
          `OLVA_DOCUMENT_UNAVAILABLE: la courier no devolvió el documento de ${guideNumber} (HTTP ${doc.status}).`,
          502,
        );
      }
      return { body: doc.body, contentType: doc.contentType, filename: `olva-${guideNumber}.pdf` };
    }

    const doc = await this.http.getBinary(plan.target);
    // El token firmado JAMÁS se registra: solo estado, tipo y tamaño.
    this.logger.log(
      `[SHALOM] rótulo OSE ${plan.oseId} (${guideNumber}) → HTTP ${doc.status} ${doc.contentType} ${doc.body.length} bytes`,
    );
    if (doc.status < 200 || doc.status >= 300 || doc.body.length === 0) {
      throw new HttpException(
        `SHALOM_LABEL_UNAVAILABLE: el portal devolvió HTTP ${doc.status} para el rótulo de ${guideNumber} (OSE ${plan.oseId}).`,
        502,
      );
    }
    return { body: doc.body, contentType: doc.contentType, filename: `shalom-${guideNumber}.pdf` };
  }

  /**
   * S11 — Read-only courier document status: reports whether the document is
   * available and, if not, why, reusing the exact same resolution logic as the
   * bytes endpoint without downloading label bytes.
   */
  async getStatus(orderNumber: string): Promise<CourierDocumentStatusResponse> {
    const resolved = await this.resolveCourierDocument(orderNumber);
    if (resolved.ok === true) {
      return {
        orderNumber,
        carrier: resolved.carrier,
        guideNumber: resolved.guideNumber,
        available: true,
        reason: 'ok',
      };
    }
    const failed = resolved as Extract<CourierDocumentResolution, { ok: false }>;
    return {
      orderNumber,
      carrier: failed.carrier,
      guideNumber: failed.guideNumber,
      available: false,
      reason: failed.reason,
      message: failed.message,
    };
  }

  /**
   * Single source of truth for courier document availability: returns a
   * download plan (without downloading bytes) or the failure reason alongside
   * the exact error the bytes endpoint must throw.
   */
  private async resolveCourierDocument(orderNumber: string): Promise<CourierDocumentResolution> {
    const fail = (
      carrier: string | null,
      guideNumber: string | null,
      reason: CourierDocumentFailureReason,
      error: unknown,
      message: string,
    ): CourierDocumentResolution => ({
      ok: false,
      carrier,
      guideNumber,
      reason,
      error,
      message,
    });

    let order: any;
    try {
      ({ order } = await this.data.findOrderWindow(orderNumber));
    } catch (err) {
      if (err instanceof NotFoundException) {
        return fail(null, null, 'pedido_no_encontrado', err, 'El pedido no existe.');
      }
      throw err;
    }

    const row = await this.data.findShippingDocumentRow(order.id);

    const guideNumber = String(row?.shipping_guide_number || '').trim();
    const carrier = String(row?.shipping_carrier || '').trim();
    const carrierOrNull = carrier || null;

    if (!guideNumber) {
      return fail(
        carrierOrNull,
        null,
        'sin_guia',
        new BadRequestException(
          `${orderNumber} no tiene guía emitida todavía: no hay documento de courier que descargar.`,
        ),
        'El pedido no tiene guía emitida.',
      );
    }

    const documentUrl = String(row?.shipping_document_url || '').trim();

    // --- Olva: el documento que devolvió la courier en la emisión ----------
    if (carrier === 'olva') {
      if (documentUrl.startsWith('data:')) {
        const comma = documentUrl.indexOf(',');
        const header = comma > 0 ? documentUrl.slice(0, comma) : '';
        const base64 = comma > 0 ? documentUrl.slice(comma + 1) : '';
        const contentType = /^data:([^;,]+)/.exec(header)?.[1] || 'application/pdf';
        const body = Buffer.from(base64, 'base64');
        if (body.length === 0) {
          return fail(
            carrier,
            guideNumber,
            'documento_no_disponible',
            new NotFoundException(
              `OLVA_DOCUMENT_EMPTY: la courier no devolvió bytes del documento para ${guideNumber}.`,
            ),
            'La courier no devolvió el documento de la guía.',
          );
        }
        return { ok: true, carrier, guideNumber, plan: { kind: 'olva_data', body, contentType } };
      }
      // Fase 1 (DB-02): PDFs extraídos al storage — la columna solo guarda
      // `shipping-docs/{storageKey}` y los bytes se leen del filesystem.
      if (documentUrl.startsWith(ShippingDocReference.PREFIX)) {
        if (!this.docs) {
          return fail(
            carrier,
            guideNumber,
            'documento_no_disponible',
            new NotFoundException(
              `OLVA_DOCUMENT_STORAGE_UNAVAILABLE: la guía ${guideNumber} no puede resolverse sin storage de documentos.`,
            ),
            'El storage de documentos no está configurado.',
          );
        }
        const bytes = await this.docs.get(
          documentUrl.slice(ShippingDocReference.PREFIX.length),
        );
        if (!bytes || bytes.length === 0) {
          return fail(
            carrier,
            guideNumber,
            'documento_no_disponible',
            new NotFoundException(
              `OLVA_DOCUMENT_UNAVAILABLE: la guía ${guideNumber} no tiene documento persistido de la courier.`,
            ),
            'La guía no tiene documento persistido de la courier.',
          );
        }
        return {
          ok: true,
          carrier,
          guideNumber,
          plan: { kind: 'olva_data', body: bytes, contentType: 'application/pdf' },
        };
      }
      if (/^https?:\/\//i.test(documentUrl)) {
        return { ok: true, carrier, guideNumber, plan: { kind: 'olva_url', url: documentUrl } };
      }
      if (isExplicitCourierDocumentExpiry(undefined, [documentUrl])) {
        return fail(
          carrier,
          guideNumber,
          'documento_expirado',
          new NotFoundException(
            `OLVA_DOCUMENT_UNAVAILABLE: la guía ${guideNumber} no tiene documento persistido de la courier.`,
          ),
          'El documento de la guía expiró.',
        );
      }
      return fail(
        carrier,
        guideNumber,
        'documento_no_disponible',
        new NotFoundException(
          `OLVA_DOCUMENT_UNAVAILABLE: la guía ${guideNumber} no tiene documento persistido de la courier.`,
        ),
        'La guía no tiene documento persistido de la courier.',
      );
    }

    // --- Shalom: OSE id real + rótulo del portal ---------------------------
    if (carrier === 'shalom') {
      try {
        let oseId = Number(String(row?.shipping_ose_id ?? '').trim());
        if (!Number.isFinite(oseId) || oseId <= 0) {
          oseId =
            (await this.shalomPortal.findOseIdByGuide?.(guideNumber)) ?? Number.NaN;
          if (Number.isFinite(oseId) && oseId > 0) {
            // Sanidad: se guarda para no repetir la búsqueda (columna es TEXT)
            try {
              await this.data.persistOseId(order.id, oseId);
            } catch {
              /* best-effort: el rótulo no depende de esta escritura */
            }
          }
        }
        if (!Number.isFinite(oseId) || oseId <= 0) {
          return fail(
            carrier,
            guideNumber,
            'documento_no_disponible',
            new NotFoundException(
              `SHALOM_OSE_ID_UNAVAILABLE: la guía ${guideNumber} no aparece en los listados del portal ` +
                '(voucher/tracking/history/account/orders) y no tiene OSE id persistido: no se pide ' +
                'un rótulo con un id inventado.',
            ),
            'No se pudo resolver el identificador del envío en el portal.',
          );
        }

        const tokenRes = await this.http.post<any>('/rotulo/token', { ose_id: oseId });
        const payload = tokenRes?.data && typeof tokenRes.data === 'object' ? tokenRes.data : {};
        const url = String(payload?.url || tokenRes?.url || '').trim();
        const token = String(payload?.token || (tokenRes as any)?.token || '').trim();
        const target =
          url || (token ? `/rotulo/pdf/${oseId}?token=${encodeURIComponent(token)}` : null);
        if (!target) {
          const tokenTexts = [
            tokenRes?.message,
            payload?.message,
            payload?.status,
            payload?.estado,
            (tokenRes as any)?.statusText,
          ];
          const tokenStatus = (tokenRes as any)?.status;
          // T37 — sesión de Shalom vencida ≠ documento expirado.
          const sessionFailed = isCourierSessionFailure(tokenStatus, tokenTexts);
          const expired = !sessionFailed && isExplicitCourierDocumentExpiry(tokenStatus, tokenTexts);
          return fail(
            carrier,
            guideNumber,
            expired ? 'documento_expirado' : 'documento_no_disponible',
            new NotFoundException(
              `SHALOM_LABEL_TOKEN_UNAVAILABLE: el portal no devolvió token/URL del rótulo para el OSE ${oseId} de la guía ${guideNumber}` +
                (tokenRes?.message ? ` (${tokenRes.message})` : ''),
            ),
            expired
              ? 'El documento de la guía expiró.'
              : sessionFailed
                ? SHALOM_SESSION_EXPIRED_MESSAGE
                : 'El portal no entregó el rótulo de la guía.',
          );
        }
        return { ok: true, carrier, guideNumber, plan: { kind: 'shalom', target, oseId } };
      } catch (err) {
        const status =
          typeof err === 'object' && err !== null && 'getStatus' in err && typeof (err as any).getStatus === 'function'
            ? (err as any).getStatus()
            : (err as any)?.status ?? (err as any)?.response?.status;
        const resp = (err as any)?.response;
        const errTexts = [
          (err as any)?.message,
          typeof resp === 'string' ? resp : resp?.message,
          resp?.status,
          resp?.estado,
        ];
        // T37 — sesión de Shalom vencida (401/419 o «sesión vencida») ≠
        // documento expirado: la guía sigue viva, solo hay que reimportarla.
        const sessionFailed = isCourierSessionFailure(status, errTexts);
        const expired = !sessionFailed && isExplicitCourierDocumentExpiry(status, errTexts);
        return fail(
          carrier,
          guideNumber,
          expired ? 'documento_expirado' : 'documento_no_disponible',
          err,
          expired
            ? 'El documento de la guía expiró.'
            : sessionFailed
              ? SHALOM_SESSION_EXPIRED_MESSAGE
              : 'El portal no entregó el rótulo de la guía.',
        );
      }
    }

    return fail(
      carrierOrNull,
      guideNumber,
      'documento_no_disponible',
      new NotFoundException(
        `No hay documento de courier para ${orderNumber} (courier «${carrier || 'desconocida'}»).`,
      ),
      'No hay documento de courier para este pedido.',
    );
  }
}
