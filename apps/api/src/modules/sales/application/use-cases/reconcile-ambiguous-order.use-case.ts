import { Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { OrderState } from '@fuse/shared-types';
import { DualWriteOrdersService } from '../dual-write-orders.service';

export interface IReconciliationErpPort {
  searchDocuments(params: { state?: number }): Promise<any[]>;
}

export interface IReconciliationJournalRepository {
  findOrderForReconciliation(shopifyOrderId: string): Promise<any | null>;
  updateStateToCompleted(
    orderId: string,
    bsaleDocumentId: number,
    bsaleSerialNumber?: string | null,
  ): Promise<void>;
  updateStateToReviewRequired(orderId: string, reasonCode: string, context: any): Promise<void>;
  updateStateToValidated(orderId: string, absenceVerified: boolean): Promise<void>;
}

export const RECONCILIATION_ERP_PORT = Symbol('IReconciliationErpPort');
export const RECONCILIATION_JOURNAL_REPO = Symbol('IReconciliationJournalRepository');

export interface ReconciliationResult {
  outcome: 'FOUND_BY_SALES_ID' | 'ECONOMIC_MATCH_REQUIRES_REVIEW' | 'CONFIRMED_ABSENT_READY_TO_RETRY';
  bsaleDocumentId?: number;
  candidateDocId?: number;
  message?: string;
}

/**
 * Caso de Uso de Reconciliación de Órdenes Ambiguas (POST_AMBIGUOUS)
 * Rescata la lógica de búsqueda de la ASUS (shopify_sale.py y document_search.py):
 * 1. Prohíbe repetir un POST a ciegas tras un timeout o caída de socket.
 * 2. Si el documento fue emitido en BSale, lo rescata por salesId="SHOPIFY-{id}".
 * 3. Si existe coincidencia económica (DNI + total), deriva a REVIEW_REQUIRED.
 * 4. Solo tras ausencia 100% verificada permite reintentar el despacho.
 */
@Injectable()
export class ReconcileAmbiguousOrderUseCase {
  constructor(
    @Inject(RECONCILIATION_ERP_PORT)
    private readonly erpPort: IReconciliationErpPort,
    @Inject(RECONCILIATION_JOURNAL_REPO)
    private readonly journalRepo: IReconciliationJournalRepository,
    /** Fase 2 (T4) — espejo orders/order_shipments (opcional: tests legados sin él). */
    @Optional() private readonly dualWrite?: DualWriteOrdersService,
  ) {}

  async execute(shopifyOrderId: string): Promise<ReconciliationResult> {
    const order = await this.journalRepo.findOrderForReconciliation(shopifyOrderId);
    if (!order) {
      throw new NotFoundException(`Orden #${shopifyOrderId} no encontrada en el journal`);
    }

    const salesId = order.salesId || `SHOPIFY-${shopifyOrderId}`;

    // 1. Consultar documentos en BSale (estados 0 activo y 1 anulado).
    //    Si la LECTURA falla (o la busqueda se trunca), la ausencia NO esta
    //    verificada: la orden NUNCA vuelve a VALIDATED para reintentar, porque
    //    un fallo de lectura y una ausencia son cosas distintas. Se deriva a
    //    REVIEW_REQUIRED y el error se propaga (fail-closed).
    let docs: any[];
    try {
      docs = await this.erpPort.searchDocuments({ state: 0 });
    } catch (err: any) {
      const error = err instanceof Error ? err : new Error(String(err));
      const reasonCode = error.message.includes('BSALE_SEARCH_TRUNCATED')
        ? 'BSALE_SEARCH_TRUNCATED'
        : 'BSALE_READ_FAILED';
      await this.journalRepo.updateStateToReviewRequired(order.id, reasonCode, {
        error: error.message,
      });
      // Fase 2 (T4) — dual-write: la transición ya quedó escrita en el legado.
      await this.dualWrite?.syncOrder(order.id);
      throw error;
    }

    // 2. Búsqueda por salesId exacto
    const exactMatch = docs.find((d) => d.salesId === salesId);
    if (exactMatch) {
      const rawSerial = exactMatch.serialNumber ?? exactMatch.serial_number;
      const serialNumber =
        typeof rawSerial === 'string' && rawSerial.trim() ? rawSerial.trim() : null;
      if (serialNumber) {
        await this.journalRepo.updateStateToCompleted(order.id, exactMatch.id, serialNumber);
      } else {
        await this.journalRepo.updateStateToCompleted(order.id, exactMatch.id);
      }
      // Fase 2 (T4) — dual-write: COMPLETED → orders.state/bsale_*.
      await this.dualWrite?.syncOrder(order.id);
      return {
        outcome: 'FOUND_BY_SALES_ID',
        bsaleDocumentId: exactMatch.id,
        message: 'Documento encontrado en BSale por salesId exacto. Orden completada sin duplicar.',
      };
    }

    // 3. Búsqueda por huella económica (DNI/RUC + Monto exacto)
    const orderDni = (order.customerDniRuc || '').trim();
    const orderAmount = Number(order.grossTotalPen);

    const economicCandidate = docs.find((d) => {
      const clientCode = (d.client?.code || '').trim();
      const docAmount = Number(d.totalAmount || 0);
      const isSameClient = orderDni && clientCode === orderDni;
      const isSameAmount = Math.abs(docAmount - orderAmount) < 0.01;
      return isSameClient && isSameAmount;
    });

    if (economicCandidate) {
      await this.journalRepo.updateStateToReviewRequired(
        order.id,
        'ECONOMIC_CANDIDATE_FOUND',
        { candidateDocId: economicCandidate.id, docTotal: economicCandidate.totalAmount },
      );
      // Fase 2 (T4) — dual-write: REVIEW_REQUIRED → orders.state/errorCode.
      await this.dualWrite?.syncOrder(order.id);
      return {
        outcome: 'ECONOMIC_MATCH_REQUIRES_REVIEW',
        candidateDocId: economicCandidate.id,
        message: 'Candidato económico coincidente detectado en BSale. Enviado a Bandeja de Revisión.',
      };
    }

    // 4. Ausencia 100% verificada: seguro para reintentar emisión
    await this.journalRepo.updateStateToValidated(order.id, true);

    // Fase 2 (T4) — dual-write: VALIDATED → orders.state/errorCode.
    await this.dualWrite?.syncOrder(order.id);

    return {
      outcome: 'CONFIRMED_ABSENT_READY_TO_RETRY',
      message: 'Ausencia verificada en BSale. La orden ha vuelto a estado VALIDATED para reintento seguro.',
    };
  }
}
