/**
 * Reglas y tipos compartidos de la sincronización de despachos BSale (S11)
 * — módulo extraído de `sync-bsale-dispatches.use-case.ts` (G-06): constantes
 * de acción/oficina, resultado de corrida y funciones PURAS de matching
 * (identidad de cliente, multiset físico, destinatario, flujo final).
 * Sin I/O: el caso de uso y `sync-bsale-dispatches.recovery.ts` importan aquí.
 */
import { validateCustomerDocument } from '@fuse/shared-types';
import { DispatchSyncStore } from '../ports/dispatch-sync.port';
import { BsaleShippingRecord } from '../../../../shared/adapters/bsale/bsale-shipping.reader';
import {
  isOperationalPickup,
  isOperationalShipping,
} from '../../../../shared/utils/bsale-document-type';
import { SALES_FLOW_STATES } from '../../../shipping/flow-actions/sales-flow-persistence';

export const BSALE_DISPATCH_SYNC_COMPLETED = 'BSALE_DISPATCH_SYNC_COMPLETED';
export const BSALE_DISPATCH_SYNC_REVIEW = 'BSALE_DISPATCH_SYNC_REVIEW';

export const CREATED_ACTION = 'BSALE_SHIPPING_CREATED';
export const FAILED_ACTION = 'BSALE_SHIPPING_FAILED';
export const OFFICE_ID = 3;
export const FINAL_FLOWS = new Set<string>([
  SALES_FLOW_STATES.DISPATCHED,
  SALES_FLOW_STATES.DELIVERED_STORE,
]);
const COURIER_SERVICE_VARIANTS = new Set([453, 454]);

export interface SyncBsaleDispatchesResult {
  fuseRelations: number;
  externalShippings: number;
  closed: number;
  reviews: number;
  skipped: number;
  errors: number;
  retried: number;
  /** Correlativos DC01 recuperados para despachos que ya existían en BSale. */
  recovered: number;
}
export type Store = DispatchSyncStore;

