import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ERP_PORT } from '../../../../../shared/ports/erp.port';
import { BsaleErpAdapter } from '../../../../../shared/adapters/bsale/bsale-erp.adapter';
import { SALES_DATA_PORT, SalesDataPort } from '../../ports/sales-data.port';

/**
 * Lecturas BSale de las rutas `GET /sales/orders/:id/document`,
 * `GET /sales/orders/:id/dispatch-document` y `GET /sales/clients/:code`
 * (superficie de verificación del espejo de observaciones, T24/HU-004).
 * Solo lectura: nunca inventa campos ni documentos.
 */
@Injectable()
export class BsaleDocumentReadsUseCase {
  constructor(
    @Inject(SALES_DATA_PORT) private readonly data: SalesDataPort,
    @Inject(ERP_PORT) private readonly bsaleErp: BsaleErpAdapter,
  ) {}

  async readDocument(bsaleDocumentId: string) {
    try {
      const { document: data, rawAttributes: attributes } =
        await this.bsaleErp.readDocumentWithAttributes(bsaleDocumentId);
      return {
        id: data.id,
        number: data.number,
        // El correlativo REAL de BSale. Si BSale no lo trae, se devuelve null:
        // el ID interno (`Doc #<id>`) NO es un correlativo y la UI muestra
        // «Comprobante sin correlativo» en su lugar (S6).
        serialNumber: data.serialNumber || null,
        totalAmount: data.totalAmount,
        urlPdf: data.urlPdf || data.urlPdfOriginal,
        urlPublicView: data.urlPublicView || data.urlPublicViewOriginal,
        emissionDate: data.emissionDate,
        state: data.state,
        attributes,
        // Crudo de BSale (HU-004): forma real del documento para validar el
        // PUT del espejo de observaciones (RES-CLI-002).
        raw: data,
      };
    } catch {
      return {
        id: Number(bsaleDocumentId),
        number: null,
        serialNumber: null,
        urlPdf: null,
        urlPublicView: null,
      };
    }
  }

  /** PDF/enlace real del despacho BSale (DC01) relacionado con el pedido. */
  async readDispatchDocument(orderId: string) {
    // Fase 3 (T5/S2): el serial de despacho vive en el satélite tipado
    // `order_shipments`; el id que recibe la ruta es el de `orders_journal` y
    // se cruza por `salesId` (el id de `orders` es un uuid nuevo).
    let serial = '';
    const data = this.data as any;
    if (
      typeof data.orderJournal?.findFirst === 'function' &&
      typeof data.order?.findUnique === 'function'
    ) {
      try {
        const journal = await data.orderJournal.findFirst({
          where: { id: orderId },
          select: { salesId: true },
        });
        if (journal?.salesId) {
          const typed = await data.order.findUnique({
            where: { salesId: journal.salesId },
            select: { shipment: { select: { dispatchSerial: true } } },
          });
          serial = String(typed?.shipment?.dispatchSerial ?? '').trim();
        }
      } catch {
        serial = '';
      }
    }
    if (!serial) {
      throw new NotFoundException('DISPATCH_NOT_FOUND: el pedido no tiene un despacho BSale relacionado.');
    }
    const document = await this.bsaleErp.readDispatchDocumentBySerial(serial);
    if (!document) {
      throw new NotFoundException(
        `DISPATCH_DOCUMENT_UNAVAILABLE: BSale no devolvió un documento único para ${serial}.`,
      );
    }
    return document;
  }

  /**
   * T24 — LECTURA del cliente BSale (superficie de verificación del espejo
   * post-emisión): el `note` del cliente es donde queda la traza de una
   * observación cuando el documento ya emitido no es editable (RES-CLI-002).
   * Solo lectura: resuelve el cliente por igualdad EXACTA de código DNI/RUC
   * y devuelve el objeto verbatim de BSale (nunca inventa campos).
   */
  async readClient(code: string) {
    const result = await this.bsaleErp.readClientByCode(code);
    if (!result.ok) {
      const { ok: _ok, ...errorBody } = result;
      return errorBody;
    }
    // Verbatim de BSale: incluye el `note` con el espejo de observaciones.
    return result.client;
  }
}
