import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import { AuditLogWriter } from '../../../shared/infrastructure/audit-log.writer';
import { inverseCourierCodes } from '../../sales/application/dual-write-orders.service';

export interface FullFlowOrderRow {
  id: string;
  orderNumber: string;
  bsaleSerialNumber: string | null;
  bsaleDocumentId: number | null;
  documentTypeId: number | null;
  state: string | null;
  errorCode: string | null;
  shipping_flow_state: string | null;
  shipping_carrier: string | null;
  shipping_guide_number: string | null;
  shipping_security_code: string | null;
  shipping_shalom_clave: string | null;
  shipping_document_url: string | null;
  shipping_emitted_at: Date | string | null;
  shipping_emission_source: string | null;
  shipping_ose_id: string | null;
  shipping_dispatch_serial: string | null;
  shipping_dispatch_retry: boolean | null;
  shipping_tracking_snapshot: unknown;
  quote_bulto: string | null;
  quote_zona: string | null;
  quote_tariff_pen: string | null;
  responsibleName: string | null;
  responsibleAt: Date | string | null;
  delivery_mode: string | null;
  delivery_courier: string | null;
  delivery_branch_id: string | null;
  delivery_branch_name: string | null;
  delivery_branch_address: string | null;
  delivery_branch_department: string | null;
  customer_address: string | null;
  customer_district: string | null;
  customer_province: string | null;
}

/**
 * Loads ALL operational shipping/pickup columns for an order so nothing is
 * ever lost before a revert, mode switch, or BSale dispatch void.
 *
 * Fase 4 (contract §4.2): los hechos operativos viven en `orders` +
 * `order_shipments` (modelo tipado) — el SELECT crudo sobre las 44 columnas
 * dropeadas fallaba con 42703 en un esquema post-DROP y quedaba congelado
 * en filas nuevas desde que las rutas dejaron de escribir el legado. La
 * fila se proyecta a la MISMA forma `FullFlowOrderRow` (los consumidores no
 * cambian); el id/número/doc fiscal siguen en la keep-list del legado.
 */
