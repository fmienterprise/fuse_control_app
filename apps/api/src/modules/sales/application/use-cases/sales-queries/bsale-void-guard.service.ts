import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { ERP_PORT } from '../../../../../shared/ports/erp.port';
import { BsaleErpAdapter } from '../../../../../shared/adapters/bsale/bsale-erp.adapter';
import { SALES_DATA_PORT, SalesDataPort } from '../../ports/sales-data.port';
import { bsaleDocRef } from '../../../domain/bsale-doc-ref';

/**
 * Guardia de anulación BSale compartida por los casos de acción sobre un
 * comprobante emitido (re-emisión, cambio de modalidad y cambio de
 * DNI/RUC). Deja anulado el comprobante previo antes de un cambio que lo
 * exige; la comprobación es automática, sin confirmación del operador:
 *
 * 1. Consulta el estado real del documento en BSale (`state === 1` o una
 *    devolución existente). Si ya está anulado, no se toca nada más.
 * 2. Si sigue vigente, FUSE Control crea la devolución por el total
 *    (`voidDocument`, idempotente, devuelve stock → nota de crédito).
 *
 * Falla cerrado: si BSale no confirma el estado o no acepta la anulación, no
 * se modifica la orden. Bloquea comprobantes de pedidos ya despachados o
 * entregados en tienda.
 */
@Injectable()
export class BsaleVoidGuardService {
  constructor(
    @Inject(SALES_DATA_PORT) private readonly data: SalesDataPort,
    @Inject(ERP_PORT) private readonly bsaleErp: BsaleErpAdapter,
  ) {}

  async resolveBsaleVoidForChange(
    order: any,
    reason: string,
  ): Promise<{ previousDocId: number | null; info: Record<string, unknown> | null }> {
    const previousDocId = order?.bsaleDocumentId ? Number(order.bsaleDocumentId) : null;
    if (!previousDocId) return { previousDocId: null, info: null };

    const flowState = await this.readShippingFlowState(order.id);
    if (flowState === 'DISPATCHED' || flowState === 'DELIVERED_STORE') {
      throw new BadRequestException(
        `ORDER_ALREADY_DISPATCHED: la orden ${order.orderNumber} ya fue despachada (${flowState}); ` +
          'anula el comprobante directamente en BSale y gestiona la devolución con el courier.',
      );
    }

    let existing: { state: number; hasReturn: boolean; creditNoteNumber: number | null };
    const docRef = bsaleDocRef(order, previousDocId);
    try {
      existing = await this.readBsaleVoidState(previousDocId, order?.bsaleSerialNumber ?? null);
    } catch (err: any) {
      throw new BadRequestException(
        `BSALE_VOID_VERIFICATION_UNAVAILABLE: no se pudo verificar el comprobante ${docRef} en BSale (${String(
          err?.message || err,
        )}); no se modificó la venta.`,
      );
    }

    if (existing.state === 1 || existing.hasReturn) {
      return {
        previousDocId,
        info: {
          mode: 'already-voided',
          state: existing.state,
          hasReturn: existing.hasReturn,
          creditNoteNumber: existing.creditNoteNumber,
        },
      };
    }

    if (typeof this.bsaleErp.voidDocument !== 'function') {
      throw new BadRequestException(
        'BSALE_VOID_FAILED: la anulación automática no está disponible en este entorno.',
      );
    }
    let result;
    try {
      result = await this.bsaleErp.voidDocument({
        bsaleDocumentId: previousDocId,
        bsaleDocumentNumber: order?.bsaleSerialNumber ?? null,
        reason,
      });
    } catch (err: any) {
      const message = String(err?.message || err);
      throw new BadRequestException(
        message.startsWith('BSALE_VOID_') ? message : `BSALE_VOID_FAILED: ${message}`,
      );
    }
    return {
      previousDocId,
      info: {
        mode: 'api',
        returnId: result.returnId,
        creditNoteDocumentId: result.creditNoteDocumentId,
        creditNoteNumber: result.creditNoteNumber,
        alreadyVoided: result.alreadyVoided,
      },
    };
  }

  /** Lectura del estado de anulación de un documento BSale (falla cerrado). */
  private async readBsaleVoidState(
    documentId: number,
    documentNumber?: string | null,
  ): Promise<{ state: number; hasReturn: boolean; creditNoteNumber: number | null }> {
    if (typeof this.bsaleErp.getDocumentVoidState === 'function') {
      const read = await this.bsaleErp.getDocumentVoidState(documentId, documentNumber);
      return {
        state: Number(read.state ?? 0),
        hasReturn: read.hasReturn === true,
        creditNoteNumber: read.creditNoteNumber ?? null,
      };
    }
    const read = await this.bsaleErp.readDocumentWithAttributes(documentId);
    const document = read?.document;
    if (!document || typeof document !== 'object') {
      throw new Error('BSale no devolvió el documento');
    }
    return {
      state: Number((document as any).state ?? (document as any).status ?? 0),
      hasReturn: false,
      creditNoteNumber: null,
    };
  }

  /** `shipping_flow_state` vive en el satélite tipado (§4.2); lectura
   * best-effort para el guard (puente legado → `orders` por salesId). */
  private async readShippingFlowState(orderId: string): Promise<string | null> {
    try {
      const journal = await this.data.orderJournal.findFirst({
        where: { id: orderId },
        select: { salesId: true },
      });
      if (!journal) return null;
      const typed = await this.data.order.findUnique({
        where: { salesId: journal.salesId },
        select: { shipment: { select: { flowState: true } } },
      });
      const value = typed?.shipment?.flowState ?? null;
      return value ? String(value) : null;
    } catch {
      // Guard best-effort: si no se puede leer el flujo, la anulación sigue su curso.
    }
    return null;
  }
}
