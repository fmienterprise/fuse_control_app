import { NotFoundException } from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import { AuditLogWriter } from '../../../shared/infrastructure/audit-log.writer';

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
 */
export async function loadFullFlowOrder(
  db: { $queryRaw(...args: any[]): Promise<any[]> },
  orderId: string,
): Promise<FullFlowOrderRow> {
  let rows: any[];
  try {
    rows = await db.$queryRaw`
      SELECT id, "orderNumber", "bsaleSerialNumber", "bsaleDocumentId", "documentTypeId",
             state, "errorCode",
             shipping_flow_state, shipping_carrier, shipping_guide_number,
             shipping_security_code, shipping_shalom_clave, shipping_document_url,
             shipping_emitted_at, shipping_emission_source, shipping_ose_id,
             shipping_dispatch_serial, shipping_dispatch_retry, shipping_tracking_snapshot,
             quote_bulto, quote_zona, quote_tariff_pen,
             "responsibleName", "responsibleAt",
             delivery_mode, delivery_courier, delivery_branch_id,
             delivery_branch_name, delivery_branch_address, delivery_branch_department,
             customer_address, customer_district, customer_province
        FROM orders_journal
       WHERE id = ${orderId}::uuid
    `;
  } catch {
    throw new NotFoundException(`Pedido ${orderId} no encontrado.`);
  }
  if (!rows?.[0]) {
    throw new NotFoundException(`Pedido ${orderId} no encontrado.`);
  }
  return rows[0] as FullFlowOrderRow;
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