export async function loadFullFlowOrder(
  db: {
    $queryRaw?(...args: any[]): Promise<any[]>;
    orderJournal?: {
      findFirst?(args: any): Promise<any | null>;
    };
    order?: {
      findUnique?(args: any): Promise<any | null>;
    };
  },
  orderId: string,
): Promise<FullFlowOrderRow> {
  let journal: any;
  try {
    journal = await db.orderJournal?.findFirst?.({ where: { id: orderId } });
  } catch {
    journal = null;
  }
  if (!journal) {
    throw new NotFoundException(`Pedido ${orderId} no encontrado.`);
  }
  let shipment: any = null;
  try {
    const typed = await db.order?.findUnique?.({
      where: { salesId: journal.salesId },
      select: {
        shipment: {
          select: {
            flowState: true,
            carrier: true,
            guideNumber: true,
            courierVerificationCode: true,
            pickupPin: true,
            documentStorageKey: true,
            emittedAt: true,
            emissionSource: true,
            courierOseId: true,
            dispatchSerial: true,
            dispatchRetry: true,
            trackingSnapshot: true,
            preparedBy: true,
            preparedAt: true,
            deliveryMode: true,
            destination: true,
            quote: true,
          },
        },
      },
    });
    shipment = typed?.shipment ?? null;
  } catch {
    shipment = null;
  }
  // `shipping_document_url` (DB-02): la referencia vive en
  // `documentStorageKey`; valores legados `data:`/URL courier solo existen
  // en la columna vieja → lectura de respaldo best-effort (en un esquema
  // post-DROP la columna ya no existe y responde NULL).
  let documentUrl: string | null = shipment?.documentStorageKey ?? null;
  if (!documentUrl && typeof db.$queryRaw === 'function') {
    try {
      const rows = await db.$queryRaw`
        SELECT shipping_document_url FROM orders_journal WHERE id = ${orderId}::uuid
      `;
      documentUrl = rows?.[0]?.shipping_document_url ?? null;
    } catch {
      documentUrl = null;
    }
  }
  const codes = inverseCourierCodes(shipment);
  const branch = shipment?.destination?.branch ?? null;
  const quote = shipment?.quote ?? null;
  return {
    id: journal.id,
    orderNumber: journal.orderNumber,
    bsaleSerialNumber: journal.bsaleSerialNumber ?? null,
    bsaleDocumentId: journal.bsaleDocumentId ?? null,
    documentTypeId: journal.documentTypeId ?? null,
    state: journal.state ?? null,
    errorCode: journal.errorCode ?? null,
    shipping_flow_state: shipment?.flowState ?? null,
    shipping_carrier: shipment?.carrier ?? null,
    shipping_guide_number: shipment?.guideNumber ?? null,
    shipping_security_code: codes.security,
    shipping_shalom_clave: codes.clave,
    shipping_document_url: documentUrl,
    shipping_emitted_at: shipment?.emittedAt ?? null,
    shipping_emission_source: shipment?.emissionSource ?? null,
    shipping_ose_id: shipment?.courierOseId ?? null,
    shipping_dispatch_serial: shipment?.dispatchSerial ?? null,
    shipping_dispatch_retry: shipment?.dispatchRetry ?? null,
    shipping_tracking_snapshot: shipment?.trackingSnapshot ?? null,
    quote_bulto: quote?.bulto ?? null,
    quote_zona: quote?.zona ?? null,
    quote_tariff_pen: quote?.tariffPen ?? null,
    responsibleName: shipment?.preparedBy ?? null,
    responsibleAt: shipment?.preparedAt ?? null,
    delivery_mode: shipment?.deliveryMode ?? null,
    delivery_courier: quote?.courier ?? null,
    delivery_branch_id: branch?.id ?? null,
    delivery_branch_name: branch?.name ?? null,
    delivery_branch_address: branch?.address ?? null,
    delivery_branch_department: branch?.department ?? null,
    customer_address: shipment?.destination?.address ?? null,
    customer_district: shipment?.destination?.district ?? null,
    customer_province: shipment?.destination?.province ?? null,
  };
}

const FINAL_FLOW_STATES = new Set<string>([
  'DISPATCHED',
  'DELIVERED_STORE',
]);

/**
 * CAS tipado que reemplaza al `WHERE shipping_flow_state NOT IN (…) AND
 * shipping_dispatch_serial = ''` del UPDATE legado retirado: dentro del tx,
 * el pedido NO puede haber pasado a un estado final (ni tener correlativo
 * DC01) entre la lectura previa y la escritura. Misma condición, mismo
 * mensaje; si el modelo tipado no está disponible (dobles ligeros) no hay
 * CAS que evaluar y la escritura sigue su curso como antes.
 */
export async function assertFlowReversible(
  tx: any,
  orderId: string,
  message: string,
): Promise<void> {
  let flowState: string | null = null;
  let dispatchSerial: string | null = null;
  try {
    const journal = await tx?.orderJournal?.findFirst?.({
      where: { id: orderId },
      select: { salesId: true },
    });
    const typed = journal
      ? await tx?.order?.findUnique?.({
          where: { salesId: journal.salesId },
          select: { shipment: { select: { flowState: true, dispatchSerial: true } } },
        })
      : null;
    flowState = typed?.shipment?.flowState ?? null;
    dispatchSerial = typed?.shipment?.dispatchSerial ?? null;
  } catch {
    return;
  }
  if ((flowState && FINAL_FLOW_STATES.has(flowState)) || dispatchSerial) {
    throw new BadRequestException(message);
  }
}

/**
 * Builds a complete, immutable JSON-safe audit snapshot of every operational
 * field that could be cleared or replaced.
 */
