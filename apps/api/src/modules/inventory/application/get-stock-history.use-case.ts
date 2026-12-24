import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ERP_PORT,
  ErpStockHistoryItem,
  ErpStockMovementType,
  IErpPort,
} from '../../../shared/ports/erp.port';
import { normalizeSku } from '../../../shared/utils/sku';
import { findHistoryMapping } from '../domain/variant-selection';
import { parseBsaleInt4Id } from '../domain/variant-identifier';
import {
  INVENTORY_MAPPING_READ_PORT,
  InventoryMappingReadPort,
} from './inventory.ports';

export interface InventoryStockHistoryItem {
  date: string;
  type: ErpStockMovementType;
  quantityDelta: number;
  balance: number | null;
  source: 'BSale';
  detail: string | null;
}

export interface InventoryStockHistoryResponse {
  ok: boolean;
  available: boolean;
  reason?: string;
  sku: string | null;
  variantId: string | null;
  bsaleVariantId: number | null;
  total: number;
  items: InventoryStockHistoryItem[];
}

/**
 * G-04 — Caso de uso de `GET inventory/history` (kardex real de BSale):
 * valida el identificador, resuelve la variante homologada por el puerto,
 * consulta el historial y devuelve solo movimientos reales normalizados
 * (orden desc por fecha); jamás inventa filas ni saldos.
 */
@Injectable()
export class GetStockHistoryUseCase {
  constructor(
    @Inject(INVENTORY_MAPPING_READ_PORT)
    private readonly mappings: InventoryMappingReadPort,
    @Optional()
    @Inject(ERP_PORT)
    private readonly erpPort?: IErpPort,
  ) {}

  async execute(sku?: string, variantId?: string): Promise<InventoryStockHistoryResponse> {
    const trimmedSku = sku?.trim() || '';
    const trimmedVariantId = variantId?.trim() || '';

    if (!trimmedSku && !trimmedVariantId) {
      return {
        ok: false,
        available: false,
        reason:
          'MISSING_IDENTIFIER: debe indicar sku o variantId para consultar el historial de stock en BSale',
        sku: null,
        variantId: null,
        bsaleVariantId: null,
        total: 0,
        items: [],
      };
    }

    const numericVariantId = parseBsaleInt4Id(trimmedVariantId);

    const mappings = await this.mappings.findForHistory({
      sku: trimmedSku,
      variantId: trimmedVariantId,
      numericVariantId,
    });

    const matchedMapping = findHistoryMapping(mappings, {
      sku: trimmedSku,
      variantId: trimmedVariantId,
      numericVariantId,
    });

    const resolvedSku =
      matchedMapping?.bsaleSku || matchedMapping?.shopifySku || (trimmedSku ? trimmedSku : null);
    const resolvedVariantId =
      matchedMapping?.shopifyVariantId || (trimmedVariantId ? trimmedVariantId : null);
    const resolvedBsaleVariantId =
      matchedMapping?.bsaleVariantId !== undefined && matchedMapping?.bsaleVariantId !== null
        ? Number(matchedMapping.bsaleVariantId)
        : numericVariantId !== null && Number.isFinite(numericVariantId) && numericVariantId > 0
          ? numericVariantId
          : null;

    if (!this.erpPort || typeof this.erpPort.fetchStockHistory !== 'function') {
      return {
        ok: false,
        available: false,
        reason: 'BSALE_PORT_UNAVAILABLE: puerto ERP no configurado para historial de stock',
        sku: resolvedSku,
        variantId: resolvedVariantId,
        bsaleVariantId: resolvedBsaleVariantId,
        total: 0,
        items: [],
      };
    }

    if (resolvedBsaleVariantId === null && !resolvedSku) {
      return {
        ok: false,
        available: false,
        reason: 'BSALE_VARIANT_NOT_FOUND: no existe variante homologada en BSale para la consulta',
        sku: resolvedSku,
        variantId: resolvedVariantId,
        bsaleVariantId: null,
        total: 0,
        items: [],
      };
    }

    let rawHistory: ErpStockHistoryItem[];
    try {
      rawHistory = await this.erpPort.fetchStockHistory({
        ...(resolvedBsaleVariantId !== null ? { bsaleVariantId: resolvedBsaleVariantId } : {}),
        ...(resolvedSku ? { sku: resolvedSku } : {}),
      });
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        available: false,
        reason,
        sku: resolvedSku,
        variantId: resolvedVariantId,
        bsaleVariantId: resolvedBsaleVariantId,
        total: 0,
        items: [],
      };
    }

    const items: InventoryStockHistoryItem[] = (Array.isArray(rawHistory) ? rawHistory : [])
      .map((item) => ({
        date: item.date,
        type: item.type,
        quantityDelta: Number(item.quantityDelta),
        balance:
          typeof item.balance === 'number' && Number.isFinite(item.balance) ? item.balance : null,
        source: 'BSale' as const,
        detail:
          typeof item.detail === 'string' && item.detail.trim() !== '' ? item.detail.trim() : null,
      }))
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    if (items.length === 0) {
      return {
        ok: false,
        available: false,
        reason:
          'BSALE_SIN_MOVIMIENTOS: BSale no registra movimientos de stock (recepciones ni consumos) para esta variante',
        sku: resolvedSku,
        variantId: resolvedVariantId,
        bsaleVariantId: resolvedBsaleVariantId,
        total: 0,
        items: [],
      };
    }

    return {
      ok: true,
      available: true,
      sku: resolvedSku,
      variantId: resolvedVariantId,
      bsaleVariantId: resolvedBsaleVariantId,
      total: items.length,
      items,
    };
  }
}
