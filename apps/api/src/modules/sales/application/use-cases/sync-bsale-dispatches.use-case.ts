import { validateCustomerDocument } from '@fuse/shared-types';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma.service';
import {
  BsaleShippingReader,
  BsaleShippingRecord,
} from '../../../../shared/adapters/bsale/bsale-shipping.reader';
import { ERP_PORT, IErpPort } from '../../../../shared/ports/erp.port';
import {
  isOperationalPickup,
  isOperationalShipping,
} from '../../../../shared/utils/bsale-document-type';
import { SALES_FLOW_STATES } from '../../../shipping/flow-actions/sales-flow-persistence';

export const BSALE_DISPATCH_SYNC_COMPLETED = 'BSALE_DISPATCH_SYNC_COMPLETED';
export const BSALE_DISPATCH_SYNC_REVIEW = 'BSALE_DISPATCH_SYNC_REVIEW';

const CREATED_ACTION = 'BSALE_SHIPPING_CREATED';
const FAILED_ACTION = 'BSALE_SHIPPING_FAILED';
const OFFICE_ID = 3;
const FINAL_FLOWS = new Set<string>([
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

interface AuditedRelation {
  targetRef: string;
  shippingId?: number;
  guideId?: number;
  bsaleDocumentId?: number;
}

type Store = PrismaService | Prisma.TransactionClient;

function nameKey(raw: unknown): string {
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
function backfillMatchesOrder(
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
function nameAndAmountMatch(order: any, shipping: BsaleShippingRecord): boolean {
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

function positiveId(raw: any): number | undefined {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : undefined;
}

function identityOf(raw: any): string | null {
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

function recipientTokenMatches(token: string, recipientTokens: Set<string>): boolean {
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

function isVoidedOrCancelled(order: any): boolean {
  const state = String(order?.state ?? '').toUpperCase();
  return (
    order?.errorCode === 'BSALE_VOIDED' ||
    order?.status === 1 ||
    String(order?.status ?? '').toUpperCase() === 'ANULADO' ||
    ['FAILED', 'ANULADO', 'CANCELED', 'CANCELLED', 'CANCELLED_NO_STOCK'].includes(state)
  );
}

function targetFlowFor(order: any): string | null {
  const deliveryMode = order?.delivery_mode ?? order?.deliveryMode ?? null;
  if (isOperationalPickup(order?.documentTypeId, deliveryMode)) {
    return SALES_FLOW_STATES.DELIVERED_STORE;
  }
  if (isOperationalShipping(order?.documentTypeId, deliveryMode)) {
    return SALES_FLOW_STATES.DISPATCHED;
  }
  return null;
}

function physicalMultiset(lines: any[]): Map<number, number> | null {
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

function sameMultiset(left: Map<number, number> | null, right: Map<number, number> | null): boolean {
  if (!left || !right || left.size !== right.size) return false;
  for (const [variantId, quantity] of left) {
    if (right.get(variantId) !== quantity) return false;
  }
  return true;
}

function isPartialQuantity(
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

/** Cron-safe reverse sync of active BSale dispatches into the local operational flow. */
@Injectable()
export class SyncBsaleDispatchesUseCase {
  private readonly logger = new Logger(SyncBsaleDispatchesUseCase.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: BsaleShippingReader,
    @Optional() @Inject(ERP_PORT) private readonly erp?: IErpPort | null,
  ) {}

  async execute(): Promise<SyncBsaleDispatchesResult> {
    const result: SyncBsaleDispatchesResult = {
      fuseRelations: 0,
      externalShippings: 0,
      closed: 0,
      reviews: 0,
      skipped: 0,
      errors: 0,
      retried: 0,
      recovered: 0,
    };
    const handledShippingIds = new Set<number>();
    const handledGuideIds = new Set<number>();

    // Antes que cualquier cierre o backfill heurístico: relacionar el DC01 que
    // ya existe en BSale con pedidos que quedaron DISPATCHED sin serial.
    await this.recoverDispatchSerialsFromAudit(result);

    // Run before any new closure so this backfill only touches orders that were
    // already final when the cycle started, never orders closed by this cycle.
    let previousShippings: BsaleShippingRecord[] = [];
    try {
      previousShippings = await this.reader.listRecentActive({
        officeId: OFFICE_ID,
        limit: 50,
        maxPages: 2,
      });
      await this.backfillGuidesForFinalOrders(previousShippings);
    } catch {
      result.errors += 1;
    }

    let relations: AuditedRelation[] = [];
    try {
      const audits = await this.prisma.auditLog.findMany({
        where: { actionCode: CREATED_ACTION },
        orderBy: { createdAt: 'desc' },
        take: 500,
      });
      const grouped = new Map<string, AuditedRelation[]>();
      for (const audit of audits) {
        const payload = audit.payloadDiff as any;
        const shippingId = positiveId(payload?.shippingId);
        const guideId = positiveId(payload?.guideId);
        const targetRef = String(audit.targetRef ?? '').trim();
        if (!targetRef || (!shippingId && !guideId)) continue;
        const relation: AuditedRelation = {
          targetRef,
          shippingId,
          guideId,
          bsaleDocumentId: positiveId(payload?.bsaleDocumentId),
        };
        const key = shippingId ? `shipping:${shippingId}` : `guide:${guideId}`;
        grouped.set(key, [...(grouped.get(key) ?? []), relation]);
      }

      for (const [key, group] of grouped) {
        const uniqueRelations = Array.from(
          new Map(group.map((relation) => [relation.targetRef, relation])).values(),
        );
        const sample = uniqueRelations[0];
        if (sample.shippingId) handledShippingIds.add(sample.shippingId);
        if (sample.guideId) handledGuideIds.add(sample.guideId);
        if (uniqueRelations.length !== 1) {
          const shipping = this.reviewShipping(sample.shippingId, sample.guideId);
          await this.recordReview(
            shipping,
            'AMBIGUOUS_FUSE_RELATION',
            uniqueRelations.map((relation) => relation.targetRef),
          );
          result.reviews += 1;
          result.skipped += 1;
          continue;
        }
        relations.push(sample);
      }
    } catch {
      // Without the audited relations, external matching could misclassify FUSE dispatches.
      result.errors += 1;
      return result;
    }

    result.fuseRelations = relations.length;
    for (const relation of relations) {
      try {
        const outcome = await this.processFuseRelation(relation);
        if (outcome === 'closed') result.closed += 1;
        else if (outcome === 'review') result.reviews += 1;
        else result.skipped += 1;
      } catch {
        result.errors += 1;
      }
    }

    const externalShippings = previousShippings;
    result.externalShippings = externalShippings.length;
    let candidatesPromise: Promise<any[]> | null = null;
    const loadCandidates = () => {
      candidatesPromise ??= this.loadExternalCandidates();
      return candidatesPromise;
    };

    for (const shipping of externalShippings) {
      if (handledShippingIds.has(shipping.id) || (shipping.guideId && handledGuideIds.has(shipping.guideId))) {
        result.skipped += 1;
        continue;
      }
      try {
        const outcome = await this.processExternalShipping(shipping, loadCandidates);
        if (outcome === 'closed') result.closed += 1;
        else if (outcome === 'review') result.reviews += 1;
        else result.skipped += 1;
      } catch {
        result.errors += 1;
      }
    }

    await this.retryPendingBsaleDispatches(result);

    return result;
  }

  /**
   * Orders already closed (DISPATCHED) before the cron could see their guide
   * keep an empty guide number. Link it when exactly one BSale dispatch matches
   * by client+items or recipient name + guide amount. Never changes the flow state.
   *
   * T21: También cubre orders DISPATCHED (doc 45/50) con guía pero SIN dispatch_serial
   * (caso #1744: despachado en FUSE, guía courier persistida, pero BSale dispatch falló).
   */
  private async backfillGuidesForFinalOrders(shippings: BsaleShippingRecord[]): Promise<number> {
    // 1) Orders sin guía ni dispatch_serial (caso original)
    const ordersNoGuide: any[] = await this.prisma.$queryRaw`
      SELECT id, "customerName", "customerDniRuc", "grossTotalPen", "bsaleDocumentId",
             COALESCE("shopifyCreatedAt", "paidAt") AS "saleAt"
        FROM orders_journal
       WHERE shipping_flow_state = 'DISPATCHED'
         AND (shipping_guide_number IS NULL OR shipping_guide_number = '')
         AND "bsaleDocumentId" IS NOT NULL
         AND COALESCE("errorCode", '') <> 'BSALE_VOIDED'
         AND state::text NOT IN ('FAILED', 'ANULADO', 'CANCELED', 'CANCELLED', 'CANCELLED_NO_STOCK')
    `;
    // 2) T21: Orders CON guía pero SIN dispatch_serial (despacho BSale falló)
    const ordersHasGuideNoSerial: any[] = await this.prisma.$queryRaw`
      SELECT id, "customerName", "customerDniRuc", "grossTotalPen", "bsaleDocumentId",
             COALESCE("shopifyCreatedAt", "paidAt") AS "saleAt"
        FROM orders_journal
       WHERE shipping_flow_state = 'DISPATCHED'
         AND shipping_guide_number IS NOT NULL
         AND shipping_guide_number <> ''
         AND (shipping_dispatch_serial IS NULL OR shipping_dispatch_serial = '')
         AND "bsaleDocumentId" IS NOT NULL
         AND COALESCE("errorCode", '') <> 'BSALE_VOIDED'
         AND state::text NOT IN ('FAILED', 'ANULADO', 'CANCELED', 'CANCELLED', 'CANCELLED_NO_STOCK')
    `;
    const usable = shippings.filter(
      (shipping) => shipping.state === 0 && shipping.officeId === OFFICE_ID && shipping.guideSerial,
    );
    const taggedOrders = [
      ...ordersNoGuide.map((order) => ({ order, isNoGuide: true })),
      ...ordersHasGuideNoSerial.map((order) => ({ order, isNoGuide: false })),
    ];
    if (taggedOrders.length === 0 || usable.length === 0) return 0;

    const orderLinesById = new Map<string, any[]>();
    if (
      usable.some((s) => Boolean(identityOf(s.clientCode)) && s.details.length > 0) &&
      typeof this.prisma.orderJournal?.findMany === 'function'
    ) {
      const targetIds = taggedOrders.map((entry) => entry.order.id);
      const rows = await this.prisma.orderJournal.findMany({
        where: { id: { in: targetIds } },
        select: { id: true, lines: true },
      });
      for (const row of rows ?? []) {
        if (row?.id && Array.isArray((row as any).lines)) {
          orderLinesById.set(String(row.id), (row as any).lines);
        }
      }
    }

    const matches = new Map<
      string,
      Array<{ shipping: BsaleShippingRecord; matchedBy: 'CLIENT_AND_ITEMS' | 'RECIPIENT_AND_AMOUNT' }>
    >();
    for (const { order } of taggedOrders) {
      const saleTime = new Date(order.saleAt).getTime();
      const lines = orderLinesById.get(String(order.id)) ?? order.lines;
      const found: Array<{
        shipping: BsaleShippingRecord;
        matchedBy: 'CLIENT_AND_ITEMS' | 'RECIPIENT_AND_AMOUNT';
      }> = [];
      for (const shipping of usable) {
        const time = shipping.shippingDate?.getTime() ?? Number.NaN;
        if (!Number.isFinite(saleTime) || !Number.isFinite(time) || saleTime > time) continue;
        const match = backfillMatchesOrder(order, shipping, lines);
        if (match.matched) {
          found.push({ shipping, matchedBy: match.matchedBy });
        }
      }
      matches.set(order.id, found);
    }
    const claims = new Map<number, number>();
    for (const found of matches.values()) {
      for (const item of found) {
        claims.set(item.shipping.id, (claims.get(item.shipping.id) ?? 0) + 1);
      }
    }

    let linked = 0;
    for (const { order, isNoGuide } of taggedOrders) {
      const found = matches.get(order.id) ?? [];
      if (found.length !== 1 || (claims.get(found[0].shipping.id) ?? 0) !== 1) continue;
      const { shipping, matchedBy } = found[0];
      if (await this.findCompletionRelation(shipping, this.prisma)) continue;
      const guide = String(shipping.guideSerial);
      const done = await this.prisma.$transaction(async (tx) => {
        const updated = await tx.$executeRaw`
          UPDATE orders_journal
             SET ${isNoGuide ? Prisma.sql`shipping_guide_number = ${guide},` : Prisma.empty}
                 shipping_dispatch_serial = COALESCE(NULLIF(shipping_dispatch_serial, ''), ${guide}),
                 shipping_dispatch_retry = FALSE
           WHERE id = ${order.id}::uuid
            ${isNoGuide
              ? Prisma.sql`AND (shipping_guide_number IS NULL OR shipping_guide_number = '')`
              : Prisma.sql`AND shipping_guide_number IS NOT NULL AND shipping_guide_number <> '' AND (shipping_dispatch_serial IS NULL OR shipping_dispatch_serial = '')`}
            AND shipping_flow_state = 'DISPATCHED'
        `;
        if (updated !== 1) return false;
        await tx.auditLog.create({
          data: {
            userId: null,
            actorRole: 'Sistema',
            actionCode: BSALE_DISPATCH_SYNC_COMPLETED,
            targetRef: order.id,
            payloadDiff: {
              shippingId: shipping.id,
              guideId: shipping.guideId,
              guideNumber: shipping.guideNumber,
              guideSerial: guide,
              bsaleDocumentId: order.bsaleDocumentId,
              source: 'BSALE_EXTERNAL',
              matchedBy,
              candidateIds: [order.id],
              flowUnchanged: true,
            },
            ipAddress: '127.0.0.1',
          },
        });
        await this.ensureObservation(
          tx,
          order.id,
          `Guía de despacho BSale ${guide} (despacho #${shipping.id}) vinculada por sincronización BSale.`,
        );
        return true;
      });
      if (done) linked += 1;
    }
    return linked;
  }

  private reviewShipping(shippingId?: number, guideId?: number): BsaleShippingRecord {
    return {
      id: shippingId ?? 0,
      guideId: guideId ?? null,
      guideNumber: null,
      officeId: OFFICE_ID,
      state: 0,
      shippingDate: null,
      clientId: null,
      clientCode: null,
      recipient: null,
      guideTotalAmount: null,
      guideSerial: null,
      details: [],
    };
  }

  private async processFuseRelation(
    relation: AuditedRelation,
  ): Promise<'closed' | 'review' | 'skipped'> {
    const order = await this.prisma.orderJournal.findUnique({
      where: { id: relation.targetRef },
      include: { lines: true },
    });
    if (!order || !targetFlowFor(order) || isVoidedOrCancelled(order)) return 'skipped';
    if (
      relation.bsaleDocumentId &&
      Number(order.bsaleDocumentId) !== Number(relation.bsaleDocumentId)
    ) {
      return 'skipped';
    }
    const expectedBsaleDocumentId = positiveId(
      relation.bsaleDocumentId ?? order.bsaleDocumentId,
    );
    const flow = await this.loadFlowStates([order.id]).then((flows) => flows.get(order.id));
    if (flow && FINAL_FLOWS.has(flow)) return 'skipped';

    const shipping = await this.reader.readByRelation({
      shippingId: relation.shippingId,
      guideId: relation.guideId,
    });
    if (!shipping || shipping.state !== 0) return 'skipped';
    if (shipping.officeId !== null && shipping.officeId !== OFFICE_ID) return 'skipped';
    if (relation.shippingId && shipping.id !== relation.shippingId) return 'skipped';
    if (relation.guideId && shipping.guideId !== relation.guideId) return 'skipped';

    // An exact FUSE relation is sufficient only when expanded details do not
    // prove a different/partial physical dispatch. Empty legacy expansions
    // remain supported; known partial quantities always fail closed.
    if (shipping.details.length > 0) {
      const dispatched = physicalMultiset(shipping.details);
      const required = physicalMultiset(order.lines);
      if (!sameMultiset(dispatched, required)) {
        if (isPartialQuantity(dispatched, required)) {
          await this.recordReview(shipping, 'PARTIAL_QUANTITY_DISPATCH', [order.id]);
        } else {
          await this.recordReview(shipping, 'NO_MATCH', []);
        }
        return 'review';
      }
    }

    const closed = await this.closeOrder(
      order,
      shipping,
      'FUSE_AUDIT',
      relation.shippingId ? 'SHIPPING_ID' : 'GUIDE_ID',
      expectedBsaleDocumentId,
    );
    return closed ? 'closed' : 'skipped';
  }

  private async processExternalShipping(
    shipping: BsaleShippingRecord,
    loadCandidates: () => Promise<any[]>,
  ): Promise<'closed' | 'review' | 'skipped'> {
    if (shipping.state !== 0 || shipping.officeId !== OFFICE_ID) return 'skipped';
    if (await this.findCompletionRelation(shipping, this.prisma)) return 'skipped';

    const clientIdentity = identityOf(shipping.clientCode);
    const hasFallbackIdentity =
      !shipping.clientId &&
      !String(shipping.clientCode ?? '').trim() &&
      Boolean(nameKey(shipping.recipient)) &&
      shipping.guideTotalAmount !== null;
    const shippingTime = shipping.shippingDate?.getTime() ?? Number.NaN;
    if (
      (!clientIdentity && !hasFallbackIdentity) ||
      !Number.isFinite(shippingTime) ||
      shippingTime > Date.now() + 5 * 60 * 1000
    ) {
      await this.recordReview(shipping, 'NO_MATCH', []);
      return 'review';
    }

    const candidates = (await loadCandidates()).filter((order) => {
      if (order.__syncClosed || isVoidedOrCancelled(order)) return false;
      const saleTime = new Date(order.paidAt).getTime();
      const sameClient = clientIdentity
        ? identityOf(order.customerDniRuc) === clientIdentity
        : nameAndAmountMatch(order, shipping);
      return (
        sameClient &&
        Number.isFinite(saleTime) &&
        saleTime <= shippingTime
      );
    });
    const complete = candidates.filter((order) =>
      sameMultiset(physicalMultiset(shipping.details), physicalMultiset(order.lines)),
    );

    if (complete.length === 1) {
      const closed = await this.closeOrder(
        complete[0],
        shipping,
        'BSALE_EXTERNAL',
        'UNIQUE_COMPLETE_MATCH',
        positiveId(complete[0].bsaleDocumentId),
      );
      if (closed) {
        complete[0].__syncClosed = true;
        return 'closed';
      }
      return 'skipped';
    }
    if (complete.length > 1) {
      await this.recordReview(
        shipping,
        'AMBIGUOUS_MATCH',
        complete.map((order) => order.id),
      );
      return 'review';
    }

    const partial = candidates.filter((order) =>
      isPartialQuantity(physicalMultiset(shipping.details), physicalMultiset(order.lines)),
    );
    if (partial.length > 0) {
      await this.recordReview(
        shipping,
        'PARTIAL_QUANTITY_DISPATCH',
        partial.map((order) => order.id),
      );
    } else {
      await this.recordReview(shipping, 'NO_MATCH', []);
    }
    return 'review';
  }

  private async loadExternalCandidates(): Promise<any[]> {
    const orders = await this.prisma.orderJournal.findMany({
      where: {
        documentTypeId: { in: [45, 49, 50, 51] },
        bsaleDocumentId: { not: null },
        state: { not: 'FAILED' },
        errorCode: { not: 'BSALE_VOIDED' },
      },
      include: { lines: true },
    });
    const eligible = orders.filter(
      (order) => positiveId(order.bsaleDocumentId) && !isVoidedOrCancelled(order),
    );
    const flows = await this.loadFlowStates(eligible.map((order) => order.id));
    return eligible.filter((order) => {
      const flow = flows.get(order.id);
      return !flow || !FINAL_FLOWS.has(flow);
    });
  }

  private async loadFlowStates(orderIds: string[]): Promise<Map<string, string | null>> {
    if (orderIds.length === 0) return new Map();
    const ids = Prisma.join(orderIds.map((id) => Prisma.sql`${id}::uuid`));
    const rows: any[] = await this.prisma.$queryRaw`
      SELECT id, shipping_flow_state
        FROM orders_journal
       WHERE id IN (${ids})
    `;
    return new Map(rows.map((row: any) => [String(row.id), row.shipping_flow_state ?? null]));
  }

  private async findCompletionRelation(shipping: BsaleShippingRecord, store: Store): Promise<any> {
    const clauses: any[] = [{ payloadDiff: { path: ['shippingId'], equals: shipping.id } }];
    if (shipping.guideId) {
      clauses.push({ payloadDiff: { path: ['guideId'], equals: shipping.guideId } });
    }
    return store.auditLog.findFirst({
      where: { actionCode: BSALE_DISPATCH_SYNC_COMPLETED, OR: clauses },
      select: { targetRef: true, payloadDiff: true },
    });
  }

  private async closeOrder(
    order: any,
    shipping: BsaleShippingRecord,
    source: 'FUSE_AUDIT' | 'BSALE_EXTERNAL',
    matchedBy: 'SHIPPING_ID' | 'GUIDE_ID' | 'UNIQUE_COMPLETE_MATCH',
    expectedBsaleDocumentId?: number,
  ): Promise<boolean> {
    const initialFlow = targetFlowFor(order);
    if (!initialFlow || isVoidedOrCancelled(order)) return false;
    const expectedDocumentId = expectedBsaleDocumentId ?? null;
    const guideSerial = String(shipping.guideSerial ?? shipping.guideNumber ?? '').trim() || null;

    return this.prisma.$transaction(
      async (tx) => {
        if (expectedDocumentId !== null) {
          const currentIdentity = await tx.orderJournal.findUnique({
            where: { id: order.id },
            select: { bsaleDocumentId: true },
          });
          if (Number(currentIdentity?.bsaleDocumentId) !== expectedDocumentId) return false;
        }
        if (source === 'BSALE_EXTERNAL' && (await this.findCompletionRelation(shipping, tx))) {
          return false;
        }
        let nextFlow = initialFlow;
        if (order?.delivery_mode === undefined && order?.deliveryMode === undefined && typeof tx.$queryRaw === 'function') {
          try {
            const dmRows: any[] = await tx.$queryRaw`
              SELECT delivery_mode FROM orders_journal WHERE id = ${order.id}::uuid
            `;
            const dm = dmRows?.[0]?.delivery_mode ?? null;
            if (dm) {
              nextFlow = targetFlowFor({ ...order, delivery_mode: dm }) ?? initialFlow;
            }
          } catch {
            // Fallback to initialFlow if delivery_mode column is not present in lightweight mocks
          }
        }
        const updated = await tx.$executeRaw`
          UPDATE orders_journal
             SET shipping_flow_state = ${nextFlow},
                 shipping_guide_number = COALESCE(NULLIF(shipping_guide_number, ''), ${guideSerial}),
                 shipping_dispatch_serial = COALESCE(NULLIF(shipping_dispatch_serial, ''), ${guideSerial}),
                 shipping_dispatch_retry = FALSE
           WHERE id = ${order.id}::uuid
             AND COALESCE(shipping_flow_state, '') NOT IN ('DISPATCHED', 'DELIVERED_STORE')
             AND COALESCE("errorCode", '') <> 'BSALE_VOIDED'
             AND state::text NOT IN ('FAILED', 'ANULADO', 'CANCELED', 'CANCELLED', 'CANCELLED_NO_STOCK')
             AND (${expectedDocumentId}::int IS NULL OR "bsaleDocumentId" = ${expectedDocumentId})
        `;
        if (updated !== 1) return false;

        await tx.auditLog.create({
          data: {
            userId: null,
            actorRole: 'Sistema',
            actionCode: BSALE_DISPATCH_SYNC_COMPLETED,
            targetRef: order.id,
            payloadDiff: {
              shippingId: shipping.id,
              guideId: shipping.guideId,
              guideNumber: shipping.guideNumber,
              bsaleDocumentId: expectedBsaleDocumentId ?? order.bsaleDocumentId ?? null,
              shippingFlowState: nextFlow,
              source,
              matchedBy,
              candidateIds: [order.id],
            },
            ipAddress: '127.0.0.1',
          },
        });
        await this.ensureObservation(
          tx,
          order.id,
          `Despacho BSale #${shipping.id} verificado por cron; flujo actualizado a ${nextFlow}.`,
        );
        return true;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  private async recordReview(
    shipping: BsaleShippingRecord,
    reason: 'AMBIGUOUS_FUSE_RELATION' | 'AMBIGUOUS_MATCH' | 'PARTIAL_QUANTITY_DISPATCH' | 'NO_MATCH',
    candidateIds: string[],
  ): Promise<boolean> {
    const ids = Array.from(new Set(candidateIds)).sort();
    const targetRef = shipping.id > 0
      ? `BSALE-SHIPPING-${shipping.id}`
      : `BSALE-GUIDE-${shipping.guideId ?? 'UNKNOWN'}`;
    const lockKey = `${BSALE_DISPATCH_SYNC_REVIEW}:${targetRef}`;

    return this.prisma.$transaction(async (tx) => {
      // One lock per review transaction, keyed consistently by action+shipping.
      // It serializes dedup across cron processes and is released at commit/rollback.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
      const previous = await tx.auditLog.findMany({
        where: { actionCode: BSALE_DISPATCH_SYNC_REVIEW, targetRef },
        orderBy: { createdAt: 'desc' },
        take: 20,
      });
      const duplicate = previous.some((row) => {
        const payload = row.payloadDiff as any;
        return (
          payload?.reason === reason &&
          JSON.stringify(payload?.candidateIds ?? []) === JSON.stringify(ids)
        );
      });
      if (duplicate) return false;

      await tx.auditLog.create({
        data: {
          userId: null,
          actorRole: 'Sistema',
          actionCode: BSALE_DISPATCH_SYNC_REVIEW,
          targetRef,
          payloadDiff: {
            shippingId: shipping.id > 0 ? shipping.id : null,
            guideId: shipping.guideId,
            guideNumber: shipping.guideNumber,
            reason,
            candidateIds: ids,
            officeId: OFFICE_ID,
          },
          ipAddress: '127.0.0.1',
        },
      });

      if (ids.length > 0) {
        const text =
          reason === 'PARTIAL_QUANTITY_DISPATCH'
            ? `Despacho BSale parcial #${shipping.id}: requiere revisión; no se actualizó el flujo. Candidatos: ${ids.join(', ')}.`
            : `Despacho BSale #${shipping.id}: coincidencia no única; requiere revisión y no se actualizó el flujo. Candidatos: ${ids.join(', ')}.`;
        for (const orderId of ids) {
          await this.ensureObservation(tx, orderId, text);
        }
      }
      return true;
    });
  }

  /**
   * Relaciona el despacho BSale (DC01) que YA existe con pedidos que quedaron
   * en flujo final (`DISPATCHED` con courier o `DELIVERED_STORE` en recojo)
   * sin `shipping_dispatch_serial` y sin reintento pendiente.
   *
   * Dos vías, ambas fail-closed y sin crear despachos ni cambiar el flujo:
   *  1. Relación exacta auditada (`BSALE_SHIPPING_CREATED`: documento →
   *     shippingId) del despacho que FUSE creó.
   *  2. Sin auditoría (el alta falló en FUSE y el personal despachó a mano en
   *     BSale): candidato ÚNICO cuyos ítems y total coinciden con el documento
   *     BSale; si hay varios, solo se desempata por el nombre del destinatario.
   */
  private async recoverDispatchSerialsFromAudit(
    result: SyncBsaleDispatchesResult,
  ): Promise<void> {
    let rows: any[] = [];
    try {
      rows = await this.prisma.$queryRaw`
        SELECT id, "orderNumber", "documentTypeId", "bsaleDocumentId", "customerName"
          FROM orders_journal
         WHERE shipping_flow_state IN ('DISPATCHED', 'DELIVERED_STORE')
           AND shipping_dispatch_retry = FALSE
           AND (shipping_dispatch_serial IS NULL OR shipping_dispatch_serial = '')
           AND "bsaleDocumentId" IS NOT NULL
           AND "documentTypeId" IN (45, 49, 50, 51)
           AND COALESCE("errorCode", '') <> 'BSALE_VOIDED'
           AND state::text NOT IN ('FAILED', 'ANULADO', 'CANCELED', 'CANCELLED', 'CANCELLED_NO_STOCK')
      `;
    } catch {
      result.errors += 1;
      return;
    }

    let recentShippings: BsaleShippingRecord[] | null = null;

    for (const order of rows) {
      if (String((order as any).shipping_dispatch_serial ?? '').trim()) continue;
      const bsaleDocumentId = positiveId(order.bsaleDocumentId);
      if (!bsaleDocumentId) continue;

      try {
        // Se compara contra el DOCUMENTO BSale (fuente de verdad), no contra
        // las líneas locales: los pedidos originados en Shopify pueden no
        // tener persistido el id de variante BSale.
        const facts = await this.reader.readDocumentDispatchFacts(bsaleDocumentId);
        const documented = physicalMultiset(facts?.details ?? []);
        if (!documented) continue;

        const createdAudits = await this.prisma.auditLog.findMany({
          where: { actionCode: CREATED_ACTION, targetRef: order.id },
          orderBy: { createdAt: 'desc' },
          take: 20,
        });
        const matchedAudit = createdAudits.find((row) => {
          const payload = row.payloadDiff as any;
          const docMatch =
            !payload?.bsaleDocumentId || Number(payload.bsaleDocumentId) === bsaleDocumentId;
          return docMatch && (positiveId(payload?.shippingId) || positiveId(payload?.guideId));
        });

        let shipping: BsaleShippingRecord | null = null;
        let via = 'AUDIT';
        if (matchedAudit) {
          const payload = matchedAudit.payloadDiff as any;
          shipping = await this.reader.readByRelation({
            shippingId: positiveId(payload?.shippingId),
            guideId: positiveId(payload?.guideId),
          });
        } else {
          via = 'DOCUMENT_MATCH';
          recentShippings ??= await this.reader.listRecentActive({
            officeId: OFFICE_ID,
            limit: 50,
            maxPages: 6,
          });
          shipping = await this.matchDispatchByDocument(
            order,
            documented,
            facts?.totalAmount ?? null,
            recentShippings,
          );
        }

        if (!shipping || shipping.state !== 0) continue;
        if (shipping.officeId !== null && shipping.officeId !== OFFICE_ID) continue;
        if (!sameMultiset(physicalMultiset(shipping.details), documented)) continue;

        const serial = String(shipping.guideSerial ?? shipping.guideNumber ?? '').trim() || null;
        if (!serial || (await this.serialBelongsToAnotherOrder(order.id, serial))) continue;

        await this.persistRetriedDispatchSerial(
          order.id,
          serial,
          `Despacho BSale ${serial} relacionado con el pedido (${via}): el despacho ya existía en BSale y el correlativo faltaba en FUSE Control.`,
        );
        result.recovered += 1;
      } catch {
        result.errors += 1;
      }
    }
  }

  /** Un solo despacho con los mismos ítems y total del documento; si hay
   * varios, solo el nombre del destinatario puede desempatar. */
  private matchDispatchByDocument(
    order: any,
    documented: Map<number, number>,
    documentTotal: number | null,
    shippings: BsaleShippingRecord[],
  ): BsaleShippingRecord | null {
    if (documentTotal === null) return null;
    const customerTokens = new Set(nameKey(order.customerName).split(' ').filter(Boolean));
    // Un despacho con el nombre de OTRA persona nunca se vincula aunque los
    // ítems y el total coincidan: así se evita repetir el caso del DC01 de un
    // tercero asignado al pedido equivocado.
    const recipientMatches = (shipping: BsaleShippingRecord): boolean => {
      const recipientKey = nameKey(shipping.recipient);
      if (!recipientKey) return false;
      if (recipientKey === 'cliente fuse') return true;
      if (customerTokens.size === 0) return false;
      const recipientTokens = new Set(recipientKey.split(' '));
      for (const token of customerTokens) {
        if (!recipientTokenMatches(token, recipientTokens)) return false;
      }
      return true;
    };
    const sameDocument = shippings.filter(
      (shipping) =>
        shipping.state === 0 &&
        shipping.guideSerial &&
        shipping.guideTotalAmount !== null &&
        Math.abs(shipping.guideTotalAmount - documentTotal) < 0.01 &&
        sameMultiset(physicalMultiset(shipping.details), documented) &&
        recipientMatches(shipping),
    );
    // Más de un despacho compatible con el mismo cliente sigue siendo
    // ambiguo: no se adivina cuál corresponde.
    return sameDocument.length === 1 ? sameDocument[0] : null;
  }

  private async serialBelongsToAnotherOrder(orderId: string, serial: string): Promise<boolean> {
    const rows = await this.prisma.$queryRaw`
      SELECT id FROM orders_journal
       WHERE shipping_dispatch_serial = ${serial}
         AND id <> ${orderId}::uuid
       LIMIT 1
    `;
    return Array.isArray(rows) && rows.length > 0;
  }

  /**
   * T22 — Consumidor de `shipping_dispatch_retry = TRUE`: reintenta la creación
   * del despacho BSale (DC01) para pedidos despachados cuyo despacho BSale falló,
   * y limpia `shipping_dispatch_retry = FALSE` una vez que `DC01` queda persistido.
   */
  private async retryPendingBsaleDispatches(result: SyncBsaleDispatchesResult): Promise<void> {
    if (typeof this.erp?.createDocumentShipping !== 'function') return;

    let pending: any[] = [];
    try {
      pending = await this.prisma.$queryRaw`
        SELECT id, "orderNumber", "documentTypeId", "bsaleDocumentId",
               shipping_guide_number, customer_address, "customerName"
          FROM orders_journal
         WHERE shipping_dispatch_retry = TRUE
           AND shipping_flow_state = 'DISPATCHED'
           AND (shipping_dispatch_serial IS NULL OR shipping_dispatch_serial = '')
           AND "bsaleDocumentId" IS NOT NULL
           AND "documentTypeId" IN (45, 50)
           AND COALESCE("errorCode", '') <> 'BSALE_VOIDED'
           AND state::text NOT IN ('FAILED', 'ANULADO', 'CANCELED', 'CANCELLED', 'CANCELLED_NO_STOCK')
      `;
    } catch {
      result.errors += 1;
      return;
    }

    for (const order of pending) {
      const bsaleDocumentId = positiveId(order.bsaleDocumentId);
      if (!bsaleDocumentId) continue;

      try {
        // Si ya existe BSALE_SHIPPING_CREATED para este documento, recuperar el DC01
        // desde BSale en vez de crear un segundo despacho duplicado.
        const existingCreated = await this.prisma.auditLog.findMany({
          where: { actionCode: CREATED_ACTION, targetRef: order.id },
          orderBy: { createdAt: 'desc' },
          take: 20,
        });
        const matchedAudit = existingCreated.find((row) => {
          const payload = row.payloadDiff as any;
          const docMatch =
            !payload?.bsaleDocumentId || Number(payload.bsaleDocumentId) === bsaleDocumentId;
          return docMatch && (positiveId(payload?.shippingId) || positiveId(payload?.guideId));
        });

        if (matchedAudit) {
          const payload = matchedAudit.payloadDiff as any;
          const existingShipping = await this.reader.readByRelation({
            shippingId: positiveId(payload?.shippingId),
            guideId: positiveId(payload?.guideId),
          });
          const recoveredSerial = String(existingShipping?.guideSerial ?? '').trim() || null;
          if (existingShipping && existingShipping.state === 0 && recoveredSerial) {
            await this.persistRetriedDispatchSerial(order.id, recoveredSerial);
            result.retried += 1;
          }
          continue;
        }

        const guide = String(order.shipping_guide_number ?? '').trim() || 'sin guía';
        const observation = `DESPACHADO (reintento) — Guía ${guide}`;
        const shippingRes = await this.erp.createDocumentShipping({
          bsaleDocumentId,
          recipient: order.customerName ?? undefined,
          address: order.customer_address ?? undefined,
          observation,
        });
        const dispatchSerial = String(shippingRes?.guideSerial ?? '').trim() || null;

        await this.prisma.$transaction(async (tx) => {
          if (dispatchSerial) {
            await tx.$executeRaw`
              UPDATE orders_journal
                 SET shipping_dispatch_serial = COALESCE(NULLIF(shipping_dispatch_serial, ''), ${dispatchSerial}),
                     shipping_dispatch_retry = FALSE
               WHERE id = ${order.id}::uuid
                 AND shipping_flow_state = 'DISPATCHED'
            `;
            await this.ensureObservation(
              tx,
              order.id,
              `Despacho BSale ${dispatchSerial} creado en reintento automático.`,
            );
          }
          await tx.auditLog.create({
            data: {
              userId: null,
              actorRole: 'Sistema',
              actionCode: CREATED_ACTION,
              targetRef: order.id,
              payloadDiff: {
                bsaleDocumentId,
                shippingId: shippingRes.shippingId,
                guideNumber: shippingRes.guideNumber ?? null,
                dispatchSerial,
                retried: true,
                text: observation,
              },
              ipAddress: '127.0.0.1',
            },
          });
        });
        result.retried += 1;
      } catch (err: any) {
        const reason = String(err?.message || err);
        this.logger.warn(
          `[BSALE_SHIPPING_RETRY] Reintento fallido para doc ${bsaleDocumentId} (pedido ${order.id}): ${reason}`,
        );
        result.errors += 1;
        await this.prisma.auditLog.create({
          data: {
            userId: null,
            actorRole: 'Sistema',
            actionCode: FAILED_ACTION,
            targetRef: order.id,
            payloadDiff: {
              bsaleDocumentId,
              reason,
              dispatchRetry: true,
              retried: true,
            },
            ipAddress: '127.0.0.1',
          },
        });
      }
    }
  }

  private async persistRetriedDispatchSerial(
    orderId: string,
    dispatchSerial: string,
    observation = `Despacho BSale ${dispatchSerial} recuperado y vinculado en reintento automático.`,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        UPDATE orders_journal
           SET shipping_dispatch_serial = COALESCE(NULLIF(shipping_dispatch_serial, ''), ${dispatchSerial}),
               shipping_dispatch_retry = FALSE
         WHERE id = ${orderId}::uuid
           AND shipping_flow_state IN ('DISPATCHED', 'DELIVERED_STORE')
      `;
      await this.ensureObservation(tx, orderId, observation);
    });
  }

  private async ensureObservation(store: Store, orderId: string, text: string): Promise<void> {
    const existing = await store.orderObservation.findFirst({
      where: { orderId, text },
      select: { id: true },
    });
    if (existing) return;
    await store.orderObservation.create({
      data: {
        orderId,
        authorName: 'FUSE Cron',
        authorRole: 'Sistema',
        kind: 'OTRO',
        text,
      },
    });
  }
}