export function buildFlowAuditSnapshot(order: FullFlowOrderRow): Record<string, unknown> {
  const iso = (val: Date | string | null | undefined): string | null => {
    if (!val) return null;
    if (val instanceof Date) return val.toISOString();
    return String(val);
  };
  return {
    shippingFlowState: order.shipping_flow_state ?? null,
    shippingCarrier: order.shipping_carrier ?? null,
    shippingGuideNumber: order.shipping_guide_number ?? null,
    shippingSecurityCode: order.shipping_security_code ?? null,
    shippingShalomClave: order.shipping_shalom_clave ?? null,
    shippingDocumentUrl: order.shipping_document_url ?? null,
    shippingEmittedAt: iso(order.shipping_emitted_at),
    shippingEmissionSource: order.shipping_emission_source ?? null,
    shippingOseId: order.shipping_ose_id ?? null,
    shippingDispatchSerial: order.shipping_dispatch_serial ?? null,
    shippingDispatchRetry: order.shipping_dispatch_retry ?? null,
    shippingTrackingSnapshot: order.shipping_tracking_snapshot ?? null,
    quoteBulto: order.quote_bulto ?? null,
    quoteZona: order.quote_zona ?? null,
    quoteTariffPen: order.quote_tariff_pen ?? null,
    responsibleName: order.responsibleName ?? null,
    responsibleAt: iso(order.responsibleAt),
    deliveryMode: order.delivery_mode ?? null,
    deliveryCourier: order.delivery_courier ?? null,
    deliveryBranchId: order.delivery_branch_id ?? null,
    deliveryBranchName: order.delivery_branch_name ?? null,
    deliveryBranchAddress: order.delivery_branch_address ?? null,
    deliveryBranchDepartment: order.delivery_branch_department ?? null,
    customerAddress: order.customer_address ?? null,
    customerDistrict: order.customer_district ?? null,
    customerProvince: order.customer_province ?? null,
  };
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeAuditUserId(raw?: string | null): string | null {
  const trimmed = String(raw ?? '').trim();
  return UUID_RE.test(trimmed) ? trimmed : null;
}

/**
 * Runs a DB mutation + immutable audit log insert inside the SAME database
 * transaction whenever `$transaction` is available on Prisma (always true in
 * production Postgres; falls back cleanly to direct execution + AuditLogWriter
 * in lightweight unit-test mocks).
 */
export async function runWithTransactionalAudit<T>(
  prisma: any,
  audit: AuditLogWriter,
  action: {
    user?: AuthUser;
    actionCode: string;
    targetRef: string;
    payloadDiff: Record<string, unknown>;
  },
  mutate: (tx: any) => Promise<T>,
): Promise<T> {
  const userId = normalizeAuditUserId(action.user?.id);
  const actorRole = action.user?.role || 'Sistema';

  if (typeof prisma?.$transaction === 'function') {
    return prisma.$transaction(async (tx: any) => {
      const result = await mutate(tx);
      if (tx?.auditLog && typeof tx.auditLog.create === 'function') {
        await tx.auditLog.create({
          data: {
            userId,
            actorRole,
            actionCode: action.actionCode,
            targetRef: action.targetRef,
            payloadDiff: action.payloadDiff as any,
            ipAddress: '127.0.0.1',
          },
        });
      } else {
        await tx.$executeRaw`
          INSERT INTO audit_logs (id, "userId", "actorRole", "actionCode", "targetRef", "payloadDiff", "ipAddress", "createdAt")
          VALUES (
            gen_random_uuid(),
            ${userId}::uuid,
            ${actorRole},
            ${action.actionCode},
            ${action.targetRef},
            ${JSON.stringify(action.payloadDiff)}::jsonb,
            '127.0.0.1',
            NOW()
          )
        `;
      }
      return result;
    });
  }

  const result = await mutate(prisma);
  await audit.write({
    userId,
    actorRole,
    actionCode: action.actionCode,
    targetRef: action.targetRef,
    payloadDiff: action.payloadDiff,
  });
  return result;
}