export function nameKey(raw: unknown): string {
  return String(raw ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join(' ');
}

/**
 * Match a DISPATCHED order during backfill against an existing BSale shipping.
 * Rejects invalid client codes or unresolved client relations. When a valid
 * client DNI/RUC is present and matches the order, allows matching by physical
 * item multiset even if BSale stored a generic recipient like 'CLIENTE FUSE'.
 */
export function backfillMatchesOrder(
  order: any,
  shipping: BsaleShippingRecord,
  orderLines?: any[],
): { matched: boolean; matchedBy: 'CLIENT_AND_ITEMS' | 'RECIPIENT_AND_AMOUNT' } {
  const rawClientCode = String(shipping.clientCode ?? '').trim();
  const clientIdentity = identityOf(rawClientCode);
  if ((rawClientCode && !clientIdentity) || (shipping.clientId && !clientIdentity)) {
    return { matched: false, matchedBy: 'RECIPIENT_AND_AMOUNT' };
  }
  if (clientIdentity) {
    if (identityOf(order.customerDniRuc) !== clientIdentity) {
      return { matched: false, matchedBy: 'RECIPIENT_AND_AMOUNT' };
    }
    if (
      shipping.details.length > 0 &&
      orderLines?.length &&
      sameMultiset(physicalMultiset(shipping.details), physicalMultiset(orderLines))
    ) {
      return { matched: true, matchedBy: 'CLIENT_AND_ITEMS' };
    }
  }
  return {
    matched: nameAndAmountMatch(order, shipping),
    matchedBy: 'RECIPIENT_AND_AMOUNT',
  };
}
export function nameAndAmountMatch(order: any, shipping: BsaleShippingRecord): boolean {
  const rawClientCode = String(shipping.clientCode ?? '').trim();
  // A present but invalid client identity is contradictory evidence, never a
  // reason to fall back to weaker recipient matching. The same applies when a
  // client relation exists but its code could not be resolved.
  if ((rawClientCode && !identityOf(rawClientCode)) || (shipping.clientId && !identityOf(rawClientCode))) {
    return false;
  }
  const recipient = nameKey(shipping.recipient);
  if (!recipient || shipping.guideTotalAmount === null) return false;
  if (recipient !== nameKey(order.customerName)) return false;
  const totalCents = Math.round(Number(order.grossTotalPen) * 100);
  const guideCents = Math.round(shipping.guideTotalAmount * 100);
  return Number.isFinite(totalCents) && Number.isFinite(guideCents) && totalCents === guideCents;
}

export function positiveId(raw: any): number | undefined {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : undefined;
}

export function identityOf(raw: any): string | null {
  const checked = validateCustomerDocument(String(raw ?? ''));
  return checked.valid ? checked.documentNumber : null;
}

/** Distancia de edición acotada: nombres con una letra de más o de menos. */
function withinOneEdit(token: string, candidate: string): boolean {
  if (Math.abs(token.length - candidate.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < token.length && j < candidate.length) {
    if (token[i] === candidate[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (token.length > candidate.length) i += 1;
    else if (candidate.length > token.length) j += 1;
    else {
      i += 1;
      j += 1;
    }
  }
  return edits + (token.length - i) + (candidate.length - j) <= 1;
}

export function recipientTokenMatches(token: string, recipientTokens: Set<string>): boolean {
  if (recipientTokens.has(token)) return true;
  // Solo tokens largos: una letra de diferencia en apellidos escritos a mano
  // ("Pinilllos" vs "Pinillos"), nunca en nombres cortos.
  if (token.length < 6) return false;
  for (const candidate of recipientTokens) {
    if (Math.abs(candidate.length - token.length) <= 1 && withinOneEdit(token, candidate)) {
      return true;
    }
  }
  return false;
}

export function isVoidedOrCancelled(order: any): boolean {
  const state = String(order?.state ?? '').toUpperCase();
  return (
    order?.errorCode === 'BSALE_VOIDED' ||
    order?.status === 1 ||
    String(order?.status ?? '').toUpperCase() === 'ANULADO' ||
    ['FAILED', 'ANULADO', 'CANCELED', 'CANCELLED', 'CANCELLED_NO_STOCK'].includes(state)
  );
}

export function targetFlowFor(order: any): string | null {
  const deliveryMode = order?.delivery_mode ?? order?.deliveryMode ?? null;
  if (isOperationalPickup(order?.documentTypeId, deliveryMode)) {
    return SALES_FLOW_STATES.DELIVERED_STORE;
  }
  if (isOperationalShipping(order?.documentTypeId, deliveryMode)) {
    return SALES_FLOW_STATES.DISPATCHED;
  }
  return null;
}

export function physicalMultiset(lines: any[]): Map<number, number> | null {
  const result = new Map<number, number>();
  for (const line of lines ?? []) {
    const variantId = positiveId(line?.variantId ?? line?.bsaleVariantId);
    const quantity = Number(line?.quantity);
    const isCourierService =
      line?.isShippingService === true || COURIER_SERVICE_VARIANTS.has(Number(variantId));
    if (isCourierService) continue;
    if (!variantId || !Number.isInteger(quantity) || quantity <= 0) return null;
    result.set(variantId, (result.get(variantId) ?? 0) + quantity);
  }
  return result.size > 0 ? result : null;
}

export function sameMultiset(left: Map<number, number> | null, right: Map<number, number> | null): boolean {
  if (!left || !right || left.size !== right.size) return false;
  for (const [variantId, quantity] of left) {
    if (right.get(variantId) !== quantity) return false;
  }
  return true;
}

export function isPartialQuantity(
  dispatched: Map<number, number> | null,
  required: Map<number, number> | null,
): boolean {
  if (!dispatched || !required || dispatched.size !== required.size) return false;
  let partial = false;
  for (const [variantId, requiredQuantity] of required) {
    const dispatchedQuantity = dispatched.get(variantId);
    if (dispatchedQuantity === undefined || dispatchedQuantity > requiredQuantity) return false;
    if (dispatchedQuantity < requiredQuantity) partial = true;
  }
  return partial;
}

export async function findCompletionRelation(shipping: BsaleShippingRecord, store: Store): Promise<any> {
  const clauses: any[] = [{ payloadDiff: { path: ['shippingId'], equals: shipping.id } }];
  if (shipping.guideId) {
    clauses.push({ payloadDiff: { path: ['guideId'], equals: shipping.guideId } });
  }
  return store.auditLog.findFirst({
    where: { actionCode: BSALE_DISPATCH_SYNC_COMPLETED, OR: clauses },
    select: { targetRef: true, payloadDiff: true },
  });
}
